import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApps, parseApps } from "../src/config.ts";

test("bundled config loads CrowdPop", async () => {
  const apps = await loadApps(undefined);
  assert.equal(apps[0].id, "crowdpop");
  assert.equal(apps[0].ios?.bundleId, "com.crowdpop.app");
});

test("inline JSON config works", async () => {
  const apps = await loadApps('{"apps":[{"id":"x","name":"X","repository":"a/b","android":{"packageName":"com.x"}}]}');
  assert.equal(apps[0].ios, null);
  assert.equal(apps[0].stack, "native");
});

test("rejects bad input", () => {
  assert.throws(() => parseApps({ apps: [] }), /non-empty/);
  assert.throws(() => parseApps({ apps: [{ id: "A", name: "a", repository: "a/b" }] }), /slug/);
  assert.throws(() => parseApps({ apps: [{ id: "a", name: "a", repository: "nope" }] }), /owner\/name/);
  assert.throws(() => parseApps({ apps: [{ id: "a", name: "a", repository: "a/b", workflowPaths: ["../x.yml"] }] }), /workflows/);
  assert.throws(() => parseApps({ apps: [{ id: "a", name: "a", repository: "a/b", ios: { bundleId: "x", teamId: "short" } }] }), /team id/);
  assert.throws(() => parseApps({ apps: [{ id: "a", name: "a", repository: "a/b" }, { id: "a", name: "b", repository: "a/b" }] }), /duplicate/);
});
