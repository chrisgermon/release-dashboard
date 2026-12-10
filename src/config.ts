import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { AppConfig } from "./types.ts";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BUNDLE = /^[A-Za-z0-9._-]+$/;
const TEAM = /^[A-Z0-9]{10}$/;

function fail(message: string): never {
  throw new Error(message);
}

function obj(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function reqStr(source: Record<string, unknown>, key: string, label: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.trim() === "") fail(`${label} is required`);
  return value.trim();
}

function workflowPaths(source: Record<string, unknown>, label: string): string[] {
  const value = source.workflowPaths ?? [];
  if (!Array.isArray(value)) fail(`${label}.workflowPaths must be an array`);
  return value.map((entry, i) => {
    if (typeof entry !== "string" || !/^\.github\/workflows\/[^/]+\.ya?ml$/.test(entry.trim())) {
      fail(`${label}.workflowPaths[${i}] must look like .github/workflows/name.yml`);
    }
    return entry.trim();
  });
}

export function parseApps(value: unknown): AppConfig[] {
  const file = obj(value, "config");
  if (!Array.isArray(file.apps) || file.apps.length === 0) fail("config.apps must be a non-empty array");
  const seen = new Set<string>();
  return file.apps.map((entry, index) => {
    const label = `apps[${index}]`;
    const app = obj(entry, label);
    const id = reqStr(app, "id", `${label}.id`);
    if (!SLUG.test(id)) fail(`${label}.id must be a lowercase slug`);
    if (seen.has(id)) fail(`duplicate app id ${id}`);
    seen.add(id);
    const repository = reqStr(app, "repository", `${label}.repository`);
    if (!REPO.test(repository)) fail(`${label}.repository must look like owner/name`);

    let ios: AppConfig["ios"] = null;
    if (app.ios != null) {
      const o = obj(app.ios, `${label}.ios`);
      const bundleId = reqStr(o, "bundleId", `${label}.ios.bundleId`);
      const teamId = reqStr(o, "teamId", `${label}.ios.teamId`);
      if (!BUNDLE.test(bundleId)) fail(`${label}.ios.bundleId is not a bundle id`);
      if (!TEAM.test(teamId)) fail(`${label}.ios.teamId must be a 10 character Apple team id`);
      ios = { bundleId, teamId };
    }
    let android: AppConfig["android"] = null;
    if (app.android != null) {
      const o = obj(app.android, `${label}.android`);
      const packageName = reqStr(o, "packageName", `${label}.android.packageName`);
      if (!BUNDLE.test(packageName)) fail(`${label}.android.packageName is not a package name`);
      android = { packageName };
    }
    const config: AppConfig = {
      id,
      name: reqStr(app, "name", `${label}.name`),
      stack: typeof app.stack === "string" && app.stack.trim() ? app.stack.trim() : "native",
      repository,
      workflowPaths: workflowPaths(app, label),
      ios,
      android,
    };
    return config;
  });
}

export function defaultConfigPath(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../config/apps.json");
}

/** APPS_CONFIG may be a file path or inline JSON. */
export async function loadApps(source: string | undefined): Promise<AppConfig[]> {
  const raw = source?.trim() || defaultConfigPath();
  const text = raw.startsWith("{") ? raw : await readFile(raw, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail(`Could not parse apps config${raw.startsWith("{") ? "" : ` at ${raw}`}`);
  }
  return parseApps(parsed);
}
