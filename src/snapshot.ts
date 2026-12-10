import { loadAppStore, ascEnv } from "./sources/app-store.ts";
import { loadGithub } from "./sources/github.ts";
import { loadPlay } from "./sources/play.ts";
import type { AppConfig, AppSnapshot } from "./types.ts";

export type Sources = {
  github: (app: AppConfig) => ReturnType<typeof loadGithub>;
  appStore: (app: AppConfig) => ReturnType<typeof loadAppStore>;
  play: (app: AppConfig) => ReturnType<typeof loadPlay>;
};

/** getEnv is read on every call so keys saved in Settings apply without a restart. */
export function liveSources(
  getEnv: () => NodeJS.ProcessEnv = () => process.env,
  ascKeyFor?: (teamId: string | undefined) => ReturnType<typeof ascEnv>,
): Sources {
  return {
    github: (app) => loadGithub(app, getEnv().GITHUB_TOKEN?.trim() || undefined),
    appStore: (app) => loadAppStore(app, ascKeyFor ? ascKeyFor(app.ios?.teamId) : ascEnv(getEnv())),
    play: (app) => loadPlay(app, getEnv().GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim() || undefined),
  };
}

export async function buildSnapshot(app: AppConfig, sources: Sources): Promise<AppSnapshot> {
  const [github, appStore, play] = await Promise.all([sources.github(app), sources.appStore(app), sources.play(app)]);
  return {
    app: { ...app, repositoryUrl: `https://github.com/${app.repository}` },
    fetchedAt: new Date().toISOString(),
    sources: { github: github.connection, appStore: appStore.connection, play: play.connection },
    workflowRuns: github.runs,
    autofix: github.autofix,
    testflight: appStore.builds,
    testflightGroups: appStore.groups,
    playTracks: play.tracks,
    reviews: [...appStore.reviews, ...play.reviews],
    listings: [...appStore.listings, ...play.listings],
  };
}

/** Caches snapshots per app and collapses concurrent requests. */
export function cachedLoader(load: (app: AppConfig) => Promise<AppSnapshot>, ttlMs: number) {
  const cache = new Map<string, { at: number; value: Promise<AppSnapshot> }>();
  const get = (app: AppConfig, fresh = false): Promise<AppSnapshot> => {
    const hit = cache.get(app.id);
    if (!fresh && hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = load(app);
    cache.set(app.id, { at: Date.now(), value });
    value.catch(() => cache.delete(app.id));
    return value;
  };
  return Object.assign(get, { clear: () => cache.clear() });
}
