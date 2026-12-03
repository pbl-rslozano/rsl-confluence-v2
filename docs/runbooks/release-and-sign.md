# Runbook — Release and sign

1. **Bump** `package.json` version, `apps/confluence/web/src/lib/build-info.ts`, `src/rsl/app-info.ts` (`version`, `build`), `tauri.conf.json` `version`, `public/sw.js` `CACHE_VERSION`, and add a CHANGELOG entry.
2. **Local gate** (Node 22.5+, pnpm 10.34.9):
   ```
   pnpm install --frozen-lockfile
   pnpm typecheck && pnpm lint
   pnpm sbom
   node tools/release-check.mjs --with-tests      # must print 10/10
   pnpm build:pwa
   (cd apps/confluence/web/out && python3 -m http.server 8770 --bind 127.0.0.1 &) && pnpm e2e   # must print all passed
   ```
3. **Tag** `v2.2.0` and push. `.github/workflows/release.yml` runs the gate again, then builds Windows (.msi/.exe), macOS (universal .dmg), Android (.aab/.apk) and an iOS simulator compile.
4. **Signing secrets** (GitHub → Settings → Secrets; never in the repo):
   - macOS: `APPLE_CERTIFICATE` (base64 .p12 Developer ID Application), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH` (notarisation).
   - Windows: add a `bundle.windows.signCommand` (e.g. Azure Trusted Signing) once a certificate exists.
   - Android: `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
     **versionCode** (set in CI by `tools/set-android-version.mjs`): since 18 Nov 2026 it is `build × 100 + (run number mod
     100)`, e.g. 2026111836 for build 20261118 in run 36 (was `build + run number`). Every 2.8.0 code is above any 2.7.0
     code, and the scheme stays under Android's 2,100,000,000 cap through 2099. Two builds with the same build date
     collide only when the run number wraps (runs 100 apart); bump the build date for a second release on one day if in
     doubt. The iOS `CURRENT_PROJECT_VERSION` is unchanged; it matters only for App Store Connect, which this app does
     not use.
   - iOS: personal device install via Xcode with your Apple ID, or an Apple Business custom app if ever shared (no public App Store build).
   - 2.8.0 (owner decision 18 Nov 2026): no Windows certificate and no Apple secrets — Windows ships unsigned, macOS ad-hoc
     signed without notarisation (`RSL_MACOS_UNSIGNED`, set automatically when the six Apple secrets are absent).
5. **Build without publishing:** run the release workflow by hand with `publish` unticked (the default). It builds and
   uploads the installers as workflow artifacts only; the update channel and GitHub releases are untouched. Publish with a
   second dispatch (`publish` ticked) or a tag push only after the owner has approved the installers. A dispatch publishes
   only with `publish` ticked **and** "Use workflow from: main"; a dispatch from a tag or a branch never publishes, and
   `promote-desktop` and `release-audit` (they write to releases) follow the same rule and have no push trigger.
   **One platform at a time (2.8.1, owner decision 3 Dec 2026):** run `release.yml` as a build-only dispatch
   (`publish` off), then dispatch `publish-platform` on main with that run id, the platform and `publish` ticked. It
   publishes that platform's installers exactly like `release.yml` would (tag `v<version>-<platform>`, SHA-256 files,
   release policy), pointing at the commit the run built. It does not deploy the update channel.
   **Immutable releases (2.8.2):** the repository locks a release when it is published, so every workflow creates the
   release as a draft, uploads the installers and SHA-256 files, and only then publishes it. A published release can never
   take more files, and its tag name can never be reused (this is why 2.8.1 has no installers).
   - `release-audit` stays gated (re-review, 18 Nov 2026): it uploads normalised `.sha256` files to draft releases, so it
     also needs `publish` ticked on a dispatch of main. Run it after the drafts exist.
   - **Use workflow from: main only.** Branches and tags made before 2.8.0 carry the old workflow, which publishes on any
     manual run.
   - **Apple secrets:** if the six Apple secrets are ever added, every macOS build notarises, including a build-only
     dispatch (`publish` unticked): the app is uploaded to Apple's notary service even though nothing is published.
6. **Before the first shared release:** pin every `uses:` action to a full commit SHA.
7. **Publish**: attach installers, `rsL-Confluence-<ver>-pwa.zip` (e.g. `rsL-Confluence-2.8.0-pwa.zip`) + `.sha256`, and the SBOM. Keep keys offline; report only their location.
