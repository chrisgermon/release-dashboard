import type { FetchLike } from "../http.ts";
import { asArray, asRecord, errorMessage, normalizeSecret, num, requestJson, str } from "../http.ts";
import { signJwt } from "../jwt.ts";
import { playPhase, playReleaseStatus } from "../status.ts";
import type { AppConfig, Connection, Listing, PlayRelease, PlayTrack, ReviewItem } from "../types.ts";

const PUBLISHER = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const TRACK_ORDER = ["production", "beta", "alpha", "internal"];

export type PlayResult = { connection: Connection; tracks: PlayTrack[]; reviews: ReviewItem[]; listings: Listing[] };

type ServiceAccount = { email: string; key: string };

let cachedAccess: { email: string; token: string; exp: number } | null = null;

export async function loadPlay(app: AppConfig, rawJson: string | undefined, fetchImpl: FetchLike = fetch): Promise<PlayResult> {
  const empty = { tracks: [], reviews: [], listings: [] };
  if (!app.android) {
    return { connection: { state: "not_configured", detail: "No android.packageName in the app config." }, ...empty };
  }
  if (!rawJson) {
    return {
      connection: { state: "not_connected", detail: "Set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON to a Play Console service account key." },
      ...empty,
    };
  }
  try {
    const account = parseServiceAccount(rawJson);
    const token = await accessToken(account, fetchImpl);
    const pkg = app.android.packageName;
    const call = async (method: string, suffix: string) => {
      const result = await requestJson(fetchImpl, `${PUBLISHER}/${encodeURIComponent(pkg)}${suffix}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      if (method !== "DELETE" && result.status >= 400) {
        if (result.status === 404) throw new Error(`No Google Play app found for ${pkg}. The app must exist in Play Console with at least one upload.`);
        if (result.status === 401 || result.status === 403)
          throw new Error(`Google Play refused ${account.email} (${result.status}). Invite it in Play Console > Users and permissions.`);
        throw new Error(`Google Play returned ${result.status}.`);
      }
      return result.body;
    };

    // Reading tracks needs an edit. It is always deleted, never committed.
    const editId = str(asRecord(await call("POST", "/edits"))?.id);
    if (!editId) throw new Error("Google Play did not open a read edit.");
    try {
      const [tracksBody, listingsBody] = await Promise.all([
        call("GET", `/edits/${editId}/tracks`),
        call("GET", `/edits/${editId}/listings`),
      ]);
      const tracks = parseTracks(tracksBody);
      return {
        connection: { state: "connected", detail: `${pkg} via ${account.email}.` },
        tracks,
        reviews: tracksToReviews(tracks),
        listings: parseListings(listingsBody),
      };
    } finally {
      await call("DELETE", `/edits/${editId}`).catch(() => undefined);
    }
  } catch (error) {
    return { connection: { state: "error", detail: errorMessage(error) }, ...empty };
  }
}

function parseServiceAccount(raw: string): ServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(normalizeSecret(raw));
  } catch {
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not valid JSON.");
  }
  const r = asRecord(parsed);
  const email = str(r?.client_email);
  const key = str(r?.private_key);
  if (!email || !key) throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON needs client_email and private_key.");
  return { email, key: key.replace(/\\n/g, "\n") };
}

async function accessToken(account: ServiceAccount, fetchImpl: FetchLike): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccess && cachedAccess.email === account.email && cachedAccess.exp - 120 > now) return cachedAccess.token;
  let assertion: string;
  try {
    assertion = signJwt({ iss: account.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }, account.key, "RS256");
  } catch {
    throw new Error("The Play service account private key could not be used.");
  }
  const result = await requestJson(fetchImpl, TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  });
  const body = asRecord(result.body);
  const token = str(body?.access_token);
  if (result.status !== 200 || !token) throw new Error("Google rejected the Play service account sign-in.");
  cachedAccess = { email: account.email, token, exp: now + (num(body?.expires_in) ?? 3600) };
  return token;
}

export function parseTracks(body: unknown): PlayTrack[] {
  const tracks = asArray(asRecord(body)?.tracks).flatMap((entry) => {
    const t = asRecord(entry);
    const name = str(t?.track);
    if (!t || !name) return [];
    const releases = asArray(t.releases).flatMap((re): PlayRelease[] => {
      const r = asRecord(re);
      if (!r) return [];
      const rawStatus = str(r.status) ?? "unknown";
      return [
        {
          name: str(r.name),
          versionCodes: asArray(r.versionCodes).map(String),
          status: playReleaseStatus(rawStatus),
          rawStatus,
          userFraction: num(r.userFraction),
          notes: asArray(r.releaseNotes).flatMap((n) => {
            const note = asRecord(n);
            const text = str(note?.text);
            return text ? [{ locale: str(note?.language) ?? "und", text }] : [];
          }),
        },
      ];
    });
    return [{ track: name, releases }];
  });
  const rank = (t: string) => (TRACK_ORDER.includes(t) ? TRACK_ORDER.indexOf(t) : TRACK_ORDER.length);
  return tracks.sort((a, b) => rank(a.track) - rank(b.track));
}

function tracksToReviews(tracks: PlayTrack[]): ReviewItem[] {
  return tracks.flatMap((t) =>
    t.releases
      .filter((r) => r.status !== "completed" || t.releases.length === 1 || r === t.releases[0])
      .map((r) => ({
        store: "play" as const,
        version: r.name,
        build: r.versionCodes.join(", ") || null,
        phase: playPhase(r.status),
        rawStatus: r.rawStatus,
        track: t.track,
        updatedAt: null,
        detail:
          r.status === "in_progress" && r.userFraction !== null
            ? `Rolling out to ${Math.round(r.userFraction * 100)}% on ${t.track}.`
            : `${t.track} release is ${r.rawStatus}.`,
      })),
  );
}

export function parseListings(body: unknown): Listing[] {
  return asArray(asRecord(body)?.listings).flatMap((entry) => {
    const l = asRecord(entry);
    const locale = str(l?.language);
    if (!l || !locale) return [];
    return [
      {
        store: "play" as const,
        locale,
        title: str(l.title),
        subtitle: null,
        shortDescription: str(l.shortDescription),
        description: str(l.fullDescription),
        keywords: null,
        promotionalText: null,
        whatsNew: null,
        supportUrl: null,
        marketingUrl: null,
        privacyPolicyUrl: null,
        video: str(l.video),
      },
    ];
  });
}
