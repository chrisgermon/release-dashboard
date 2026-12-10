import assert from "node:assert/strict";
import { test } from "node:test";

import { appStorePhase, ciStatus, playPhase, playReleaseStatus, submissionPhase } from "../src/status.ts";

test("ci status", () => {
  assert.equal(ciStatus("completed", "success"), "success");
  assert.equal(ciStatus("completed", "timed_out"), "failure");
  assert.equal(ciStatus("in_progress", null), "in_progress");
  assert.equal(ciStatus("waiting", null), "queued");
});

test("app store phases", () => {
  assert.equal(appStorePhase("WAITING_FOR_REVIEW"), "waiting_for_review");
  assert.equal(appStorePhase("IN_REVIEW"), "in_review");
  assert.equal(appStorePhase("READY_FOR_SALE"), "released");
  assert.equal(appStorePhase("READY_FOR_DISTRIBUTION"), "released");
  assert.equal(appStorePhase("REJECTED"), "rejected");
  assert.equal(appStorePhase("METADATA_REJECTED"), "rejected");
  assert.equal(appStorePhase("PENDING_DEVELOPER_RELEASE"), "pending_release");
  assert.equal(appStorePhase("PREPARE_FOR_SUBMISSION"), "preparing");
  assert.equal(submissionPhase("UNRESOLVED_ISSUES"), "rejected");
});

test("play phases", () => {
  assert.equal(playPhase(playReleaseStatus("inProgress")), "rolling_out");
  assert.equal(playPhase(playReleaseStatus("completed")), "released");
  assert.equal(playPhase(playReleaseStatus("halted")), "halted");
});
