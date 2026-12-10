const view = document.getElementById("view");
const fetchedEl = document.getElementById("fetched");
const snapshots = new Map();
let apps = [];

const PHASE_LABEL = {
  preparing: "Preparing",
  waiting_for_review: "Waiting for review",
  in_review: "In review",
  pending_release: "Pending release",
  released: "Released",
  rejected: "Rejected",
  rolling_out: "Rolling out",
  halted: "Halted",
  draft: "Draft",
  unknown: "Unknown",
};
const PHASE_TONE = {
  preparing: "neutral", waiting_for_review: "warn", in_review: "info", pending_release: "info",
  released: "good", rejected: "bad", rolling_out: "info", halted: "bad", draft: "neutral", unknown: "neutral",
};
const CI_TONE = { success: "good", failure: "bad", in_progress: "info", queued: "warn", cancelled: "neutral", skipped: "neutral", unknown: "neutral" };
const CONN_LABEL = { connected: "Connected", not_connected: "Not connected", not_configured: "Not configured", error: "Error" };
const CONN_TONE = { connected: "good", not_connected: "warn", not_configured: "neutral", error: "bad" };

/** Tiny DOM helper. Text is always set with textContent. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const pill = (text, tone = "neutral") => h("span", { class: `pill ${tone}` }, text);
const link = (href, text) => (href ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text) : text);

function ago(iso) {
  if (!iso) return "";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const hr = Math.round(m / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}
const when = (iso) => (iso ? h("time", { datetime: iso, title: new Date(iso).toLocaleString() }, ago(iso)) : "");
const humanize = (raw) => (raw ? raw.toLowerCase().replace(/_/g, " ") : "");

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

async function loadSnapshot(id, fresh = false) {
  const snap = await getJson(`/api/apps/${id}${fresh ? "?refresh=1" : ""}`);
  snapshots.set(id, snap);
  fetchedEl.textContent = `Updated ${ago(snap.fetchedAt)}`;
  return snap;
}

/* ---------- summaries ---------- */

function latestRun(snap) { return snap.workflowRuns[0] ?? null; }
function latestTestFlight(snap) { return snap.testflight.find((b) => !b.expired) ?? snap.testflight[0] ?? null; }
function playTrack(snap, name) { return snap.playTracks.find((t) => t.track === name) ?? null; }
function iosReview(snap) { return snap.reviews.find((r) => r.store === "app_store" && r.track !== "review submission") ?? null; }

function sourceDots(snap) {
  const s = snap.sources;
  return h("div", { class: "dots" },
    [["GitHub", s.github], ["App Store", s.appStore], ["Play", s.play]].map(([name, c]) =>
      h("span", { class: `dot ${CONN_TONE[c.state]}`, title: `${name}: ${CONN_LABEL[c.state]}. ${c.detail}` }, name)));
}

function appCard(app) {
  const snap = snapshots.get(app.id);
  const body = h("div", { class: "card-body" });
  if (!snap) body.append(h("p", { class: "muted" }, "Loading…"));
  else {
    const run = latestRun(snap);
    const tf = latestTestFlight(snap);
    const prod = playTrack(snap, "production") ?? snap.playTracks[0] ?? null;
    const rel = prod?.releases[0];
    const review = iosReview(snap);
    body.append(
      h("dl", { class: "facts" },
        h("dt", {}, "Last build"),
        h("dd", {}, run ? [pill(run.status.replace("_", " "), CI_TONE[run.status]), " ", run.workflowName, " · ", when(run.startedAt)] : h("span", { class: "muted" }, "None")),
        h("dt", {}, "TestFlight"),
        h("dd", {}, tf ? [`${tf.version ?? "?"} (${tf.buildNumber}) `, pill(humanize(tf.externalState ?? tf.internalState ?? tf.processingState)), " ", when(tf.uploadedAt)] : h("span", { class: "muted" }, "None")),
        h("dt", {}, "App Store"),
        h("dd", {}, review ? [`${review.version ?? "?"} `, pill(PHASE_LABEL[review.phase], PHASE_TONE[review.phase])] : h("span", { class: "muted" }, "None")),
        h("dt", {}, "Play"),
        h("dd", {}, rel ? [`${prod.track}: ${rel.name ?? rel.versionCodes.join(", ")} `, pill(playLabel(rel), playTone(rel))] : h("span", { class: "muted" }, "None")),
      ),
      sourceDots(snap),
    );
  }
  return h("a", { class: "card app-card", href: `#/app/${app.id}` },
    h("div", { class: "card-head" }, h("h2", {}, app.name), h("span", { class: "muted" }, app.stack)),
    body);
}

function playLabel(r) {
  if (r.status === "in_progress") return r.userFraction != null ? `rolling out ${Math.round(r.userFraction * 100)}%` : "rolling out";
  return humanize(r.rawStatus);
}
function rolloutBar(fraction) {
  const fill = h("span");
  fill.style.width = `${Math.round(fraction * 100)}%`;
  return h("div", { class: "bar", title: `${Math.round(fraction * 100)}% of users` }, fill);
}
function playTone(r) { return { completed: "good", in_progress: "info", halted: "bad", draft: "neutral" }[r.status] ?? "neutral"; }

/* ---------- views ---------- */

function renderOverview() {
  document.title = "Releases";
  view.replaceChildren(
    h("section", { class: "intro" }, h("h1", {}, "Apps"), h("p", { class: "muted" }, `${apps.length} app${apps.length === 1 ? "" : "s"} from config. Builds, TestFlight, Play tracks, review and listings.`)),
    h("div", { class: "grid" }, apps.map(appCard)),
  );
}

function section(title, ...content) {
  return h("section", { class: "panel" }, h("h2", {}, title), ...content);
}
function empty(text) { return h("p", { class: "muted empty" }, text); }
function connNote(conn) {
  return conn.state === "connected" ? null : h("p", { class: `note ${CONN_TONE[conn.state]}` }, `${CONN_LABEL[conn.state]}: ${conn.detail}`);
}
function table(headers, rows) {
  return h("div", { class: "table-wrap" }, h("table", {},
    h("thead", {}, h("tr", {}, headers.map((x) => h("th", {}, x)))),
    h("tbody", {}, rows)));
}

function renderBuilds(snap) {
  const runs = snap.workflowRuns;
  return section("GitHub Actions builds", connNote(snap.sources.github),
    runs.length ? table(["Status", "Workflow", "Run", "Branch", "Jobs", "Started"], runs.map((r) => h("tr", {},
      h("td", {}, pill(r.status.replace("_", " "), CI_TONE[r.status])),
      h("td", {}, r.workflowName, h("div", { class: "muted small" }, r.path)),
      h("td", {}, link(r.url, `#${r.number}${r.attempt > 1 ? ` (try ${r.attempt})` : ""}`), h("div", { class: "muted small" }, `${r.event} · ${r.sha}${r.actor ? ` · ${r.actor}` : ""}`)),
      h("td", {}, r.branch),
      h("td", {}, r.jobs.length ? h("div", { class: "jobs" }, r.jobs.map((j) => h("span", { class: `job ${CI_TONE[j.status]}`, title: j.status }, link(j.url, j.name)))) : h("span", { class: "muted" }, "…")),
      h("td", {}, when(r.startedAt)),
    ))) : empty("No runs for the configured workflow files yet."));
}

function renderTestFlight(snap) {
  const groups = snap.testflightGroups;
  return section("TestFlight", connNote(snap.sources.appStore),
    snap.testflight.length ? table(["Version", "Build", "Processing", "Internal", "External", "Uploaded"], snap.testflight.map((b) => h("tr", { class: b.expired ? "dim" : "" },
      h("td", {}, b.version ?? "?"),
      h("td", {}, b.buildNumber, b.expired ? h("span", { class: "muted small" }, " expired") : ""),
      h("td", {}, pill(humanize(b.processingState), b.processingState === "VALID" ? "good" : b.processingState === "FAILED" || b.processingState === "INVALID" ? "bad" : "info")),
      h("td", {}, humanize(b.internalState)),
      h("td", {}, humanize(b.externalState)),
      h("td", {}, when(b.uploadedAt)),
    ))) : empty("No TestFlight builds."),
    groups.length ? h("div", { class: "groups" }, h("h3", {}, "Beta groups"),
      h("ul", {}, groups.map((g) => h("li", {}, g.name, " ", pill(g.internal ? "internal" : "external"), g.publicLink ? [" ", link(g.publicLink, "public link")] : "")))) : null);
}

function renderPlay(snap) {
  return section("Google Play tracks", connNote(snap.sources.play),
    snap.playTracks.length ? h("div", { class: "tracks" }, snap.playTracks.map((t) => h("div", { class: "track" },
      h("h3", {}, t.track),
      t.releases.length ? t.releases.map((r) => h("div", { class: "release" },
        h("div", {}, h("strong", {}, r.name ?? "Unnamed"), " ", pill(playLabel(r), playTone(r))),
        h("div", { class: "muted small" }, `Version codes ${r.versionCodes.join(", ") || "none"}`),
        r.userFraction != null ? rolloutBar(r.userFraction) : null,
        r.notes.length ? h("details", {}, h("summary", {}, "Release notes"), r.notes.map((n) => h("p", { class: "notes" }, h("span", { class: "muted small" }, n.locale), " ", n.text))) : null,
      )) : empty("No releases on this track."),
    ))) : empty("No Play tracks."));
}

function renderReview(snap) {
  return section("Store review", 
    snap.reviews.length ? table(["Store", "Version", "Build", "Phase", "Where", "Detail"], snap.reviews.map((r) => h("tr", {},
      h("td", {}, r.store === "app_store" ? "App Store" : "Google Play"),
      h("td", {}, r.version ?? ""),
      h("td", {}, r.build ?? ""),
      h("td", {}, pill(PHASE_LABEL[r.phase], PHASE_TONE[r.phase]), h("div", { class: "muted small" }, r.rawStatus)),
      h("td", {}, r.track ?? ""),
      h("td", {}, r.detail, r.updatedAt ? [" ", when(r.updatedAt)] : ""),
    ))) : empty("No review activity. Connect App Store Connect or Google Play."));
}

function renderListings(snap) {
  const field = (label, value, long = false) => value ? h("div", { class: `field${long ? " long" : ""}` }, h("div", { class: "label" }, label), h("div", { class: "value" }, /^https?:\/\//.test(value) ? link(value, value) : value)) : null;
  return section("Store listings",
    snap.listings.length ? h("div", { class: "listings" }, snap.listings.map((l) => h("details", { class: "listing" },
      h("summary", {}, h("strong", {}, l.title ?? "(no title)"), " ", pill(l.store === "app_store" ? "App Store" : "Play"), " ", h("span", { class: "muted" }, l.locale)),
      field("Subtitle", l.subtitle), field("Short description", l.shortDescription), field("Promotional text", l.promotionalText),
      field("Keywords", l.keywords), field("What's new", l.whatsNew, true), field("Description", l.description, true),
      field("Support URL", l.supportUrl), field("Marketing URL", l.marketingUrl), field("Privacy policy", l.privacyPolicyUrl), field("Video", l.video),
    ))) : empty("No listings loaded."));
}

function renderApp(id) {
  const app = apps.find((a) => a.id === id);
  if (!app) { view.replaceChildren(empty("Unknown app."), h("a", { href: "#/" }, "Back")); return; }
  document.title = `${app.name} · Releases`;
  const snap = snapshots.get(id);
  const head = h("section", { class: "intro" },
    h("a", { href: "#/", class: "back" }, "← All apps"),
    h("h1", {}, app.name),
    h("p", { class: "muted" }, [link(`https://github.com/${app.repository}`, app.repository),
      app.ios ? ` · iOS ${app.ios.bundleId}` : "", app.android ? ` · Android ${app.android.packageName}` : ""]),
    snap ? sourceDots(snap) : null);
  if (!snap) { view.replaceChildren(head, empty("Loading…")); return; }
  view.replaceChildren(head, renderReview(snap), renderBuilds(snap), renderTestFlight(snap), renderPlay(snap), renderListings(snap));
}

/* ---------- routing ---------- */

function route() {
  const m = /^#\/app\/([a-z0-9-]+)/.exec(location.hash);
  if (m) renderApp(m[1]); else renderOverview();
}

async function refreshAll(fresh) {
  await Promise.all(apps.map((a) => loadSnapshot(a.id, fresh).then(route).catch((e) => {
    console.error(e);
    fetchedEl.textContent = `Failed to load ${a.name}: ${e.message}`;
  })));
}

document.getElementById("refresh").addEventListener("click", () => refreshAll(true));
window.addEventListener("hashchange", route);

try {
  ({ apps } = await getJson("/api/apps"));
  route();
  await refreshAll(false);
  setInterval(() => refreshAll(false), 5 * 60 * 1000);
} catch (e) {
  view.replaceChildren(h("p", { class: "note bad" }, `Could not load apps: ${e.message}`));
}
