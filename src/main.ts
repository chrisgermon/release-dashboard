import { readFileSync } from "node:fs";

import { loadApps } from "./config.ts";
import { startServer } from "./server.ts";
import { buildSnapshot, cachedLoader, liveSources } from "./snapshot.ts";

// Load a local .env if present. Real environment values win.
try {
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch {
  /* no .env */
}

const apps = await loadApps(process.env.APPS_CONFIG);
const sources = liveSources();
const ttl = Number(process.env.CACHE_TTL_SECONDS ?? 120);
const load = cachedLoader((app) => buildSnapshot(app, sources), (Number.isFinite(ttl) && ttl >= 0 ? ttl : 120) * 1000);

const password = process.env.DASHBOARD_PASSWORD?.trim();
if (!password && process.env.NODE_ENV === "production") {
  console.error("DASHBOARD_PASSWORD is required in production.");
  process.exit(1);
}
const auth = password ? { user: process.env.DASHBOARD_USER?.trim() || "admin", password } : null;

const port = Number(process.env.PORT ?? 3000);
const { port: bound } = await startServer({ apps, loadSnapshot: load, auth }, Number.isInteger(port) && port > 0 ? port : 3000);
console.log(`release dashboard on :${bound}, apps: ${apps.map((a) => a.id).join(", ")}, login ${auth ? "on" : "off"}`);
