export type ConnectionState = "connected" | "not_connected" | "not_configured" | "error";

export type Connection = { state: ConnectionState; detail: string };

export type CiStatus = "queued" | "in_progress" | "success" | "failure" | "cancelled" | "skipped" | "unknown";

export type ReviewPhase =
  | "preparing"
  | "waiting_for_review"
  | "in_review"
  | "pending_release"
  | "released"
  | "rejected"
  | "rolling_out"
  | "halted"
  | "draft"
  | "unknown";

export type PlayReleaseStatus = "draft" | "in_progress" | "halted" | "completed" | "unknown";

export type AppConfig = {
  id: string;
  name: string;
  stack: string;
  repository: string;
  workflowPaths: string[];
  ios: { bundleId: string; teamId: string } | null;
  android: { packageName: string } | null;
};

export type WorkflowJob = { name: string; status: CiStatus; url: string | null };

export type WorkflowRun = {
  id: number;
  title: string;
  workflowName: string;
  path: string;
  number: number;
  attempt: number;
  event: string;
  branch: string;
  sha: string;
  status: CiStatus;
  rawStatus: string;
  rawConclusion: string | null;
  url: string;
  startedAt: string;
  updatedAt: string;
  actor: string | null;
  jobs: WorkflowJob[];
};

export type TestFlightBuild = {
  id: string;
  version: string | null;
  buildNumber: string;
  uploadedAt: string | null;
  processingState: string;
  expired: boolean;
  internalState: string | null;
  externalState: string | null;
  minOsVersion: string | null;
};

export type TestFlightGroup = { id: string; name: string; internal: boolean; publicLink: string | null };

export type ReleaseNote = { locale: string; text: string };

export type PlayRelease = {
  name: string | null;
  versionCodes: string[];
  status: PlayReleaseStatus;
  rawStatus: string;
  userFraction: number | null;
  notes: ReleaseNote[];
};

export type PlayTrack = { track: string; releases: PlayRelease[] };

export type ReviewItem = {
  store: "app_store" | "play";
  version: string | null;
  build: string | null;
  phase: ReviewPhase;
  rawStatus: string;
  track: string | null;
  updatedAt: string | null;
  detail: string;
};

export type Listing = {
  store: "app_store" | "play";
  locale: string;
  title: string | null;
  subtitle: string | null;
  shortDescription: string | null;
  description: string | null;
  keywords: string | null;
  promotionalText: string | null;
  whatsNew: string | null;
  supportUrl: string | null;
  marketingUrl: string | null;
  privacyPolicyUrl: string | null;
  video: string | null;
};

export type AutofixOutcome = "fixed" | "needs_human" | "gave_up" | "transient" | "unknown";

/** A PR or issue opened by an app repo's release-autofix.yml workflow. */
export type AutofixItem = {
  kind: "pr" | "issue";
  number: number;
  title: string;
  state: "open" | "merged" | "closed";
  outcome: AutofixOutcome;
  workflowPath: string | null;
  failedRunId: number | null;
  attempt: number | null;
  url: string;
  createdAt: string;
  updatedAt: string;
};

export type Autofix = {
  /** false when the repo has no .github/workflows/release-autofix.yml. */
  installed: boolean;
  detail: string;
  runs: WorkflowRun[];
  items: AutofixItem[];
};

export type AppSnapshot = {
  app: AppConfig & { repositoryUrl: string };
  fetchedAt: string;
  sources: { github: Connection; appStore: Connection; play: Connection };
  workflowRuns: WorkflowRun[];
  autofix: Autofix;
  testflight: TestFlightBuild[];
  testflightGroups: TestFlightGroup[];
  playTracks: PlayTrack[];
  reviews: ReviewItem[];
  listings: Listing[];
};
