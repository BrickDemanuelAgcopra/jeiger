- [ ] TASK-227 · NOT-1 · CLAUDE.md (Mobile) · PDD §12 · feature map: the iOS/Android consumer app (`apps/mobile`) · **Push setup: the first push delivered to a real Android phone and a real iPhone** (owner, 2026-11-08). The app registers its native token (`src/lib/push/register.ts`, `getDevicePushTokenAsync()` → `POST /me/devices`), and the API's FCM and APNs adapters are unit-tested, but no push has ever reached a device. `PushAdapter.isConfigured()` keeps the channel dark because `FCM_PROJECT_ID` / `APNS_TEAM_ID` are not deployed. On Android the app cannot even get a token today: `app.config.ts` sets no `android.googleServicesFile`.
  - **Owner prerequisites** (never committed):
    - A Firebase project under a Google login the company keeps (Jeiger LLC's owners added later; ownership transfers), with the Android app `com.jeiger.consumer` → `google-services.json`, and a service-account key with the FCM send role.
    - An APNs auth key (`.p8`) + key ID + team ID from the Apple account that signs the iOS build. The personal account's key serves the TASK-226 preview builds only; Jeiger LLC's account needs its own key when the app moves there.
  - **Scope:**
    - `app.config.ts`: `android.googleServicesFile` (the file supplied as an EAS file environment variable, not committed — confirm the mechanism against the installed `eas-cli`/Expo docs) and whatever iOS push entitlement `expo-notifications` needs for the APNs environment.
    - The API's FCM and APNs credentials sealed into prod api-core and notification-worker (`seal-app-secrets.sh`, a DRAFT block for the owner), with `APNS_ENVIRONMENT` matching the build (sandbox for development/preview builds, production for store builds) and `APNS_BUNDLE_ID` = `com.jeiger.consumer`.
    - README "Push delivery" updated with what was proven.
  - **Acceptance:**
    - A TASK-226 preview build on a physical Android phone and on an iPhone registers its token (`POST /me/devices` row read back), and a notification sent by prod's notification-worker arrives on each. Screenshots, and the worker's log lines for both sends.
    - Tapping the notification opens its deep link in the app.
    - `pnpm lint typecheck format:check` clean; the mobile and API unit suites green on CI (run id).
  - **Depends on:** TASK-226 (a build that installs on a phone).

Part: Part G
