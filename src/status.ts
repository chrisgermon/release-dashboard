import type { CiStatus, PlayReleaseStatus, ReviewPhase } from "./types.ts";

export function ciStatus(status: string | null, conclusion: string | null): CiStatus {
  if (status === "queued" || status === "waiting" || status === "pending" || status === "requested") return "queued";
  if (status === "in_progress") return "in_progress";
  if (status !== "completed") return "unknown";
  switch (conclusion) {
    case "success":
      return "success";
    case "failure":
    case "timed_out":
    case "startup_failure":
    case "action_required":
      return "failure";
    case "cancelled":
      return "cancelled";
    case "skipped":
    case "neutral":
      return "skipped";
    default:
      return "unknown";
  }
}

/** App Store version state (appVersionState or legacy appStoreState). */
export function appStorePhase(state: string): ReviewPhase {
  switch (state) {
    case "PREPARE_FOR_SUBMISSION":
      return "preparing";
    case "DEVELOPER_REJECTED":
      return "draft";
    case "READY_FOR_REVIEW":
    case "WAITING_FOR_REVIEW":
    case "WAITING_FOR_EXPORT_COMPLIANCE":
      return "waiting_for_review";
    case "IN_REVIEW":
    case "PROCESSING_FOR_APP_STORE":
    case "PROCESSING_FOR_DISTRIBUTION":
      return "in_review";
    case "PENDING_DEVELOPER_RELEASE":
    case "PENDING_APPLE_RELEASE":
    case "PENDING_CONTRACT":
    case "ACCEPTED":
      return "pending_release";
    case "READY_FOR_SALE":
    case "READY_FOR_DISTRIBUTION":
    case "PREORDER_READY_FOR_SALE":
    case "REPLACED_WITH_NEW_VERSION":
      return "released";
    case "REJECTED":
    case "METADATA_REJECTED":
    case "INVALID_BINARY":
      return "rejected";
    case "REMOVED_FROM_SALE":
    case "DEVELOPER_REMOVED_FROM_SALE":
      return "halted";
    default:
      return "unknown";
  }
}

/** reviewSubmissions state. */
export function submissionPhase(state: string): ReviewPhase {
  switch (state) {
    case "READY_FOR_REVIEW":
      return "preparing";
    case "WAITING_FOR_REVIEW":
      return "waiting_for_review";
    case "IN_REVIEW":
      return "in_review";
    case "UNRESOLVED_ISSUES":
      return "rejected";
    case "CANCELING":
      return "draft";
    case "COMPLETING":
    case "COMPLETE":
      return "released";
    default:
      return "unknown";
  }
}

export function playReleaseStatus(raw: string): PlayReleaseStatus {
  switch (raw) {
    case "draft":
      return "draft";
    case "inProgress":
      return "in_progress";
    case "halted":
      return "halted";
    case "completed":
      return "completed";
    default:
      return "unknown";
  }
}

export function playPhase(status: PlayReleaseStatus): ReviewPhase {
  switch (status) {
    case "draft":
      return "draft";
    case "in_progress":
      return "rolling_out";
    case "halted":
      return "halted";
    case "completed":
      return "released";
    default:
      return "unknown";
  }
}
