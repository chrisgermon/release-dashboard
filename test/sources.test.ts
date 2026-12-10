import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";

import { loadAppStore } from "../src/sources/app-store.ts";
import { loadGithub, parseAutofixMarker } from "../src/sources/github.ts";
import { loadPlay } from "../src/sources/play.ts";
import type { AppConfig } from "../src/types.ts";
import type { FetchLike } from "../src/http.ts";

const app: AppConfig = {
  id: "crowdpop",
  name: "CrowdPop",
  stack: "flutter",
  repository: "chrisgermon/CrowdPop",
  workflowPaths: [".github/workflows/ios-release.yml"],
  ios: { bundleId: "com.crowdpop.app", teamId: "BZ32Y7SLXF" },
  android: { packageName: "com.crowdpop.app" },
};

function fakeFetch(routes: [RegExp, (url: string, init?: RequestInit) => unknown][], calls: string[] = []): FetchLike {
  return async (url, init) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    for (const [re, fn] of routes) {
      if (re.test(url)) {
        const out = fn(url, init);
        const [status, body] = Array.isArray(out) && typeof out[0] === "number" ? (out as [number, unknown]) : [200, out];
        return new Response(body == null ? "" : JSON.stringify(body), { status });
      }
    }
    return new Response("{}", { status: 404 });
  };
}

test("sources report not connected without credentials", async () => {
  assert.equal((await loadGithub(app, undefined)).connection.state, "not_connected");
  assert.equal((await loadAppStore(app, {})).connection.state, "not_connected");
  assert.equal((await loadPlay(app, undefined)).connection.state, "not_connected");
  assert.equal((await loadPlay({ ...app, android: null }, "{}")).connection.state, "not_configured");
});

test("github filters runs by workflow path and loads jobs", async () => {
  const fetch = fakeFetch([
    [/\/jobs/, () => ({ jobs: [{ name: "build", status: "completed", conclusion: "success", html_url: "u" }] })],
    [/\/actions\/runs\?/, () => ({
      workflow_runs: [
        { id: 1, name: "iOS release", path: ".github/workflows/ios-release.yml", status: "completed", conclusion: "success", run_number: 7, head_sha: "abcdef123", html_url: "x" },
        { id: 2, name: "Lint", path: ".github/workflows/lint.yml", status: "completed", conclusion: "failure" },
      ],
    })],
  ]);
  const result = await loadGithub(app, "t", fetch);
  assert.equal(result.connection.state, "connected");
  assert.equal(result.runs.length, 1);
  assert.equal(result.runs[0].sha, "abcdef1");
  assert.equal(result.runs[0].jobs[0].status, "success");
});

test("github lists auto-fix PRs and issues from the release-autofix workflow", async () => {
  const marker = (o: object) => `body\n<!-- release-autofix: ${JSON.stringify(o)} -->`;
  const fetch = fakeFetch([
    [/\/workflows\/release-autofix\.yml\/runs/, () => ({
      workflow_runs: [
        { id: 10, name: "Release auto-fix", path: ".github/workflows/release-autofix.yml", status: "completed", conclusion: "success", event: "workflow_run" },
        { id: 11, name: "Release auto-fix", path: ".github/workflows/release-autofix.yml", status: "completed", conclusion: "skipped", event: "pull_request" },
      ],
    })],
    [/\/issues\?labels=release-autofix/, () => [
      { number: 5, title: "Register widget App ID", state: "open", html_url: "pr5", pull_request: { merged_at: null },
        body: marker({ workflow: ".github/workflows/ios-release.yml", run: 1, outcome: "fixed", attempt: 1 }) },
      { number: 4, title: "Release failure needs a person", state: "closed", html_url: "i4", body: marker({ workflow: ".github/workflows/ios-release.yml", run: 3, outcome: "needs_human" }) },
      { number: 3, title: "Old fix", state: "closed", html_url: "pr3", pull_request: { merged_at: "2026-12-01T00:00:00Z" }, body: "no marker" },
    ]],
    [/\/jobs/, () => ({ jobs: [] })],
    [/\/actions\/runs\?/, () => ({ workflow_runs: [] })],
  ]);
  const { autofix } = await loadGithub(app, "t", fetch);
  assert.equal(autofix.installed, true);
  assert.deepEqual(autofix.runs.map((r) => r.id), [10]);
  assert.deepEqual(autofix.items.map((i) => [i.kind, i.state, i.outcome, i.failedRunId]), [
    ["pr", "open", "fixed", 1],
    ["issue", "closed", "needs_human", 3],
    ["pr", "merged", "unknown", null],
  ]);
  assert.equal(autofix.detail, "1 open, 3 recent.");
});

test("github reports auto-fix as not installed when the workflow is missing", async () => {
  const fetch = fakeFetch([[/\/actions\/runs\?/, () => ({ workflow_runs: [] })]]);
  const { autofix } = await loadGithub(app, "t", fetch);
  assert.equal(autofix.installed, false);
  assert.match(autofix.detail, /release-autofix\.yml/);
});

test("auto-fix marker parsing takes the last marker and tolerates junk", () => {
  assert.equal(parseAutofixMarker(null).outcome, "unknown");
  assert.equal(parseAutofixMarker("<!-- release-autofix: {bad -->").workflow, null);
  const both = '<!-- release-autofix: {"run":1,"outcome":"fixed"} --> x <!-- release-autofix: {"run":2,"outcome":"gave_up"} -->';
  assert.deepEqual(parseAutofixMarker(both), { workflow: null, run: 2, outcome: "gave_up", attempt: null });
});

test("app store signs ES256 and parses builds, versions and listings", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  let auth = "";
  const fetch = fakeFetch([
    [/\/apps\?filter/, (_u, init) => {
      auth = String((init?.headers as Record<string, string>).Authorization);
      return { data: [{ id: "123", attributes: { name: "CrowdPop" } }] };
    }],
    [/\/builds\?/, () => ({
      data: [{ id: "b1", attributes: { version: "42", uploadedDate: "2026-12-01T00:00:00Z", processingState: "VALID", expired: false },
        relationships: { preReleaseVersion: { data: { type: "preReleaseVersions", id: "p1" } }, buildBetaDetail: { data: { type: "buildBetaDetails", id: "d1" } } } }],
      included: [
        { type: "preReleaseVersions", id: "p1", attributes: { version: "1.2.0" } },
        { type: "buildBetaDetails", id: "d1", attributes: { internalBuildState: "IN_BETA_TESTING", externalBuildState: "READY_FOR_BETA_SUBMISSION" } },
      ],
    })],
    [/\/betaGroups/, () => ({ data: [{ id: "g", attributes: { name: "Team", isInternalGroup: true } }] })],
    [/\/apps\/123\/appStoreVersions\?limit=5/, () => ({ data: [{ id: "v1", attributes: { versionString: "1.2.0", appVersionState: "WAITING_FOR_REVIEW", platform: "IOS" } }] })],
    [/\/apps\/123\/appStoreVersions\?limit=1/, () => ({ data: [{ id: "v1" }] })],
    [/\/reviewSubmissions/, () => ({ data: [] })],
    [/\/apps\/123\/appInfos/, () => ({ data: [{ id: "i1", attributes: { state: "READY_FOR_DISTRIBUTION" } }] })],
    [/\/appInfoLocalizations/, () => ({ data: [{ attributes: { locale: "en-AU", name: "CrowdPop", subtitle: "Events" } }] })],
    [/\/appStoreVersionLocalizations/, () => ({ data: [{ attributes: { locale: "en-AU", description: "Desc", whatsNew: "Fixes" } }] })],
  ]);
  const result = await loadAppStore(app, { issuerId: "iss", keyId: "KEY123", privateKey: pem.replace(/\n/g, "\\n") }, fetch);
  assert.equal(result.connection.state, "connected", result.connection.detail);
  assert.equal(result.builds[0].version, "1.2.0");
  assert.equal(result.builds[0].internalState, "IN_BETA_TESTING");
  assert.equal(result.reviews[0].phase, "waiting_for_review");
  assert.equal(result.listings[0].title, "CrowdPop");
  assert.equal(result.listings[0].whatsNew, "Fixes");
  assert.equal(result.groups[0].internal, true);

  const [h, p, s] = auth.replace("Bearer ", "").split(".");
  assert.equal(JSON.parse(Buffer.from(h, "base64url").toString()).kid, "KEY123");
  assert.equal(JSON.parse(Buffer.from(p, "base64url").toString()).aud, "appstoreconnect-v1");
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
});

test("play reads tracks through a discarded edit", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const sa = JSON.stringify({ client_email: "sa@x.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  const calls: string[] = [];
  const fetch = fakeFetch([
    [/oauth2/, () => ({ access_token: "tok", expires_in: 3600 })],
    [/\/edits\/e1\/tracks/, () => ({ tracks: [
      { track: "internal", releases: [{ name: "1.2.0", versionCodes: ["42"], status: "completed" }] },
      { track: "production", releases: [{ name: "1.1.0", versionCodes: ["40"], status: "inProgress", userFraction: 0.2 }] },
    ] })],
    [/\/edits\/e1\/listings/, () => ({ listings: [{ language: "en-AU", title: "CrowdPop", shortDescription: "Short" }] })],
    [/\/edits\/e1$/, () => [204, null]],
    [/\/edits$/, () => ({ id: "e1" })],
  ], calls);
  const result = await loadPlay(app, sa, fetch);
  assert.equal(result.connection.state, "connected", result.connection.detail);
  assert.deepEqual(result.tracks.map((t) => t.track), ["production", "internal"]);
  assert.equal(result.reviews[0].phase, "rolling_out");
  assert.equal(result.listings[0].shortDescription, "Short");
  assert.ok(calls.some((c) => c.startsWith("DELETE") && c.endsWith("/edits/e1")));
  assert.ok(!calls.some((c) => c.includes(":commit")));
});

test("app store falls back to individual key JWT on 401", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const fetch = fakeFetch([
    [/.*/, (_u, init) => {
      const auth = String((init?.headers as Record<string, string>).Authorization).replace("Bearer ", "");
      const payload = JSON.parse(Buffer.from(auth.split(".")[1], "base64url").toString());
      if (payload.sub !== "user") return [401, { errors: [] }];
      return { data: [{ id: "123", attributes: { name: "CrowdPop" } }] };
    }],
  ]);
  const result = await loadAppStore(app, { issuerId: "wrong-issuer", keyId: "INDIV12345", privateKey: pem }, fetch);
  assert.equal(result.connection.state, "connected", result.connection.detail);
});
