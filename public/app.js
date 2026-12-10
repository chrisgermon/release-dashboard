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
const AUTOFIX_LABEL = { fixed: "Fix PR", needs_human: "Needs a person", gave_up: "Gave up", transient: "Re-ran", unknown: "Auto-fix" };
const AUTOFIX_STATE_TONE = { open: "warn", merged: "good", closed: "neutral" };
const AUTOFIX_TEMPLATE = "https://github.com/chrisgermon/release-dashboard/blob/HEAD/templates/release-autofix.yml";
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
        snap.autofix?.installed ? [h("dt", {}, "Auto-fix"), h("dd", {}, autofixSummary(snap.autofix))] : null,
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

function autofixSummary(af) {
  const open = af.items.filter((i) => i.state === "open");
  if (open.length) return [pill(`${open.length} open`, "warn"), " ", open[0].title];
  const last = af.items[0];
  return last ? [pill(last.state, AUTOFIX_STATE_TONE[last.state]), " ", AUTOFIX_LABEL[last.outcome], " · ", when(last.createdAt)] : h("span", { class: "muted" }, "No attempts yet");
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

function autofixFor(snap, run) {
  return (snap.autofix?.items ?? []).filter((i) => i.failedRunId === run.id);
}

function renderBuilds(snap) {
  const runs = snap.workflowRuns;
  return section("GitHub Actions builds", connNote(snap.sources.github),
    runs.length ? table(["Status", "Workflow", "Run", "Branch", "Jobs", "Started"], runs.map((r) => h("tr", {},
      h("td", {}, pill(r.status.replace("_", " "), CI_TONE[r.status]),
        autofixFor(snap, r).map((i) => h("div", { class: "small" }, link(i.url, `${AUTOFIX_LABEL[i.outcome]} #${i.number}`)))),
      h("td", {}, r.workflowName, h("div", { class: "muted small" }, r.path)),
      h("td", {}, link(r.url, `#${r.number}${r.attempt > 1 ? ` (try ${r.attempt})` : ""}`), h("div", { class: "muted small" }, `${r.event} · ${r.sha}${r.actor ? ` · ${r.actor}` : ""}`)),
      h("td", {}, r.branch),
      h("td", {}, r.jobs.length ? h("div", { class: "jobs" }, r.jobs.map((j) => h("span", { class: `job ${CI_TONE[j.status]}`, title: j.status }, link(j.url, j.name)))) : h("span", { class: "muted" }, "…")),
      h("td", {}, when(r.startedAt)),
    ))) : empty("No runs for the configured workflow files yet."));
}

function renderAutofix(snap) {
  const af = snap.autofix;
  if (!af) return null;
  if (!af.installed) {
    return section("Auto-fix", h("p", { class: "muted" }, `${af.detail} When a release fails, the auto-fix workflow hands the logs to a coding agent that opens a fix PR. `,
      link(AUTOFIX_TEMPLATE, "Install it from the template.")));
  }
  const byRun = new Map(snap.workflowRuns.map((r) => [r.id, r]));
  return section("Auto-fix",
    h("p", { class: "muted small" }, af.detail),
    af.items.length ? table(["State", "Attempt", "Failed release", "Opened"], af.items.map((i) => {
      const failed = i.failedRunId ? byRun.get(i.failedRunId) : null;
      return h("tr", {},
        h("td", {}, pill(i.state, AUTOFIX_STATE_TONE[i.state]), " ", pill(AUTOFIX_LABEL[i.outcome], i.outcome === "fixed" ? "info" : i.outcome === "transient" ? "neutral" : "bad")),
        h("td", {}, link(i.url, `${i.kind === "pr" ? "PR" : "Issue"} #${i.number}`), " ", i.title, i.attempt ? h("div", { class: "muted small" }, `attempt ${i.attempt}`) : null),
        h("td", {}, failed ? [link(failed.url, `${failed.workflowName} #${failed.number}`)] : i.failedRunId ? link(`https://github.com/${snap.app.repository}/actions/runs/${i.failedRunId}`, `run ${i.failedRunId}`) : "", i.workflowPath ? h("div", { class: "muted small" }, i.workflowPath.replace(".github/workflows/", "")) : null),
        h("td", {}, when(i.createdAt)),
      );
    })) : empty("No auto-fix attempts yet. They appear here when a release fails."),
    af.runs.length ? h("details", {}, h("summary", { class: "muted small" }, `Agent runs (${af.runs.length})`),
      table(["Status", "Run", "Trigger", "Started"], af.runs.map((r) => h("tr", {},
        h("td", {}, pill(r.status.replace("_", " "), CI_TONE[r.status])),
        h("td", {}, link(r.url, `#${r.number}`), h("div", { class: "muted small" }, r.title)),
        h("td", {}, r.event),
        h("td", {}, when(r.startedAt)),
      )))) : null,
  );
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
  view.replaceChildren(head, renderReview(snap), renderBuilds(snap), renderAutofix(snap), renderTestFlight(snap), renderPlay(snap), renderListings(snap));
}

/* ---------- settings ---------- */

const SECRET_INFO = {
  GITHUB_TOKEN: { label: "GitHub token", help: "Fine-grained PAT with Actions: Read on each app repo (plus Issues: Read and Pull requests: Read to list auto-fix attempts, and Secrets: Read and write to push the auto-fix key).", multiline: false },
  APP_STORE_CONNECT_ISSUER_ID: { label: "Default App Store Connect issuer ID", help: "Users and Access > Integrations > App Store Connect API.", multiline: false },
  APP_STORE_CONNECT_KEY_ID: { label: "Default App Store Connect key ID", help: "The 10 character key id.", multiline: false },
  APP_STORE_CONNECT_PRIVATE_KEY: { label: "Default App Store Connect .p8 key", help: "Paste the whole AuthKey_XXXX.p8 file.", multiline: true },
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: { label: "Google Play service account JSON", help: "Paste the whole JSON key. Invite its email in Play Console > Users and permissions.", multiline: true },
};
const SOURCE_LABEL = { settings: "saved here", env: "from Coolify env" };

async function sendJson(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", "X-Requested-With": "release-dashboard" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`);
  return data;
}

let settingsState = null;
let editing = null; // app id being edited, "__new__" for a new app, or null

async function afterSettingsChange(data) {
  settingsState = data;
  apps = data.apps;
  snapshots.clear();
  renderSettings();
  refreshAll(false);
}

function flash(container, text, tone = "good") {
  const el = h("p", { class: `note ${tone}` }, text);
  container.prepend(el);
  setTimeout(() => el.remove(), tone === "bad" ? 8000 : 3000);
}

function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function appForm(existing) {
  const v = existing ?? { id: "", name: "", stack: "flutter", repository: "", workflowPaths: [], ios: null, android: null };
  const input = (name, value, attrs = {}) => h("input", { name, value: value ?? "", ...attrs });
  const row = (label, control, help) => h("label", { class: "form-row" }, h("span", { class: "label" }, label), control, help ? h("span", { class: "muted small" }, help) : null);
  const form = h("form", { class: "app-form" },
    h("div", { class: "form-grid" },
      row("Name", input("name", v.name, { required: true, placeholder: "CrowdPop" })),
      row("ID", input("id", v.id, { required: true, pattern: "[a-z0-9]+(-[a-z0-9]+)*", placeholder: "crowdpop", readonly: existing ? true : null }), existing ? "Fixed once created." : "Lowercase, used in the URL."),
      row("Stack", input("stack", v.stack, { placeholder: "flutter, react-native, native" })),
      row("GitHub repository", input("repository", v.repository, { required: true, pattern: "[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+", placeholder: "chrisgermon/CrowdPop" })),
      row("iOS bundle ID", input("bundleId", v.ios?.bundleId, { placeholder: "com.crowdpop.app" }), "Leave empty if not on the App Store."),
      row("Apple team ID", input("teamId", v.ios?.teamId ?? "BZ32Y7SLXF", { pattern: "[A-Z0-9]{10}" })),
      row("Android package name", input("packageName", v.android?.packageName, { placeholder: "com.crowdpop.app" }), "Leave empty if not on Google Play."),
    ),
    row("Release workflow files", h("textarea", { name: "workflowPaths", rows: 3, placeholder: ".github/workflows/ios-release.yml" }, v.workflowPaths.join("\n")), "One per line. Leave empty to show every workflow in the repo."),
    h("div", { class: "form-actions" },
      h("button", { type: "submit", class: "primary" }, existing ? "Save app" : "Add app"),
      h("button", { type: "button", onclick: () => { editing = null; renderSettings(); } }, "Cancel")),
  );
  const nameEl = form.elements.namedItem("name");
  const idEl = form.elements.namedItem("id");
  if (!existing) nameEl.addEventListener("input", () => { if (!idEl.dataset.touched) idEl.value = slugify(nameEl.value); });
  idEl.addEventListener("input", () => { idEl.dataset.touched = "1"; });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const f = new FormData(form);
    const get = (k) => String(f.get(k) ?? "").trim();
    const app = {
      id: get("id"), name: get("name"), stack: get("stack") || "native", repository: get("repository"),
      workflowPaths: get("workflowPaths").split(/\n+/).map((x) => x.trim()).filter(Boolean),
      ios: get("bundleId") ? { bundleId: get("bundleId"), teamId: get("teamId") } : null,
      android: get("packageName") ? { packageName: get("packageName") } : null,
    };
    const list = settingsState.apps.filter((a) => a.id !== (existing?.id ?? app.id));
    const next = existing ? settingsState.apps.map((a) => (a.id === existing.id ? app : a)) : [...list, app];
    try {
      const data = await sendJson("PUT", "/api/settings/apps", { apps: next });
      editing = null;
      await afterSettingsChange(data);
      flash(view.querySelector(".panel"), existing ? `Saved ${app.name}.` : `Added ${app.name}.`);
    } catch (e) {
      flash(form, e.message, "bad");
    }
  });
  return form;
}

function renderAppsPanel() {
  const st = settingsState;
  const remove = async (app) => {
    if (st.apps.length === 1) return flash(view.querySelector(".panel"), "Keep at least one app.", "bad");
    const btn = document.getElementById(`rm-${app.id}`);
    if (btn.dataset.armed !== "1") { btn.dataset.armed = "1"; btn.textContent = "Click again to remove"; return; }
    try {
      await afterSettingsChange(await sendJson("PUT", "/api/settings/apps", { apps: st.apps.filter((a) => a.id !== app.id) }));
    } catch (e) { flash(view.querySelector(".panel"), e.message, "bad"); }
  };
  return section("Apps",
    h("p", { class: "muted" }, st.appsSource === "settings" ? "Saved on the dashboard's data volume." : "Coming from config/apps.json in the repo. Saving here keeps your own copy on the data volume."),
    table(["App", "Repository", "iOS", "Android", "Workflows", ""], st.apps.map((a) => editing === a.id
      ? h("tr", {}, h("td", { colspan: 6 }, appForm(a)))
      : h("tr", {},
        h("td", {}, h("strong", {}, a.name), h("div", { class: "muted small" }, `${a.id} · ${a.stack}`)),
        h("td", {}, link(`https://github.com/${a.repository}`, a.repository)),
        h("td", {}, a.ios ? a.ios.bundleId : h("span", { class: "muted" }, "none")),
        h("td", {}, a.android ? a.android.packageName : h("span", { class: "muted" }, "none")),
        h("td", { class: "small" }, a.workflowPaths.length ? a.workflowPaths.map((w) => h("div", {}, w.replace(".github/workflows/", ""))) : h("span", { class: "muted" }, "all")),
        h("td", { class: "row-actions" },
          h("button", { type: "button", onclick: () => { editing = a.id; renderSettings(); } }, "Edit"),
          h("button", { type: "button", id: `rm-${a.id}`, class: "danger", onclick: () => remove(a) }, "Remove")),
      ))),
    editing === "__new__"
      ? h("div", { class: "new-app" }, h("h3", {}, "New app"), appForm(null))
      : h("div", { class: "form-actions" },
        h("button", { type: "button", class: "primary", onclick: () => { editing = "__new__"; renderSettings(); } }, "Add app"),
        st.appsSource === "settings" ? h("button", { type: "button", onclick: async () => {
          try { await afterSettingsChange(await sendJson("DELETE", "/api/settings/apps")); } catch (e) { flash(view.querySelector(".panel"), e.message, "bad"); }
        } }, "Reset to repo config") : null),
  );
}

function renderSecretsPanel() {
  const panel = section("API keys",
    h("p", { class: "muted" }, "Keys are stored on the server only and never sent back to the browser. A key saved here overrides the same Coolify env var."),
    h("div", { class: "secrets" }, settingsState.secrets.map((s) => {
      const info = SECRET_INFO[s.key];
      const field = info.multiline
        ? h("textarea", { rows: 4, placeholder: s.set ? "Paste a new value to replace" : "Paste here", spellcheck: "false", autocomplete: "off" })
        : h("input", { type: s.key.endsWith("_ID") ? "text" : "password", placeholder: s.set ? "Enter a new value to replace" : "Not set", autocomplete: "off", spellcheck: "false" });
      const save = async () => {
        if (!field.value.trim()) return flash(panel, `Enter a value for ${info.label}.`, "bad");
        try { await afterSettingsChange(await sendJson("PUT", "/api/settings/secrets", { [s.key]: field.value })); flash(view.querySelectorAll(".panel")[2], `Saved ${info.label}.`); }
        catch (e) { flash(panel, e.message, "bad"); }
      };
      const clear = async () => {
        try { await afterSettingsChange(await sendJson("PUT", "/api/settings/secrets", { [s.key]: null })); }
        catch (e) { flash(panel, e.message, "bad"); }
      };
      return h("div", { class: "secret" },
        h("div", { class: "secret-head" },
          h("strong", {}, info.label), " ",
          s.set ? pill(`set · ${SOURCE_LABEL[s.source]}`, "good") : pill("not set", "warn"),
          s.hint ? h("span", { class: "muted small mono" }, ` ${s.hint}`) : null),
        h("div", { class: "muted small" }, info.help, " ", h("code", {}, s.key)),
        field,
        h("div", { class: "form-actions" },
          h("button", { type: "button", class: "primary", onclick: save }, "Save"),
          s.source === "settings" ? h("button", { type: "button", onclick: clear }, s.set ? "Remove saved value" : "Clear") : null),
      );
    })),
  );
  return panel;
}

function renderAscTeamsPanel() {
  const panel = section("App Store Connect key per Apple team",
    h("p", { class: "muted" }, "Each Apple team needs a key from its own App Store Connect account. A team without its own key uses the default key under API keys."),
    settingsState.ascKeys.length === 0 ? empty("No iOS apps yet.") : null,
    h("div", { class: "secrets" }, settingsState.ascKeys.map((t) => {
      const issuer = h("input", { type: "text", placeholder: t.source === "team" && t.issuerId ? t.issuerId : "Issuer ID (UUID)", autocomplete: "off", spellcheck: "false" });
      const keyId = h("input", { type: "text", placeholder: t.source === "team" ? t.keyId : "Key ID", autocomplete: "off", spellcheck: "false" });
      const p8 = h("textarea", { rows: 4, placeholder: t.source === "team" ? "Paste a new .p8 to replace" : "Paste the whole AuthKey_XXXX.p8", spellcheck: "false", autocomplete: "off" });
      const save = async () => {
        if (t.source !== "team" && (!keyId.value.trim() || !p8.value.trim())) return flash(panel, `Enter the key ID and .p8 for team ${t.teamId}.`, "bad");
        try {
          await afterSettingsChange(await sendJson("PUT", "/api/settings/asc-keys", { teamId: t.teamId, issuerId: issuer.value, keyId: keyId.value, privateKey: p8.value }));
          flash(view.querySelectorAll(".panel")[1], `Saved the key for team ${t.teamId}.`);
        } catch (e) { flash(panel, e.message, "bad"); }
      };
      const clear = async () => {
        try { await afterSettingsChange(await sendJson("PUT", "/api/settings/asc-keys", { teamId: t.teamId, clear: true })); }
        catch (e) { flash(panel, e.message, "bad"); }
      };
      return h("div", { class: "secret" },
        h("div", { class: "secret-head" },
          h("strong", {}, `Team ${t.teamId}`), " ",
          t.source === "team" ? pill(`own key · ${t.keyId}`, "good") : t.source === "default" ? pill(`using default key · ${t.keyId}`, "neutral") : pill("no key", "warn")),
        h("div", { class: "muted small" }, t.apps.length ? `Apps: ${t.apps.join(", ")}` : "No apps on this team"),
        h("div", { class: "form-grid" }, issuer, keyId),
        p8,
        h("div", { class: "form-actions" },
          h("button", { type: "button", class: "primary", onclick: save }, t.source === "team" ? "Update" : "Save team key"),
          t.source === "team" ? h("button", { type: "button", onclick: clear }, "Remove team key") : null),
      );
    })),
  );
  return panel;
}

// Last per-repo result for the auto-fix key: from a save/push, or the live check.
let autofixResults = null;
let autofixChecking = false;

function renderAutofixKeyPanel() {
  const st = settingsState.autofixKey;
  const field = h("input", { type: "password", placeholder: st.set ? "Paste a new key to replace" : "sk-or-v1-…", autocomplete: "off", spellcheck: "false" });
  const results = h("div", {});
  const showResults = () => {
    if (!autofixResults) { results.replaceChildren(autofixChecking ? h("p", { class: "muted" }, "Checking repos…") : null); return; }
    results.replaceChildren(table(["Repository", "Apps", st.secret, "Changed"], autofixResults.map((r) =>
      h("tr", {},
        h("td", { class: "mono" }, r.repository),
        h("td", {}, r.apps.join(", ")),
        h("td", {}, pill(r.ok ? r.detail : r.detail === "Not set" ? "not set" : "error", r.ok ? "good" : r.detail === "Not set" ? "warn" : "bad"),
          r.ok || r.detail === "Not set" ? null : h("div", { class: "muted small" }, r.detail)),
        h("td", { class: "muted small" }, r.updatedAt ? new Date(r.updatedAt).toLocaleString() : "")))));
  };
  const check = async () => {
    autofixChecking = true; autofixResults = null; showResults();
    try { autofixResults = (await getJson("/api/settings/autofix-key/repos")).results; }
    catch (e) { flash(panel, e.message, "bad"); }
    autofixChecking = false; showResults();
  };
  const summarize = (data) => {
    const bad = data.results.filter((r) => !r.ok);
    return bad.length ? `Saved, but ${bad.length} of ${data.results.length} repos failed. See the table.` : `Saved and pushed to ${data.results.length} repo${data.results.length === 1 ? "" : "s"}.`;
  };
  const save = async () => {
    if (!field.value.trim()) return flash(panel, "Paste the OpenRouter API key.", "bad");
    try {
      const data = await sendJson("PUT", "/api/settings/autofix-key", { value: field.value });
      autofixResults = data.results;
      await afterSettingsChange(data);
      flash(document.getElementById("autofix-key-panel"), summarize(data), data.results.every((r) => r.ok) ? "good" : "bad");
    } catch (e) { flash(panel, e.message, "bad"); }
  };
  const push = async () => {
    try {
      const data = await sendJson("POST", "/api/settings/autofix-key");
      autofixResults = data.results;
      await afterSettingsChange(data);
      flash(document.getElementById("autofix-key-panel"), summarize(data).replace("Saved and pushed", "Pushed").replace("Saved, but", "Push done, but"), data.results.every((r) => r.ok) ? "good" : "bad");
    } catch (e) { flash(panel, e.message, "bad"); }
  };
  const forget = async () => {
    try { await afterSettingsChange(await sendJson("DELETE", "/api/settings/autofix-key")); }
    catch (e) { flash(panel, e.message, "bad"); }
  };
  const panel = section("Auto-fix agent key (OpenRouter)",
    h("p", { class: "muted" }, "The coding agent that fixes failed releases signs in to OpenRouter with this key. Saving it here stores it on the server and writes it to every app's repository as the ",
      h("code", {}, st.secret), " Actions secret. The GitHub token under API keys needs the Secrets permission (Read and write) on those repos."),
    h("div", { class: "secret" },
      h("div", { class: "secret-head" },
        h("strong", {}, "OpenRouter API key"), " ",
        st.set ? pill("saved here", "good") : pill("not saved here", "warn"),
        st.hint ? h("span", { class: "muted small mono" }, ` ${st.hint}`) : null),
      h("div", { class: "muted small" }, "openrouter.ai > Keys. Repos: ", st.repositories.map((r) => r.repository).join(", ") || "none yet"),
      field,
      h("div", { class: "form-actions" },
        h("button", { type: "button", class: "primary", onclick: save }, st.set ? "Replace and push to repos" : "Save and push to repos"),
        st.set ? h("button", { type: "button", onclick: push }, "Push saved key again") : null,
        h("button", { type: "button", onclick: check }, "Check repos"),
        st.set ? h("button", { type: "button", onclick: forget, title: "Removes the dashboard's copy. The repo secrets stay." }, "Forget saved key") : null)),
    results);
  panel.id = "autofix-key-panel";
  showResults();
  if (!autofixResults && !autofixChecking && st.repositories.length) check();
  return panel;
}

function renderConnectionsPanel() {
  const out = h("div", {});
  const run = async () => {
    out.replaceChildren(h("p", { class: "muted" }, "Testing…"));
    const results = await Promise.all(apps.map((a) => loadSnapshot(a.id, true).catch((e) => ({ error: e.message, app: a }))));
    out.replaceChildren(table(["App", "GitHub", "App Store", "Google Play"], results.map((snap) => snap.error
      ? h("tr", {}, h("td", {}, snap.app.name), h("td", { colspan: 3 }, pill(snap.error, "bad")))
      : h("tr", {}, h("td", {}, snap.app.name), ...[snap.sources.github, snap.sources.appStore, snap.sources.play].map((c) =>
        h("td", {}, pill(CONN_LABEL[c.state], CONN_TONE[c.state]), h("div", { class: "muted small" }, c.detail)))))));
  };
  return section("Connection check", h("p", { class: "muted" }, "Calls each API for every app with the current keys."),
    h("div", { class: "form-actions" }, h("button", { type: "button", class: "primary", onclick: run }, "Test connections")), out);
}

async function renderSettings() {
  document.title = "Settings · Releases";
  if (!settingsState) {
    view.replaceChildren(empty("Loading settings…"));
    try { settingsState = await getJson("/api/settings"); } catch (e) { view.replaceChildren(h("p", { class: "note bad" }, `Could not load settings: ${e.message}`)); return; }
    if (!location.hash.startsWith("#/settings")) return;
  }
  view.replaceChildren(
    h("section", { class: "intro" }, h("a", { href: "#/", class: "back" }, "← All apps"), h("h1", {}, "Settings"),
      h("p", { class: "muted" }, "Apps on the dashboard and the API keys used to read GitHub, App Store Connect and Google Play.")),
    renderAppsPanel(), renderAscTeamsPanel(), renderSecretsPanel(), renderAutofixKeyPanel(), renderConnectionsPanel());
}

/* ---------- routing ---------- */

function route() {
  if (location.hash.startsWith("#/settings")) { if (!view.querySelector("form, textarea, input")) renderSettings(); return; }
  editing = null;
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
window.addEventListener("hashchange", () => { if (location.hash.startsWith("#/settings")) { settingsState = null; autofixResults = null; } editing = null; view.replaceChildren(); route(); });

try {
  ({ apps } = await getJson("/api/apps"));
  route();
  await refreshAll(false);
  setInterval(() => refreshAll(false), 5 * 60 * 1000);
} catch (e) {
  view.replaceChildren(h("p", { class: "note bad" }, `Could not load apps: ${e.message}`));
}
