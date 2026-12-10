import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startServer } from "../src/server.ts";
import { SettingsStore } from "../src/store.ts";
import type { AppConfig, AppSnapshot } from "../src/types.ts";

const fileApp: AppConfig = { id: "a", name: "A", stack: "x", repository: "o/r", workflowPaths: [], ios: null, android: null };

test("store persists apps and secrets, stored values win over env", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "rd-"));
  const store = new SettingsStore(dir, [fileApp], { GITHUB_TOKEN: "env-token-1234" });
  await store.load();
  assert.equal(store.appsSource(), "file");
  assert.equal(store.secret("GITHUB_TOKEN"), "env-token-1234");
  assert.equal(store.secretStatus()[0].source, "env");

  await store.setSecrets({ GITHUB_TOKEN: "stored-abcd", APP_STORE_CONNECT_KEY_ID: "KEY1" });
  await store.setApps([{ id: "b", name: "B", repository: "o/b" }]);
  assert.equal(store.mergedEnv().GITHUB_TOKEN, "stored-abcd");
  assert.equal(store.secretStatus()[0].hint, "…abcd");
  assert.equal(store.secretStatus().find((s) => s.key === "APP_STORE_CONNECT_KEY_ID")?.hint, "KEY1");
  assert.equal(((await stat(store.file)).mode & 0o777).toString(8), "600");

  const reloaded = new SettingsStore(dir, [fileApp], {});
  await reloaded.load();
  assert.equal(reloaded.apps()[0].id, "b");
  assert.equal(reloaded.secret("GITHUB_TOKEN"), "stored-abcd");

  await reloaded.setSecrets({ GITHUB_TOKEN: null });
  assert.equal(reloaded.secret("GITHUB_TOKEN"), undefined);
  await assert.rejects(reloaded.setSecrets({ NOPE: "x" }), /Unknown/);
  await assert.rejects(reloaded.setApps([{ id: "Bad" }]), /required|slug/);
  await reloaded.resetApps();
  assert.equal(reloaded.apps()[0].id, "a");
  assert.doesNotMatch(await readFile(store.file, "utf8"), /"apps"/);
});

test("settings API never returns secret values and requires the write header", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "rd-"));
  const store = new SettingsStore(dir, [fileApp], {});
  await store.load();
  let cleared = 0;
  const { server, port } = await startServer(
    {
      apps: () => store.apps(),
      loadSnapshot: async () => ({}) as AppSnapshot,
      settings: store,
      onSettingsChange: () => cleared++,
    },
    0,
  );
  const base = `http://127.0.0.1:${port}/api/settings`;
  const write = { "Content-Type": "application/json", "X-Requested-With": "release-dashboard" };
  try {
    const noHeader = await fetch(`${base}/secrets`, { method: "PUT", body: JSON.stringify({ GITHUB_TOKEN: "x" }) });
    assert.equal(noHeader.status, 403);

    const put = await fetch(`${base}/secrets`, { method: "PUT", headers: write, body: JSON.stringify({ GITHUB_TOKEN: "ghp_secretvalue9999" }) });
    assert.equal(put.status, 200);
    const text = await (await fetch(base)).text();
    assert.doesNotMatch(text, /secretvalue/);
    assert.match(text, /…9999/);

    const bad = await fetch(`${base}/apps`, { method: "PUT", headers: write, body: JSON.stringify({ apps: [] }) });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${base}/apps`, { method: "PUT", headers: write, body: JSON.stringify({ apps: [{ id: "c", name: "C", repository: "o/c" }] }) });
    assert.equal(ok.status, 200);
    assert.equal(store.apps()[0].id, "c");
    assert.equal(cleared, 2);
  } finally {
    server.close();
  }
});

test("per-team App Store keys override the default and never leak", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "rd-"));
  const ios = (teamId: string, id: string): AppConfig => ({ ...fileApp, id, name: id, ios: { bundleId: `com.${id}`, teamId } });
  const store = new SettingsStore(dir, [ios("BZ32Y7SLXF", "crowdpop"), ios("KVVVFZAQH7", "vrg")], {
    APP_STORE_CONNECT_KEY_ID: "DEFAULT001",
    APP_STORE_CONNECT_PRIVATE_KEY: "default-pem",
    APP_STORE_CONNECT_ISSUER_ID: "11111111-1111-1111-1111-111111111111",
  });
  await store.load();
  assert.equal(store.ascKeyStatus().find((t) => t.teamId === "KVVVFZAQH7")?.source, "default");

  await store.setAscKey({ teamId: "KVVVFZAQH7", keyId: "KFVTKV7TDL", privateKey: "vrg-pem-secret", issuerId: "22222222-2222-2222-2222-222222222222" });
  assert.equal(store.ascKeyFor("KVVVFZAQH7").keyId, "KFVTKV7TDL");
  assert.equal(store.ascKeyFor("BZ32Y7SLXF").keyId, "DEFAULT001");
  assert.doesNotMatch(JSON.stringify(store.ascKeyStatus()), /pem-secret/);

  // Updating without a new .p8 keeps the stored one.
  await store.setAscKey({ teamId: "KVVVFZAQH7", keyId: "KFVTKV7TDL", issuerId: "33333333-3333-3333-3333-333333333333" });
  assert.equal(store.ascKeyFor("KVVVFZAQH7").privateKey, "vrg-pem-secret");

  await assert.rejects(store.setAscKey({ teamId: "bad", keyId: "X", privateKey: "y" }), /team id/);
  await store.setAscKey({ teamId: "KVVVFZAQH7", clear: true });
  assert.equal(store.ascKeyFor("KVVVFZAQH7").keyId, "DEFAULT001");
});
