- [ ] TASK-226 · PRD §8 Platforms · PRD §12 q166 · CLAUDE.md (Mobile) · feature map: the iOS/Android consumer app (`apps/mobile`) · **EAS setup: the first real Android and iOS builds that install on a physical phone** (owner, 2026-11-08). Today the app has been built only as an x86_64 debug APK for the `jeiger_detox` emulator. No release APK/AAB and no EAS build have ever been made, iOS has never been built (no macOS), and no physical phone has run the app (TASK-157 waits on this). `eas.json` and `app.config.ts` are written but unexercised: `extra.eas.projectId` reads `EAS_PROJECT_ID`, which is unset.
  - **Owner prerequisites** (blocking; the owner provisions, never committed):
    - An Expo account and organization, and an EAS project for `com.jeiger.consumer` (`eas init`) → its project ID.
    - An Apple Developer Program membership: the App ID `com.jeiger.consumer` with Associated Domains, and the signing certificate + provisioning profile (EAS-managed credentials preferred).
    - A Google Play Console account, an app for `com.jeiger.consumer`, and the upload keystore (EAS-managed) — needed for the store bundle, not for the internal APK.
    - An `EXPO_TOKEN` if a build is ever run from GitHub Actions (q166's open half: `ci.yml` or `deploy.yml` or by hand only — decide here, record the answer under q166).
  - **Scope:**
    - Set the project ID (committed, since it is not secret, or via `EAS_PROJECT_ID`, whichever `app.config.ts` and the docs agree on), and check `eas-cli` via `npx` as q166 records (it is not a workspace dependency).
    - Remove the `staging` build profile from `eas.json` (owner ruling 2026-10-31: no staging, ever), and add an internal-distribution **`preview`** profile with the production `EXPO_PUBLIC_*` values that produces an **arm64 APK** for sideloading and an **iOS ad-hoc/internal build** for registered devices.
    - Run `eas build --profile preview --platform android` and `--platform ios`, then `--profile production` for both (store AAB + iOS archive). Fix whatever the native link step surfaces (R8 `-keep` rules, config plugins, `with-detox.js` excluded from production, SSL pins).
    - `apps/mobile/README.md` "What is not verified here": replace "The EAS build — Unrun" with the build IDs and what was proven; PRD §12 q166 answered.
  - **Acceptance:**
    - EAS build IDs (and logs) for a green Android preview APK, an iOS preview build, and production AAB + iOS archive.
    - The preview APK installed on a physical Android phone and the iOS build on a physical iPhone; each launches, signs in against `https://api.jeiger.com`, and loads the home feed — screenshots to the owner.
    - The production builds pass the SSL pinning check (they reach the API; a proxied request is refused).
    - `pnpm lint typecheck format:check` clean; the mobile Jest suite green on CI (run id).
  - **Out of scope:** store submission and listings (TASK-110), push credentials (FCM/APNs), Detox on CI, the Expo SDK 58 upgrade (TASK-218; if it lands first, build on 58).

Part: Part G
