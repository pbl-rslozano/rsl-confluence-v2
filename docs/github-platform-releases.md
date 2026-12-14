# Separate GitHub platform releases

The release workflow has four independent native build jobs and four
publication jobs. A failed Apple signing job does not block the Windows
or Android release. Each build runs after the shared test and acceptance
gate. Manual workflow dispatch enables all four platforms. Tag-triggered
runs use the release version from package.json. Pushes to main whose commit
message contains [release] also build all platforms.

The separate release tags are v2.4.0-windows, v2.4.0-macos,
v2.4.0-android and v2.4.0-iphone. Platform tags are excluded from the
build trigger to prevent recursive release runs. Existing tags pointing
to another source commit are refused. Releases default to drafts.
Manual workflow dispatch can select public publication.

**Build without publishing (2.8.0, owner decision 17 Nov 2026).** A manual dispatch has a `publish` input (boolean,
default **false**). With `publish` false the run builds every installer and uploads them as workflow artifacts
(`installer-windows`, `installer-macos`, `installer-linux`, `installer-android`, `installer-iphone`, `pwa-sbom-evidence`)
and stops: the Netlify update-channel job `publish` and every `publish_*` job are skipped, so nothing is deployed and no
GitHub release or tag is created. Tick `publish` only after the owner has approved the installers; `draft` still decides
whether the releases are drafts. A dispatch publishes only with `publish` ticked and the workflow taken from `main`; a
dispatch from a tag or another branch never publishes. Version-tag pushes and `[release…]` commits on main publish as
before. Single-platform releases (2.8.1): `publish-platform` publishes one platform from a finished build-only run of `release.yml` (see the release runbook).
The `promote-desktop` and `release-audit` workflows, which also write to releases, run only on the same kind of
dispatch (their own `publish` input) and no longer run on push. Guard: `tools/workflow-gates.test.mjs`.

**Use workflow from: main only.** Branches and tags made before 2.8.0 carry the old workflow, which publishes on any
manual run.

**Unsigned desktop installers (2.8.0, owner decision 18 Nov 2026).** Windows builds with no `signCommand` (unsigned
installers). macOS takes the existing `RSL_MACOS_UNSIGNED` path automatically when none of the six Apple secrets is set:
ad-hoc signed, not notarised, DMG named `*-unnotarized.dmg`. No dispatch input or variable is needed for that. Android
stays signed with the release key.

## Repository setup

Upload this source to the intended GitHub repository, enable Actions and
allow the workflow to create release assets. Run the release workflow
from that commit. Windows produces MSI and EXE installers. macOS builds
a universal DMG. Android produces a signed APK and AAB. iPhone produces
a signed IPA. Assets include basename-compatible SHA-256 sidecars.

## Signing configuration

Store signing materials in GitHub repository secrets.

macOS requires APPLE_CERTIFICATE (base64 P12), APPLE_CERTIFICATE_PASSWORD,
APPLE_SIGNING_IDENTITY, APPLE_API_ISSUER, APPLE_API_KEY and
APPLE_API_KEY_B64 (base64 App Store Connect P8 private key).
The workflow creates a temporary key file for notarization.

Android requires ANDROID_KEYSTORE_B64, ANDROID_KEYSTORE_PASSWORD,
ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD. Keep the release keystore
for future app updates. The generated native project receives the
2.4.0 version name and the footer build date plus the workflow run number
as version code, preserving upgrades from the date-based v2.3 builds.

iPhone requires IOS_CERTIFICATE_B64 (base64 Apple Distribution P12),
IOS_CERTIFICATE_PASSWORD and IOS_PROFILE_B64 (base64 provisioning profile).
The profile must match com.rslozano.confluence. The release-testing
export method requires registered devices in that profile. Select
app-store-connect for App Store Connect distribution. Downloading that
IPA from GitHub does not submit it to TestFlight or the App Store.

Windows installers build without a signing certificate in the current
configuration. Windows signing can be configured in the Tauri Windows
bundle settings with the user's signing provider.

## Local validation and remaining prerequisites

Workflow YAML and the independent release dependency graph were validated.
The iPhone shell passed bash syntax validation. Export-option fixtures
accepted a matching profile and rejected a different app. The source was uploaded to rslozano/rsl-confluence main at commit
90fa621f0da44504f6607309a8e23fe0068d9714. GitHub Actions run 42024979141
was launched for the first native release builds. Signing secrets are
validated by their build steps; their values are never read by the agent.
Native installation and device behavior need verification after CI builds.

Actions were pinned to upstream commit SHAs retrieved during preparation.
The application PWA artifacts from the prior release remain available
separately. This archive is the source prepared for native release CI.

## Unsigned Apple packages

At the user's request, completely absent Apple credentials produce an ad-hoc
signed, unnotarized macOS DMG and an unsigned iPhone device IPA. The IPA
must be signed for the target device before installation. Partial Apple
signing configuration still fails explicitly. Complete credentials select
the signed distribution paths. A [release-apple] main commit rebuilds only
the Apple jobs after the full verification gate. Likewise a [release-android] main
commit builds only Android, its release and the Netlify update channel (v2.7, WP18).

## How scoring works video (v2.10, WP37)

A 60–90 s WebM recorded from the app's **How scoring works** page with the pinned Playwright (no voice, no MP4: no
encoder is added). It is a **release asset only** — not in the app bundle, not in git (`tools/video/out/` is ignored).

**Record it locally** from a static build (no live network: the acceptance run's exchange mock answers the candles and
every other request is refused):

```sh
pnpm --filter @rsl/confluence-web build:static
(cd apps/confluence/web/out && python3 -m http.server 8771 --bind 127.0.0.1 &)
pnpm exec playwright install chromium        # once
pnpm video:scoring http://127.0.0.1:8771/    # → tools/video/out/how-scoring-works.webm and .vtt
```

`--smoke` records a ~3 s check instead (the 60–90 s range is not checked). The script prints the recorded length and
size and fails when the length is outside 60–90 s.

**Captions** are the page's own text. An unrecorded browser session reads each section (heading and first lines, the
worked example, the replay's verdicts); the recorded session walks the page section by section and shows each text in a
caption bar drawn on the page, so the captions are burned into the video and every player shows them. The same cues are
written as a WebVTT file beside it (`how-scoring-works.vtt`) for players and screen readers.

**In the release workflow** the `verify` job records it on release runs only (version tag, `[release…]` commit on main,
manual dispatch), after the acceptance run and on the same build, as the optional step "How scoring works video"
(`continue-on-error`: it never blocks a release). It uploads the workflow artifact `how-scoring-works-video`. No job
attaches it automatically; once the owner has checked it, attach it to the web release by hand:

```sh
gh run download <run-id> -n how-scoring-works-video -D video
gh release upload v<version>-web video/how-scoring-works.webm video/how-scoring-works.vtt
```

Published releases are immutable (2.8.2), so upload it while the release is still a draft (or attach it to the next one).
