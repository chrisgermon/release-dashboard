import assert from "node:assert/strict";
import { test } from "node:test";

import { startServer } from "../src/server.ts";
import type { AppConfig, AppSnapshot } from "../src/types.ts";

const app: AppConfig = { id: "a", name: "A", stack: "x", repository: "o/r", workflowPaths: [], ios: null, android: null };

test("server enforces login except health and serves snapshots", async () => {
  const { server, port } = await startServer(
    { apps: () => [app], loadSnapshot: async () => ({ app: { ...app, repositoryUrl: "" } }) as unknown as AppSnapshot, auth: { user: "u", password: "p" } },
    0,
  );
  const base = `http://127.0.0.1:${port}`;
  const basic = { Authorization: `Basic ${Buffer.from("u:p").toString("base64")}` };
  try {
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal((await fetch(`${base}/api/apps`)).status, 401);
    assert.equal((await fetch(`${base}/api/apps`, { headers: { Authorization: `Basic ${Buffer.from("u:x").toString("base64")}` } })).status, 401);
    assert.equal((await fetch(`${base}/api/apps`, { headers: basic })).status, 200);
    assert.equal((await fetch(`${base}/api/apps/a`, { headers: basic })).status, 200);
    assert.equal((await fetch(`${base}/api/apps/zz`, { headers: basic })).status, 404);
    assert.equal((await fetch(`${base}/../package.json`, { headers: basic })).status, 404);
    const index = await fetch(`${base}/`, { headers: basic });
    assert.match(await index.text(), /<title>Releases/);
  } finally {
    server.close();
  }
});
