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

type SettingsFile = { apps?: AppConfig[]; secrets?: Partial<Record<SecretKey, string>> };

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
