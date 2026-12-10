import type { FetchLike } from "../http.ts";
import { asArray, asRecord, errorMessage, num, requestJson, str } from "../http.ts";
import { ciStatus } from "../status.ts";
import type { AppConfig, Connection, WorkflowJob, WorkflowRun } from "../types.ts";

const API = "https://api.github.com";
const RUNS_WITH_JOBS = 6;

export type GithubResult = { connection: Connection; runs: WorkflowRun[] };

export async function loadGithub(
  app: AppConfig,
  token: string | undefined,
  fetchImpl: FetchLike = fetch,
): Promise<GithubResult> {
  if (!token) {
    return {
      connection: { state: "not_connected", detail: "Set GITHUB_TOKEN (Actions: Read) to list workflow runs." },
      runs: [],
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

    const scope = wanted.size ? `${wanted.size} workflow file${wanted.size > 1 ? "s" : ""}` : "all workflows";
    return { connection: { state: "connected", detail: `${app.repository}, ${scope}.` }, runs };
  } catch (error) {
    return { connection: { state: "error", detail: errorMessage(error) }, runs: [] };
  }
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
