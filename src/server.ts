import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";

import type { AppConfig, AppSnapshot } from "./types.ts";

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

export type ServerOptions = {
  apps: AppConfig[];
  loadSnapshot: (app: AppConfig, fresh: boolean) => Promise<AppSnapshot>;
  auth?: { user: string; password: string } | null;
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

export function createHandler(options: ServerOptions) {
  const byId = new Map(options.apps.map((app) => [app.id, app]));
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/health") return send(res, 200, { ok: true });
    if (!authorized(req, options.auth)) {
      res.setHeader("WWW-Authenticate", 'Basic realm="Release dashboard", charset="UTF-8"');
      return send(res, 401, { error: "Login required" });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Read only" });

    if (url.pathname === "/api/apps") return send(res, 200, { apps: options.apps });
    const match = /^\/api\/apps\/([a-z0-9-]+)$/.exec(url.pathname);
    if (match) {
      const app = byId.get(match[1]);
      if (!app) return send(res, 404, { error: "Unknown app" });
      try {
        return send(res, 200, await options.loadSnapshot(app, url.searchParams.get("refresh") === "1"));
      } catch (error) {
        console.error(`snapshot ${app.id} failed`, error);
        return send(res, 500, { error: "Snapshot failed" });
      }
    }
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "Not found" });

    const rel = url.pathname === "/" || url.pathname.startsWith("/app/") ? "index.html" : url.pathname.slice(1);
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
