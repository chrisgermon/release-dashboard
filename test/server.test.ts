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

test("the auto-fix key is saved, sealed with each repo's key and pushed as an Actions secret", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { generateKeyPairSync } = await import("node:crypto");
  const { SettingsStore } = await import("../src/store.ts");
  const { sealOpen } = await import("../src/sealedbox.ts");

  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const pk = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
  const sk = Buffer.from(privateKey.export({ format: "jwk" }).d as string, "base64url");
  const apps: AppConfig[] = [app, { ...app, id: "b", name: "B", repository: "o/denied" }];
  const store = new SettingsStore(await mkdtemp(path.join(tmpdir(), "rd-")), apps, {});
  await store.load();
  await store.setSecrets({ GITHUB_TOKEN: "ghp_test" });

  const puts: { url: string; body: { encrypted_value: string; key_id: string } }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    if (url.includes("o/denied")) return new Response(JSON.stringify({ message: "Resource not accessible" }), { status: 403 });
    if (url.endsWith("/actions/secrets/public-key")) return new Response(JSON.stringify({ key_id: "k1", key: pk.toString("base64") }), { status: 200 });
    if (init?.method === "PUT") { puts.push({ url, body: JSON.parse(String(init.body)) }); return new Response(null, { status: 201 }); }
    if (url.endsWith("/actions/secrets/OPENROUTER_API_KEY")) return new Response(JSON.stringify({ updated_at: "2026-12-10T00:00:00Z" }), { status: 200 });
    return new Response("{}", { status: 404 });
  };
  const { server, port } = await startServer(
    { apps: () => store.apps(), loadSnapshot: async () => ({}) as AppSnapshot, settings: store, fetchImpl },
    0,
  );
  const base = `http://127.0.0.1:${port}`;
  const write = { "Content-Type": "application/json", "X-Requested-With": "release-dashboard" };
  const key = "sk-or-v1-0123456789abcdef0123456789abcdef";
  try {
    assert.equal((await fetch(`${base}/api/settings/autofix-key`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value: key }) })).status, 403);
    assert.equal((await fetch(`${base}/api/settings/autofix-key`, { method: "PUT", headers: write, body: JSON.stringify({ value: "nope" }) })).status, 400);

    const res = await fetch(`${base}/api/settings/autofix-key`, { method: "PUT", headers: write, body: JSON.stringify({ value: key }) });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.autofixKey.set, true);
    assert.equal(data.autofixKey.hint, "…cdef");
    assert.ok(!JSON.stringify(data).includes(key), "the key is never sent back");
    const byRepo = Object.fromEntries(data.results.map((r: { repository: string }) => [r.repository, r]));
    assert.equal(byRepo["o/r"].ok, true);
    assert.equal(byRepo["o/denied"].ok, false);
    assert.match(byRepo["o/denied"].detail, /Secrets permission/);

    assert.equal(puts.length, 1);
    assert.match(puts[0].url, /\/repos\/o\/r\/actions\/secrets\/OPENROUTER_API_KEY$/);
    assert.equal(puts[0].body.key_id, "k1");
    assert.equal(Buffer.from(sealOpen(Buffer.from(puts[0].body.encrypted_value, "base64"), sk)!).toString(), key);

    const again = await (await fetch(`${base}/api/settings/autofix-key`, { method: "POST", headers: write })).json();
    assert.equal(again.results.find((r: { repository: string }) => r.repository === "o/r").ok, true);
    assert.equal(puts.length, 2);

    const status = await (await fetch(`${base}/api/settings/autofix-key/repos`)).json();
    assert.equal(status.results.find((r: { repository: string }) => r.repository === "o/r").updatedAt, "2026-12-10T00:00:00Z");

    assert.equal((await fetch(`${base}/api/settings/autofix-key`, { method: "DELETE", headers: write })).status, 200);
    assert.equal(store.autofixKey(), undefined);
    assert.equal((await fetch(`${base}/api/settings/autofix-key`, { method: "POST", headers: write })).status, 400);
  } finally {
    server.close();
  }
});
