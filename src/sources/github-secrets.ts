import type { FetchLike } from "../http.ts";
import { asRecord, errorMessage, requestJson, str } from "../http.ts";
import { seal } from "../sealedbox.ts";

const API = "https://api.github.com";

/** Actions secret the release auto-fix workflow reads in every app repo. */
export const AUTOFIX_SECRET = "OPENROUTER_API_KEY";

export type RepoSecretResult = { repository: string; ok: boolean; detail: string; updatedAt: string | null };

const NEEDS = "The dashboard's GitHub token needs the Secrets permission (Read and write) on this repository.";

function headers(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "release-dashboard",
  };
}

function explain(status: number, what: string): string {
  if (status === 401) return "GitHub rejected the token (401).";
  if (status === 403 || status === 404) return `${what} was refused (${status}). ${NEEDS}`;
  return `${what} failed: GitHub returned ${status}.`;
}

/** Encrypts the value with the repo's Actions public key and stores it as an Actions secret. */
export async function putRepoSecret(
  repository: string,
  name: string,
  value: string,
  token: string,
  fetchImpl: FetchLike = fetch,
): Promise<RepoSecretResult> {
  try {
    const key = await requestJson(fetchImpl, `${API}/repos/${repository}/actions/secrets/public-key`, { headers: headers(token) });
    if (key.status !== 200) return { repository, ok: false, detail: explain(key.status, "Reading the repo's public key"), updatedAt: null };
    const body = asRecord(key.body);
    const keyId = str(body?.key_id);
    const publicKey = str(body?.key);
    if (!keyId || !publicKey) return { repository, ok: false, detail: "GitHub sent no public key.", updatedAt: null };
    const encrypted = Buffer.from(seal(Buffer.from(value, "utf8"), Buffer.from(publicKey, "base64"))).toString("base64");
    const put = await requestJson(fetchImpl, `${API}/repos/${repository}/actions/secrets/${name}`, {
      method: "PUT",
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: JSON.stringify({ encrypted_value: encrypted, key_id: keyId }),
    });
    if (put.status !== 201 && put.status !== 204) return { repository, ok: false, detail: explain(put.status, "Saving the secret"), updatedAt: null };
    return { repository, ok: true, detail: put.status === 201 ? "Added" : "Updated", updatedAt: new Date().toISOString() };
  } catch (error) {
    return { repository, ok: false, detail: errorMessage(error), updatedAt: null };
  }
}

/** Whether the secret exists in the repo, and when it last changed. Never reads the value (GitHub can't). */
export async function repoSecretStatus(
  repository: string,
  name: string,
  token: string,
  fetchImpl: FetchLike = fetch,
): Promise<RepoSecretResult> {
  try {
    const res = await requestJson(fetchImpl, `${API}/repos/${repository}/actions/secrets/${name}`, { headers: headers(token) });
    if (res.status === 200) {
      const updatedAt = str(asRecord(res.body)?.updated_at);
      return { repository, ok: true, detail: "Set", updatedAt };
    }
    if (res.status === 404) {
      // 404 is both "no such secret" and "token can't see secrets"; the public key tells them apart.
      const key = await requestJson(fetchImpl, `${API}/repos/${repository}/actions/secrets/public-key`, { headers: headers(token) });
      return { repository, ok: false, detail: key.status === 200 ? "Not set" : explain(key.status, "Reading secrets"), updatedAt: null };
    }
    return { repository, ok: false, detail: explain(res.status, "Reading secrets"), updatedAt: null };
  } catch (error) {
    return { repository, ok: false, detail: errorMessage(error), updatedAt: null };
  }
}
