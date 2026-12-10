# Release auto-fix playbook

`release-autofix.yml` hands this file to the coding agent when an iOS or
Android release fails. Keep it short: one entry per failure we have actually
hit, with the symptom as it appears in the log, the root cause and the fix.
The agent suggests new entries in its PR description; copy the good ones in
here (the agent itself can't edit `.github/`).

## iOS (ios-release.yml, `fastlane ios beta`)

### Widget App ID not registered
- **Log:** sigh fails for `com.crowdpop.app.CrowdPopWidgets` ("Could not find
  App ID" / no matching profile), or gym reports no provisioning profile for
  the CrowdPopWidgets target.
- **Cause:** the Live Activities widget is its own App ID and was never
  registered on the developer portal.
- **Fix:** `lane :ensure_app_ids` in `fastlane/Fastfile` registers both
  `com.crowdpop.app` and the widget ID through the API key; `ios beta` runs it
  first. If a new extension target is added, add its bundle ID there and a
  matching profile name in `ios-release.yml` (the workflow change needs a
  person, so report needs_human with the exact env lines).

### Duplicate Firebase symbols at link time
- **Log:** `ld: duplicate symbol` / `duplicate symbols for architecture arm64`
  naming Firebase or GoogleUtilities classes while archiving Runner.
- **Cause:** static CocoaPods linkage (`use_frameworks! :linkage => :static`
  or removing `use_frameworks!`) links Firebase both from Pods and from
  Flutter's SwiftPM packages.
- **Fix:** keep `use_frameworks!` (dynamic) in `ios/Podfile` (PR #349). Do not
  switch to static to work around another error.

### Things that are never a code fix
- Certificate cap / "Choose a certificate to revoke", an expired or revoked
  Apple Distribution certificate, a wrong `.p12` password, or missing
  `APP_STORE_CONNECT_*` secrets: report needs_human. Never switch to match or
  cloud-managed signing (RELEASE.md §3).
- App Store Connect 5xx or "service unavailable" during upload: transient.

## Android (android-release.yml, `fastlane android beta`)

### Things that are never a code fix
- Missing keystore secrets, or Play rejecting the service account
  (403 / "The caller does not have permission"): needs_human.
- "Only releases with status draft may be created on draft app": set the repo
  variable `PLAY_RELEASE_STATUS=draft` (needs_human).
