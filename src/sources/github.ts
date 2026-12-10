import type { FetchLike } from "../http.ts";
import { asArray, asRecord, errorMessage, num, requestJson, str } from "../http.ts";
import { ciStatus } from "../status.ts";
import type { AppConfig, Autofix, AutofixItem, AutofixOutcome, Connection, WorkflowJob, WorkflowRun } from "../types.ts";

const API = "https://api.github.com";
const RUNS_WITH_JOBS = 6;

/** File and label used by the release auto-fix workflow (release-dashboard templates/release-autofix.yml). */
export const AUTOFIX_WORKFLOW = "release-autofix.yml";
export const AUTOFIX_LABEL = "release-autofix";

export type GithubResult = { connection: Connection; runs: WorkflowRun[]; autofix: Autofix };

const noAutofix = (detail: string): Autofix => ({ installed: false, detail, runs: [], items: [] });

export async function loadGithub(
  app: AppConfig,
  token: string | undefined,
  fetchImpl: FetchLike = fetch,
): Promise<GithubResult> {
  if (!token) {
    return {
      connection: { state: "not_connected", detail: "Set GITHUB_TOKEN (Actions: Read) to list workflow runs." },
      runs: [],
      autofix: noAutofix("Needs GITHUB_TOKEN."),
    };
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "release-dashboard",
  };
  try {
    const result = await requestJson(fetchImpl, `${API}/repos/${app.repository}/actions/runs?per_page=50`, { headers });
    if (result.status === 404) throw new Error(`Repository ${app.repository} not found, or the token cannot see it.`);
    if (result.status === 401 || result.status === 403) throw new Error(`GitHub rejected the token (${result.status}).`);
    if (result.status >= 400) throw new Error(`GitHub returned ${result.status}.`);

    const wanted = new Set(app.workflowPaths);
    const runs = asArray(asRecord(result.body)?.workflow_runs)
      .map(parseRun)
      .filter((run): run is WorkflowRun => run !== null)
      .filter((run) => wanted.size === 0 || wanted.has(run.path))
      .slice(0, 20);

    await Promise.all(
      runs.slice(0, RUNS_WITH_JOBS).map(async (run) => {
        const jobs = await requestJson(fetchImpl, `${API}/repos/${app.repository}/actions/runs/${run.id}/jobs?per_page=50`, {
          headers,
        }).catch(() => null);
        if (jobs && jobs.status === 200) run.jobs = asArray(asRecord(jobs.body)?.jobs).map(parseJob);
      }),
    );

    const autofix = await loadAutofix(app, headers, fetchImpl);

    const scope = wanted.size ? `${wanted.size} workflow file${wanted.size > 1 ? "s" : ""}` : "all workflows";
    return { connection: { state: "connected", detail: `${app.repository}, ${scope}.` }, runs, autofix };
  } catch (error) {
    return { connection: { state: "error", detail: errorMessage(error) }, runs: [], autofix: noAutofix("GitHub is not reachable.") };
  }
}

async function loadAutofix(app: AppConfig, headers: Record<string, string>, fetchImpl: FetchLike): Promise<Autofix> {
  const repo = app.repository;
  const [runs, issues] = await Promise.all([
    requestJson(fetchImpl, `${API}/repos/${repo}/actions/workflows/${AUTOFIX_WORKFLOW}/runs?per_page=30`, { headers }).catch(() => null),
    requestJson(fetchImpl, `${API}/repos/${repo}/issues?labels=${AUTOFIX_LABEL}&state=all&sort=created&direction=desc&per_page=30`, {
      headers,
    }).catch(() => null),
  ]);
  if (!runs || runs.status === 404) {
    return noAutofix(`No .github/workflows/${AUTOFIX_WORKFLOW} in ${repo}.`);
  }
  // The workflow also starts (and skips) on every closed PR; only show runs that did something.
  const autofixRuns = runs.status === 200
    ? asArray(asRecord(runs.body)?.workflow_runs)
        .map(parseRun)
        .filter((run): run is WorkflowRun => run !== null && run.status !== "skipped")
        .slice(0, 10)
    : [];
  const items = issues && issues.status === 200
    ? asArray(issues.body).map(parseAutofixItem).filter((item): item is AutofixItem => item !== null)
    : [];
  const detail = issues && issues.status !== 200
    ? `Installed, but the token cannot list issues (${issues.status}). Give it Issues: Read and Pull requests: Read.`
    : `${items.filter((i) => i.state === "open").length} open, ${items.length} recent.`;
  return { installed: true, detail, runs: autofixRuns, items };
}

const OUTCOMES: AutofixOutcome[] = ["fixed", "needs_human", "gave_up", "transient"];

/** Reads the hidden `<!-- release-autofix: {...} -->` marker the workflow writes into each PR and issue. */
export function parseAutofixMarker(body: string | null): { workflow: string | null; run: number | null; outcome: AutofixOutcome; attempt: number | null } {
  const matches = [...(body ?? "").matchAll(/<!-- release-autofix: (\{.*?\}) -->/g)];
  let data: Record<string, unknown> | null = null;
  try {
    data = matches.length ? asRecord(JSON.parse(matches[matches.length - 1][1])) : null;
  } catch {
    data = null;
  }
  const outcome = str(data?.outcome) as AutofixOutcome | null;
  return {
    workflow: str(data?.workflow),
    run: num(data?.run),
    outcome: outcome && OUTCOMES.includes(outcome) ? outcome : "unknown",
    attempt: num(data?.attempt),
  };
}

function parseAutofixItem(entry: unknown): AutofixItem | null {
  const issue = asRecord(entry);
  const number = num(issue?.number);
  if (!issue || number === null) return null;
  const pr = asRecord(issue.pull_request);
  const marker = parseAutofixMarker(str(issue.body));
  const state = str(issue.state) === "open" ? "open" : pr && str(pr.merged_at) ? "merged" : "closed";
  return {
    kind: pr ? "pr" : "issue",
    number,
    title: str(issue.title) ?? `#${number}`,
    state,
    outcome: marker.outcome,
    workflowPath: marker.workflow,
    failedRunId: marker.run,
    attempt: marker.attempt,
    url: str(issue.html_url) ?? "",
    createdAt: str(issue.created_at) ?? "",
    updatedAt: str(issue.updated_at) ?? "",
  };
}

function parseRun(entry: unknown): WorkflowRun | null {
  const run = asRecord(entry);
  const id = num(run?.id);
  if (!run || id === null) return null;
  const rawStatus = str(run.status) ?? "unknown";
  const rawConclusion = str(run.conclusion);
  return {
    id,
    title: str(run.display_title) ?? str(run.name) ?? `Run ${id}`,
    workflowName: str(run.name) ?? "workflow",
    path: (str(run.path) ?? "").split("@")[0],
    number: num(run.run_number) ?? 0,
    attempt: num(run.run_attempt) ?? 1,
    event: str(run.event) ?? "",
    branch: str(run.head_branch) ?? "",
    sha: (str(run.head_sha) ?? "").slice(0, 7),
    status: ciStatus(rawStatus, rawConclusion),
    rawStatus,
    rawConclusion,
    url: str(run.html_url) ?? "",
    startedAt: str(run.run_started_at) ?? str(run.created_at) ?? "",
    updatedAt: str(run.updated_at) ?? "",
    actor: str(asRecord(run.actor)?.login),
    jobs: [],
  };
}

function parseJob(entry: unknown): WorkflowJob {
  const job = asRecord(entry);
  return {
    name: str(job?.name) ?? "job",
    status: ciStatus(str(job?.status), str(job?.conclusion)),
    url: str(job?.html_url),
  };
}
