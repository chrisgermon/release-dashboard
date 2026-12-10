import type { FetchLike } from "../http.ts";
import { asArray, asRecord, errorMessage, normalizeSecret, requestJson, str } from "../http.ts";
import { signJwt } from "../jwt.ts";
import { appStorePhase, submissionPhase } from "../status.ts";
import type { AppConfig, Connection, Listing, ReviewItem, TestFlightBuild, TestFlightGroup } from "../types.ts";

const API = "https://api.appstoreconnect.apple.com/v1";

export type AscEnv = { issuerId?: string; keyId?: string; privateKey?: string };

export type AppStoreResult = {
  connection: Connection;
  builds: TestFlightBuild[];
  groups: TestFlightGroup[];
  reviews: ReviewItem[];
  listings: Listing[];
};

export function ascEnv(env: NodeJS.ProcessEnv = process.env): AscEnv {
  return {
    issuerId: env.APP_STORE_CONNECT_ISSUER_ID?.trim() || undefined,
    keyId: env.APP_STORE_CONNECT_KEY_ID?.trim() || undefined,
    privateKey: env.APP_STORE_CONNECT_PRIVATE_KEY?.trim() || undefined,
  };
}

type KeyKind = "team" | "individual";
let cachedToken: { key: string; token: string; exp: number } | null = null;
/** Remembers which JWT shape Apple accepted for a key id. */
const keyKinds = new Map<string, KeyKind>();

function ascToken(env: Required<AscEnv>, kind: KeyKind): string {
  const now = Math.floor(Date.now() / 1000);
  const cacheKey = `${kind}:${env.issuerId}:${env.keyId}`;
  if (cachedToken && cachedToken.key === cacheKey && cachedToken.exp - 60 > now) return cachedToken.token;
  const exp = now + 15 * 60;
  // Team keys carry the issuer id. Individual keys use sub "user" and no issuer.
  const payload = kind === "team" ? { iss: env.issuerId, iat: now, exp, aud: "appstoreconnect-v1" } : { sub: "user", iat: now, exp, aud: "appstoreconnect-v1" };
  const token = signJwt(payload, normalizeSecret(env.privateKey), "ES256", { kid: env.keyId });
  cachedToken = { key: cacheKey, token, exp };
  return token;
}

type JsonApi = { data: unknown; included: unknown[] };

export async function loadAppStore(app: AppConfig, env: AscEnv = ascEnv(), fetchImpl: FetchLike = fetch): Promise<AppStoreResult> {
  const empty = { builds: [], groups: [], reviews: [], listings: [] };
  if (!app.ios) {
    return { connection: { state: "not_configured", detail: "No ios.bundleId in the app config." }, ...empty };
  }
  if (!env.keyId || !env.privateKey) {
    return {
      connection: {
        state: "not_connected",
        detail: "Set APP_STORE_CONNECT_KEY_ID and APP_STORE_CONNECT_PRIVATE_KEY, plus APP_STORE_CONNECT_ISSUER_ID for a team key.",
      },
      ...empty,
    };
  }

  const keyEnv = { issuerId: env.issuerId ?? "", keyId: env.keyId, privateKey: env.privateKey };
  let kind: KeyKind = keyKinds.get(env.keyId) ?? (env.issuerId ? "team" : "individual");
  let token: string;
  try {
    token = ascToken(keyEnv, kind);
  } catch {
    return { connection: { state: "error", detail: "APP_STORE_CONNECT_PRIVATE_KEY is not a usable .p8 key." }, ...empty };
  }

  const fetchAuthed = (path: string) =>
    requestJson(fetchImpl, `${API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });

  const get = async (path: string): Promise<JsonApi> => {
    let result = await fetchAuthed(path);
    if (result.status === 401 && !keyKinds.has(env.keyId!)) {
      // Try the other key shape once: the key may be an individual key, or a team key with no issuer set.
      const other: KeyKind = kind === "team" ? "individual" : "team";
      if (other === "individual" || env.issuerId) {
        const retryToken = ascToken(keyEnv, other);
        const retry = await requestJson(fetchImpl, `${API}${path}`, {
          headers: { Authorization: `Bearer ${retryToken}`, Accept: "application/json" },
        });
        if (retry.status !== 401) {
          kind = other;
          token = retryToken;
          result = retry;
        }
      }
    }
    if (result.status === 401) {
      throw new Error(
        `App Store Connect rejected key ${env.keyId} (401). Check the key is active under Users and Access > Integrations, ` +
          `that the issuer ID is from the same team, and that the .p8 belongs to this key.`,
      );
    }
    keyKinds.set(env.keyId!, kind);
    if (result.status === 403) throw new Error("The App Store Connect key lacks access (403). Use an App Manager or Developer key.");
    if (result.status >= 400) throw new Error(`App Store Connect returned ${result.status} for ${path.split("?")[0]}.`);
    const body = asRecord(result.body);
    return { data: body?.data, included: asArray(body?.included) };
  };

  try {
    const apps = await get(`/apps?filter[bundleId]=${encodeURIComponent(app.ios.bundleId)}&limit=1`);
    const ascApp = asRecord(asArray(apps.data)[0]);
    const appId = str(ascApp?.id);
    if (!appId) throw new Error(`No App Store Connect app with bundle id ${app.ios.bundleId}.`);

    const [builds, groups, versions, submissions, listings] = await Promise.all([
      get(
        `/builds?filter[app]=${appId}&sort=-uploadedDate&limit=15&include=preReleaseVersion,buildBetaDetail` +
          `&fields[builds]=version,uploadedDate,processingState,expired,minOsVersion,preReleaseVersion,buildBetaDetail` +
          `&fields[preReleaseVersions]=version&fields[buildBetaDetails]=internalBuildState,externalBuildState`,
      ),
      get(`/apps/${appId}/betaGroups?limit=50`),
      get(`/apps/${appId}/appStoreVersions?limit=5&include=build`),
      get(`/reviewSubmissions?filter[app]=${appId}&limit=5&include=appStoreVersionForReview`).catch(() => ({ data: [], included: [] })),
      readListings(appId, get).catch(() => [] as Listing[]),
    ]);

    return {
      connection: { state: "connected", detail: `${str(asRecord(ascApp?.attributes)?.name) ?? app.name} (${app.ios.bundleId}), Apple id ${appId}.` },
      builds: parseBuilds(builds),
      groups: asArray(groups.data).flatMap((entry) => {
        const g = asRecord(entry);
        const a = asRecord(g?.attributes);
        const id = str(g?.id);
        return id ? [{ id, name: str(a?.name) ?? "Group", internal: a?.isInternalGroup === true, publicLink: str(a?.publicLink) }] : [];
      }),
      reviews: [...parseVersions(versions), ...parseSubmissions(submissions)],
      listings,
    };
  } catch (error) {
    return { connection: { state: "error", detail: errorMessage(error) }, ...empty };
  }
}

function indexIncluded(included: unknown[]): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const entry of included) {
    const r = asRecord(entry);
    if (r && str(r.type) && str(r.id)) map.set(`${r.type}:${r.id}`, r);
  }
  return map;
}

function related(item: Record<string, unknown> | null, rel: string, inc: Map<string, Record<string, unknown>>) {
  const data = asRecord(asRecord(asRecord(item?.relationships)?.[rel])?.data);
  return data ? inc.get(`${data.type}:${data.id}`) ?? null : null;
}

export function parseBuilds(doc: JsonApi): TestFlightBuild[] {
  const inc = indexIncluded(doc.included);
  return asArray(doc.data).flatMap((entry) => {
    const b = asRecord(entry);
    const a = asRecord(b?.attributes);
    const id = str(b?.id);
    if (!b || !a || !id) return [];
    const pre = asRecord(related(b, "preReleaseVersion", inc)?.attributes);
    const beta = asRecord(related(b, "buildBetaDetail", inc)?.attributes);
    return [
      {
        id,
        version: str(pre?.version),
        buildNumber: str(a.version) ?? "?",
        uploadedAt: str(a.uploadedDate),
        processingState: str(a.processingState) ?? "UNKNOWN",
        expired: a.expired === true,
        internalState: str(beta?.internalBuildState),
        externalState: str(beta?.externalBuildState),
        minOsVersion: str(a.minOsVersion),
      },
    ];
  });
}

export function parseVersions(doc: JsonApi): ReviewItem[] {
  const inc = indexIncluded(doc.included);
  return asArray(doc.data).flatMap((entry) => {
    const v = asRecord(entry);
    const a = asRecord(v?.attributes);
    if (!v || !a) return [];
    const raw = str(a.appVersionState) ?? str(a.appStoreState) ?? "UNKNOWN";
    const build = asRecord(related(v, "build", inc)?.attributes);
    return [
      {
        store: "app_store" as const,
        version: str(a.versionString),
        build: str(build?.version),
        phase: appStorePhase(raw),
        rawStatus: raw,
        track: str(a.platform),
        updatedAt: str(a.createdDate),
        detail: `App Store version ${str(a.versionString) ?? "?"}${str(a.releaseType) ? `, release ${str(a.releaseType)?.toLowerCase()}` : ""}.`,
      },
    ];
  });
}

export function parseSubmissions(doc: JsonApi): ReviewItem[] {
  const inc = indexIncluded(doc.included);
  return asArray(doc.data).flatMap((entry) => {
    const s = asRecord(entry);
    const a = asRecord(s?.attributes);
    if (!s || !a) return [];
    const raw = str(a.state) ?? "UNKNOWN";
    const version = asRecord(related(s, "appStoreVersionForReview", inc)?.attributes);
    return [
      {
        store: "app_store" as const,
        version: str(version?.versionString),
        build: null,
        phase: submissionPhase(raw),
        rawStatus: raw,
        track: "review submission",
        updatedAt: str(a.submittedDate),
        detail: `Review submission${str(a.submittedDate) ? " sent" : " not sent yet"}.`,
      },
    ];
  });
}

async function readListings(appId: string, get: (path: string) => Promise<JsonApi>): Promise<Listing[]> {
  const [infos, versions] = await Promise.all([
    get(`/apps/${appId}/appInfos?limit=5`),
    get(`/apps/${appId}/appStoreVersions?limit=1`),
  ]);
  const infoList = asArray(infos.data).map(asRecord);
  // Prefer the editable app info (the one not yet live), else the first.
  const info =
    infoList.find((i) => {
      const s = str(asRecord(i?.attributes)?.appStoreState) ?? str(asRecord(i?.attributes)?.state);
      return s !== null && s !== "READY_FOR_SALE" && s !== "READY_FOR_DISTRIBUTION";
    }) ?? infoList[0];
  const versionId = str(asRecord(asArray(versions.data)[0])?.id);
  const [infoLocs, versionLocs] = await Promise.all([
    info?.id ? get(`/appInfos/${info.id}/appInfoLocalizations?limit=50`) : Promise.resolve({ data: [], included: [] }),
    versionId ? get(`/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=50`) : Promise.resolve({ data: [], included: [] }),
  ]);
  const byLocale = new Map<string, Listing>();
  const blank = (locale: string): Listing => ({
    store: "app_store",
    locale,
    title: null,
    subtitle: null,
    shortDescription: null,
    description: null,
    keywords: null,
    promotionalText: null,
    whatsNew: null,
    supportUrl: null,
    marketingUrl: null,
    privacyPolicyUrl: null,
    video: null,
  });
  for (const entry of asArray(infoLocs.data)) {
    const a = asRecord(asRecord(entry)?.attributes);
    const locale = str(a?.locale);
    if (!a || !locale) continue;
    const l = byLocale.get(locale) ?? blank(locale);
    l.title = str(a.name);
    l.subtitle = str(a.subtitle);
    l.privacyPolicyUrl = str(a.privacyPolicyUrl);
    byLocale.set(locale, l);
  }
  for (const entry of asArray(versionLocs.data)) {
    const a = asRecord(asRecord(entry)?.attributes);
    const locale = str(a?.locale);
    if (!a || !locale) continue;
    const l = byLocale.get(locale) ?? blank(locale);
    l.description = str(a.description);
    l.keywords = str(a.keywords);
    l.promotionalText = str(a.promotionalText);
    l.whatsNew = str(a.whatsNew);
    l.supportUrl = str(a.supportUrl);
    l.marketingUrl = str(a.marketingUrl);
    byLocale.set(locale, l);
  }
  return [...byLocale.values()];
}
