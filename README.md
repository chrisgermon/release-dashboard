# Release dashboard

A read-only desk for mobile releases across every app. For each app in [`config/apps.json`](config/apps.json) it shows:

1. **Builds**: GitHub Actions runs of the release workflows (the fastlane lanes), with per-job status
2. **TestFlight**: recent builds with processing, internal and external beta state, plus beta groups
3. **Google Play tracks**: production, beta, alpha and internal releases with rollout percentage and release notes
4. **Store review**: App Store version state and review submissions, Play release state per track
5. **Store listings**: App Store and Play listing metadata per locale

The model follows [Tramline](https://github.com/tramlinehq/tramline): an app, the builds produced for it, the distribution tracks they land on, the store review state, and the listing metadata that ships beside the binary. No Tramline code is used.

## Run locally

Node 22.18 or newer runs the TypeScript directly. There are no runtime dependencies.

```bash
cp .env.example .env   # fill in what you have
npm start              # http://localhost:3000
npm install && npm test && npm run typecheck
```

Each source that has no credentials shows as "not connected" and the rest still work.

## Environment

| Variable | Used for |
| --- | --- |
| `DASHBOARD_USER`, `DASHBOARD_PASSWORD` | HTTP basic auth. The password is required when `NODE_ENV=production` (set in the Docker image). |
| `GITHUB_TOKEN` | Fine-grained PAT with **Actions: Read** (and Metadata) on each app repo. Add **Issues: Read** and **Pull requests: Read** to list auto-fix attempts, and **Secrets: Read and write** to push the auto-fix key from Settings. |
| `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_PRIVATE_KEY` | App Store Connect API key. App Manager or Developer role. The key can be the `.p8` text, with `\n` for newlines, or base64 of the file. |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Service account JSON (raw or base64). Invite the account in Play Console > Users and permissions with "View app information" and "View releases" (or release manager). |
| `APPS_CONFIG` | Optional path to an apps file, or the JSON itself. Lets you add apps from Coolify without a commit. |
| `DATA_DIR` | Where the Settings page saves `settings.json`. Default `data`, and `/app/data` in the Docker image. |
| `CACHE_TTL_SECONDS` | Snapshot cache per app. Default 120. The Refresh button bypasses it. |

The same App Store Connect key and Play service account used by fastlane (`app_store_connect_api_key`, `json_key_data`) work here.

## Auto-fix for failed releases

[`.github/workflows/release-autofix.yml`](.github/workflows/release-autofix.yml) is a shared, reusable GitHub Actions workflow for every app. When an app's release workflow fails on its default branch, the failed job logs go to a coding agent (Claude Code, `anthropics/claude-code-action`, directly or through OpenRouter), which either opens a fix PR, opens a "needs a person" issue with exact steps (portal, secrets, CI changes), or re-runs a transient failure once. Merging a fix PR dispatches the release again.

To add an app: copy [`templates/release-autofix.yml`](templates/release-autofix.yml) (a ~15 line caller) into the app repo as `.github/workflows/release-autofix.yml`, set its release workflow names and paths, and give that repo the `OPENROUTER_API_KEY` Actions secret: add the app on the Settings page and press **Push saved key again**, or add the secret by hand (or `ANTHROPIC_API_KEY` instead). Optionally add `.github/release-autofix.md` with failures the app has hit before ([example](templates/release-autofix.playbook.example.md)). Changes to the shared workflow reach every app on its next run.

Guardrails: the agent only edits files (the workflow commits and pushes to an `autofix/*` branch), changes under `.github/`, signing material and secrets are thrown away, nothing merges automatically, at most 3 attempts per release workflow per 24 hours, and none while an earlier fix PR or issue is open. The header of the shared workflow lists every setting.

The dashboard shows an **Auto-fix** panel per app: every PR and issue the workflow opened (found by the `release-autofix` label and a hidden marker naming the failed run), its state, and the agent runs. Failed builds in the Actions table link to their fix.

## Settings page

Open **Settings** in the top bar to:

- add, edit and remove apps
- paste in the GitHub token, App Store Connect key and Play service account JSON
- set an App Store Connect key per Apple team (apps pick the key by `ios.teamId`; teams without one use the default key)
- save the auto-fix agent's OpenRouter key and push it to every app repo as the `OPENROUTER_API_KEY` Actions secret (encrypted with each repo's public key, as GitHub requires), push it again after adding an app, and check which repos have it
- run a connection check against every API for every app

Settings are saved to `$DATA_DIR/settings.json` (mode 600, `/app/data` in Docker, so mount a persistent volume there). Keys saved there override the same env vars, and the API never returns their values, only whether they are set and a short hint. Until apps are saved from the page, the list comes from `config/apps.json` (or `APPS_CONFIG`). "Reset to repo config" goes back to that file.

Writes need the `X-Requested-With: release-dashboard` header, so a cross-site form can't use the browser's saved login.

## Adding an app in the repo

```json
{
  "id": "crowdpop",
  "name": "CrowdPop",
  "stack": "flutter",
  "repository": "chrisgermon/CrowdPop",
  "workflowPaths": [".github/workflows/ios-release.yml", ".github/workflows/android-release.yml"],
  "ios": { "bundleId": "com.crowdpop.app", "teamId": "BZ32Y7SLXF" },
  "android": { "packageName": "com.crowdpop.app" }
}
```

Leave out `ios` or `android` for single-store apps. Leave `workflowPaths` empty to show every workflow in the repo.

## Safety

- Read only towards the stores. The only writes are to the dashboard's own settings file.
- Play tracks are read through a temporary edit that is always deleted. The dashboard never calls `edits:commit`.
- Upstream tokens never reach the browser. All API calls happen server side.

## API

- `GET /api/health` (no login) returns `{ "ok": true }`
- `GET /api/apps` lists configured apps
- `GET /api/apps/:id[?refresh=1]` returns one snapshot
- `GET /api/settings`, `PUT /api/settings/apps`, `DELETE /api/settings/apps`, `PUT /api/settings/secrets`, `PUT|POST|DELETE /api/settings/autofix-key` and `GET /api/settings/autofix-key/repos` back the Settings page

## Deploy

The `Dockerfile` builds a small `node:22-alpine` image on port 3000. On Coolify use the Dockerfile build pack and set the variables above.
