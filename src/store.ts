import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseApps } from "./config.ts";
import type { AppConfig } from "./types.ts";

/** Keys that can be set from the Settings page. Order is the display order. */
export const SECRET_KEYS = [
  "GITHUB_TOKEN",
  "APP_STORE_CONNECT_ISSUER_ID",
  "APP_STORE_CONNECT_KEY_ID",
  "APP_STORE_CONNECT_PRIVATE_KEY",
  "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

/** Values that are identifiers, not secrets, and can be shown in full. */
const PLAIN: ReadonlySet<string> = new Set(["APP_STORE_CONNECT_ISSUER_ID", "APP_STORE_CONNECT_KEY_ID"]);

export type AscKey = { issuerId?: string; keyId: string; privateKey: string };
type SettingsFile = {
  apps?: AppConfig[];
  secrets?: Partial<Record<SecretKey, string>>;
  /** App Store Connect keys per Apple team id. Apps without one use the default key. */
  ascKeys?: Record<string, AscKey>;
  /** Key the release auto-fix agent uses, pushed to each app repo as an Actions secret. */
  autofixKey?: string;
};

export type AscKeyStatus = {
  teamId: string;
  apps: string[];
  source: "team" | "default" | null;
  keyId: string | null;
  issuerId: string | null;
};

const TEAM = /^[A-Z0-9]{10}$/;

export type SecretStatus = { key: SecretKey; set: boolean; source: "settings" | "env" | null; hint: string | null };

export class SettingsStore {
  readonly file: string;
  private data: SettingsFile = {};
  private readonly env: NodeJS.ProcessEnv;
  private readonly fileApps: AppConfig[];

  constructor(dataDir: string, fileApps: AppConfig[], env: NodeJS.ProcessEnv = process.env) {
    this.file = path.join(dataDir, "settings.json");
    this.fileApps = fileApps;
    this.env = env;
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as SettingsFile;
      this.data = {
        apps: parsed.apps ? parseApps({ apps: parsed.apps }) : undefined,
        secrets: parsed.secrets ?? {},
        ascKeys: parsed.ascKeys ?? {},
        autofixKey: parsed.autofixKey,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Could not read ${this.file}:`, error);
      this.data = {};
    }
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    await rename(tmp, this.file);
  }

  apps(): AppConfig[] {
    return this.data.apps ?? this.fileApps;
  }

  appsSource(): "settings" | "file" {
    return this.data.apps ? "settings" : "file";
  }

  async setApps(input: unknown): Promise<AppConfig[]> {
    const apps = parseApps({ apps: input });
    this.data.apps = apps;
    await this.save();
    return apps;
  }

  async resetApps(): Promise<void> {
    delete this.data.apps;
    await this.save();
  }

  /** Stored value wins over the process environment. */
  secret(key: SecretKey): string | undefined {
    return this.data.secrets?.[key]?.trim() || this.env[key]?.trim() || undefined;
  }

  mergedEnv(): NodeJS.ProcessEnv {
    const merged: NodeJS.ProcessEnv = { ...this.env };
    for (const key of SECRET_KEYS) merged[key] = this.secret(key);
    return merged;
  }

  async setSecrets(input: unknown): Promise<void> {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected an object of keys");
    const secrets = { ...(this.data.secrets ?? {}) };
    for (const [key, value] of Object.entries(input)) {
      if (!(SECRET_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown setting ${key}`);
      if (value === null || value === "") delete secrets[key as SecretKey];
      else if (typeof value === "string") secrets[key as SecretKey] = value.trim();
      else throw new Error(`${key} must be a string`);
    }
    this.data.secrets = secrets;
    await this.save();
  }

  /** Key for an Apple team: the team's own key, else the default APP_STORE_CONNECT_* values. */
  ascKeyFor(teamId: string | undefined): { issuerId?: string; keyId?: string; privateKey?: string } {
    const own = teamId ? this.data.ascKeys?.[teamId] : undefined;
    if (own) return { issuerId: own.issuerId || undefined, keyId: own.keyId, privateKey: own.privateKey };
    return {
      issuerId: this.secret("APP_STORE_CONNECT_ISSUER_ID"),
      keyId: this.secret("APP_STORE_CONNECT_KEY_ID"),
      privateKey: this.secret("APP_STORE_CONNECT_PRIVATE_KEY"),
    };
  }

  async setAscKey(input: unknown): Promise<void> {
    const body = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
    const teamId = typeof body?.teamId === "string" ? body.teamId.trim() : "";
    if (!TEAM.test(teamId)) throw new Error("teamId must be a 10 character Apple team id");
    const keys = { ...(this.data.ascKeys ?? {}) };
    if (body?.clear === true) {
      delete keys[teamId];
    } else {
      const str = (k: string) => (typeof body?.[k] === "string" ? (body[k] as string).trim() : "");
      const existing = keys[teamId];
      const keyId = str("keyId") || existing?.keyId || "";
      const privateKey = str("privateKey") || existing?.privateKey || "";
      const issuerId = str("issuerId") || existing?.issuerId || "";
      if (!/^[A-Z0-9]{10}$/.test(keyId)) throw new Error("keyId must be the 10 character key id");
      if (!privateKey) throw new Error("Paste the .p8 key");
      if (issuerId && !/^[0-9a-f-]{36}$/i.test(issuerId)) throw new Error("issuerId must be a UUID");
      keys[teamId] = { issuerId: issuerId || undefined, keyId, privateKey };
    }
    this.data.ascKeys = keys;
    await this.save();
  }

  ascKeyStatus(): AscKeyStatus[] {
    const teams = new Map<string, string[]>();
    for (const app of this.apps()) if (app.ios) teams.set(app.ios.teamId, [...(teams.get(app.ios.teamId) ?? []), app.name]);
    for (const teamId of Object.keys(this.data.ascKeys ?? {})) if (!teams.has(teamId)) teams.set(teamId, []);
    return [...teams.entries()].map(([teamId, apps]) => {
      const own = this.data.ascKeys?.[teamId];
      const def = this.ascKeyFor(undefined);
      const usable = own ?? (def.keyId && def.privateKey ? def : null);
      return {
        teamId,
        apps,
        source: own ? "team" : usable ? "default" : null,
        keyId: usable?.keyId ?? null,
        issuerId: usable?.issuerId ?? null,
      };
    });
  }

  autofixKey(): string | undefined {
    return this.data.autofixKey?.trim() || undefined;
  }

  async setAutofixKey(value: unknown): Promise<string> {
    if (typeof value !== "string" || !value.trim()) throw new Error("Paste the OpenRouter API key");
    const key = value.trim();
    if (/\s/.test(key) || key.length < 20 || key.length > 400) throw new Error("That doesn't look like an API key");
    this.data.autofixKey = key;
    await this.save();
    return key;
  }

  async clearAutofixKey(): Promise<void> {
    delete this.data.autofixKey;
    await this.save();
  }

  /** Repositories of the configured apps, each once. */
  repositories(): { repository: string; apps: string[] }[] {
    const repos = new Map<string, string[]>();
    for (const app of this.apps()) repos.set(app.repository, [...(repos.get(app.repository) ?? []), app.name]);
    return [...repos.entries()].map(([repository, apps]) => ({ repository, apps }));
  }

  autofixKeyStatus(): { set: boolean; hint: string | null } {
    const key = this.autofixKey();
    return { set: Boolean(key), hint: key ? `…${key.slice(-4)}` : null };
  }

  secretStatus(): SecretStatus[] {
    return SECRET_KEYS.map((key) => {
      const stored = this.data.secrets?.[key]?.trim();
      const fromEnv = this.env[key]?.trim();
      const value = stored || fromEnv;
      return { key, set: Boolean(value), source: stored ? "settings" : fromEnv ? "env" : null, hint: value ? hint(key, value) : null };
    });
  }
}

function hint(key: string, value: string): string {
  if (PLAIN.has(key)) return value;
  if (key === "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON") {
    const email = /"client_email"\s*:\s*"([^"]+)"/.exec(value)?.[1];
    if (email) return email;
    try {
      const decoded = Buffer.from(value, "base64").toString("utf8");
      const e = /"client_email"\s*:\s*"([^"]+)"/.exec(decoded)?.[1];
      if (e) return e;
    } catch {
      /* not base64 */
    }
    return "service account set";
  }
  if (key === "APP_STORE_CONNECT_PRIVATE_KEY") return value.includes("BEGIN") || value.length > 100 ? ".p8 key set" : "set";
  return `…${value.slice(-4)}`;
}
