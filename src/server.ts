import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";

import type { SettingsStore } from "./store.ts";
import type { AppConfig, AppSnapshot } from "./types.ts";

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
const MAX_BODY = 256 * 1024;

export type ServerOptions = {
  apps: () => AppConfig[];
  loadSnapshot: (app: AppConfig, fresh: boolean) => Promise<AppSnapshot>;
  auth?: { user: string; password: string } | null;
  /** When present, the Settings API is enabled. */
  settings?: SettingsStore | null;
  /** Called after settings change, e.g. to clear caches. */
  onSettingsChange?: () => void;
};

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function authorized(req: IncomingMessage, auth: ServerOptions["auth"]): boolean {
  if (!auth) return true;
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Basic ")) return false;
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const i = decoded.indexOf(":");
  if (i < 0) return false;
  return safeEqual(decoded.slice(0, i), auth.user) && safeEqual(decoded.slice(i + 1), auth.password);
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
  });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("Request body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
  } catch {
    throw new Error("Body must be JSON");
  }
}

function state(store: SettingsStore) {
  return {
    apps: store.apps(),
    appsSource: store.appsSource(),
    secrets: store.secretStatus(),
    ascKeys: store.ascKeyStatus(),
    file: store.file,
  };
}

export function createHandler(options: ServerOptions) {
  const findApp = (id: string) => options.apps().find((app) => app.id === id);

  async function settingsRoute(req: IncomingMessage, res: ServerResponse, pathname: string) {
    const store = options.settings;
    if (!store) return send(res, 404, { error: "Settings are disabled" });
    if (req.method === "GET" && pathname === "/api/settings") {
      return send(res, 200, state(store));
    }
    if (req.method !== "PUT" && req.method !== "POST" && req.method !== "DELETE") return send(res, 405, { error: "Method not allowed" });
    // Basic auth is sent automatically by browsers, so writes need a header a cross-site form cannot set.
    if (req.headers["x-requested-with"] !== "release-dashboard") return send(res, 403, { error: "Missing X-Requested-With header" });
    try {
      if (req.method === "PUT" && pathname === "/api/settings/apps") {
        const body = (await readJson(req)) as { apps?: unknown } | null;
        await store.setApps(body?.apps);
      } else if (req.method === "DELETE" && pathname === "/api/settings/apps") {
        await store.resetApps();
      } else if (req.method === "PUT" && pathname === "/api/settings/secrets") {
        await store.setSecrets(await readJson(req));
      } else if (req.method === "PUT" && pathname === "/api/settings/asc-keys") {
        await store.setAscKey(await readJson(req));
      } else {
        return send(res, 404, { error: "Not found" });
      }
    } catch (error) {
      return send(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    options.onSettingsChange?.();
    return send(res, 200, state(store));
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/health") return send(res, 200, { ok: true });
    if (!authorized(req, options.auth)) {
      res.setHeader("WWW-Authenticate", 'Basic realm="Release dashboard", charset="UTF-8"');
      return send(res, 401, { error: "Login required" });
    }
    if (url.pathname.startsWith("/api/settings")) return settingsRoute(req, res, url.pathname);
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Read only" });

    if (url.pathname === "/api/apps") return send(res, 200, { apps: options.apps(), settings: Boolean(options.settings) });
    const match = /^\/api\/apps\/([a-z0-9-]+)$/.exec(url.pathname);
    if (match) {
      const app = findApp(match[1]);
      if (!app) return send(res, 404, { error: "Unknown app" });
      try {
        return send(res, 200, await options.loadSnapshot(app, url.searchParams.get("refresh") === "1"));
      } catch (error) {
        console.error(`snapshot ${app.id} failed`, error);
        return send(res, 500, { error: "Snapshot failed" });
      }
    }
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "Not found" });

    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, "Not found", "text/plain");
    try {
      return send(res, 200, await readFile(file), TYPES[path.extname(file)] ?? "application/octet-stream");
    } catch {
      return send(res, 404, "Not found", "text/plain");
    }
  };
}

export function startServer(options: ServerOptions, port: number): Promise<{ server: Server; port: number }> {
  const server = createServer(createHandler(options));
  return new Promise((resolve) => {
    server.listen(port, () => {
      const address = server.address();
      resolve({ server, port: typeof address === "object" && address ? address.port : port });
    });
  });
}
