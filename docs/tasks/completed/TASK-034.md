- [x] TASK-034 · 2026-09-12 · HOME-1, HOME-2, HOME-3, HOME-4, HOME-7, BIZ-5, BIZ-6, SRCH-1, PROF-1, PROF-2, PROF-3, PROF-5, COL-1, REV-1, SOC-1, INB-1, NOT-1, AUTH-1, AUTH-2, AUTH-4, AUTH-5, AUTH-6, AUTH-8, PLAN-2, TAX-1..TAX-4, GEO-2 · 120 files (79 new in `apps/mobile`, 12 new + 19 edited in `apps/api` for the push adapter, plus `packages/contracts`, `packages/config`, `packages/ui-native` and the docs, listed below) · `pnpm lint typecheck test` green across 13 packages (59 mobile, 309 ui-native, 3 944 api with 1 skipped, 1 031 contracts, 278 ui, 210 admin, 195 web, 148 business, 67 config); 613 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch including the new migration; `expo export` produced Hermes bytecode for both platforms; three defects found and fixed, one of which would have made every API request throw on a release build. **The EAS build and the Detox run are unrun and are reported as such, not as passes.**

  **Prompt:** P34 · **Commits:** `5b8e6ac` feat(contracts,api) device-token contract, table and env; `2bc5438` feat(notification) complete the P09 push adapter — FCM, APNs and /me/devices; `7f4ea2b` chore(deps) pin the React Native graph to Expo SDK 57; `7abd075` fix(ui-native) the Jest suites could not run at all; `3f336a8` chore(mobile) the Expo scaffold and five gates; `49158bf` feat(mobile) the client; `6c55ebd` feat(mobile) every Phase-1 screen; `b91a80c` test(mobile,api) 59 unit tests, the Detox journey and one erasure fixture; plus this entry's docs commit. · **Requirements:** as above · **Design:** CLAUDE.md (Mobile) · PDD §2 · Feature map §2, §6, §10, §11, §13, §14, §19, §20, §24, §28, §30, §31 · **ADR-041**

  **Part 1 — the push channel has a transport**

  41 catalogued templates named `push` and every job dead-lettered, because `push.adapter.ts` reported itself unconfigured and its own header said why: _"device tokens are registered by `apps/mobile`, which does not exist yet."_ Now `device_tokens` lives in `modules/notification` (a delivery address, not `identity`'s session binding), `POST|GET /me/devices` and `DELETE /me/devices/:id` register and list it, and `DispatchProcessor` looks devices up for any recipient with a `userId` and no supplied targets — so all 41 templates work without a single caller changing. FCM is `jose` RS256 against the HTTP v1 JWT-bearer grant with a cached, de-duplicated token exchange; APNs is `node:http2` with an ES256 provider token, because undici's `fetch` cannot speak HTTP/2. **No new backend dependency.** `token_hash` is unique across the whole table so a handset that changes hands cannot deliver to two accounts; `RegisteredDeviceSchema` carries a twelve-character fingerprint and never the token; `targetsFor` fails open to `[]`, because a throw would dead-letter every push template on one database blip.

  **Part 2 — the app**

  Thirty routes, four components, the whole `src/lib` client. Expo Router's tree _is_ the deep-link space. Every screen composes `@jeiger/ui-native`; gating is `<Gate>` over the server's `can()` decision, so nothing names a plan or a region.

  **The three defects, and the one that matters**

  **`AbortSignal.timeout` does not exist on the runtime this app ships.** The API client's request deadline was `AbortSignal.timeout(ms)` + `AbortSignal.any([signal, timeout])` — standard, correct, and type-checked against React Native 0.87's declarations. Expo SDK 57 bundles 0.86.3, which installs `AbortSignal` from the `abort-controller@3.0.0` polyfill: instance side only, no statics at all, and no `signal.reason` either. The failure was not a slow request but `TypeError: AbortSignal.timeout is not a function` thrown _before_ `fetch`, on **every** request the app makes — an app that cannot sign in, on a signed release, with nothing in the suite to say so. Found only because the version downgrade turned it into a type error. `http.ts` now builds the deadline from `AbortController` + `setTimeout`; `test/http-deadline.test.ts` deletes the statics off the global and reproduces the exact `TypeError`, verified by reintroducing the old code (4 of 7 tests fail).

  **`expo export` could not bundle the app at all.** `Cannot find module 'react-native/rn-get-polyfills'`, after Metro had bundled 3 535 modules: `@expo/metro-config@57.0.12` requires it, 0.86.3 ships it and 0.87.1 removed it. `react-native@0.87.1` was the registry's latest, which is what CLAUDE.md's dependency rule asks for. Both `apps/mobile` and `packages/ui-native` now follow `expo/bundledNativeModules.json`, and `scripts/check-sdk-pins.mjs` makes any future drift a lint failure — including a `@react-native/*` package left behind, which had put two copies of the asset registry in the graph.

  **`packages/ui-native`'s ten Jest suites could not run, and had not been able to at HEAD.** Every one died with `ReferenceError: You are trying to require a file outside of the scope of the test code` — Expo installs its WinterCG globals through a getter that `require`s on first access, which under Jest 30 happens after the registry is torn down. Confirmed pre-existing by stashing every change, installing from the committed lockfile and re-running. `test/materialise-expo-globals.js` in `setupFilesAfterEnv` resolves them while a `require` is still legal: 10 suites / 309 tests.

  Plus one fixture gap of this task's own making: `account-erasure.integration.test.ts` builds its schema from an explicit migration list, and P34's `device_tokens` was missing, so `ErasureService` raised `ErasureIncompleteError` and six tests failed. That is `DataRightsRegistry`'s contract working — a module whose table is absent is a module whose rows would have survived an erasure — so the fix is the migration plus the comment that makes the requirement explicit.

  **Executed output**

  ```
  $ pnpm lint            Tasks: 13 successful, 13 total   (0 warnings, 0 errors)
                         check-native-rules: one keychain importer, one env reader,
                                             no AsyncStorage, no literal colours or sizes
                         check-sdk-pins: every bundled package matches Expo SDK 57
  $ pnpm typecheck       Tasks: 13 successful, 13 total
  $ pnpm test            Tasks: 13 successful, 13 total
                           @jeiger/config        67 passed (67)
                           @jeiger/contracts   1031 passed (1031)
                           @jeiger/ui           278 passed (278)
                           @jeiger/business     148 passed (148)
                           @jeiger/admin        210 passed (210)
                           @jeiger/web          195 passed (195)
                           @jeiger/mobile        59 passed, 59 total     (4 suites)
                           @jeiger/ui-native    309 passed, 309 total    (10 suites)
                           @jeiger/api         3944 passed | 1 skipped (3945)

  $ pnpm --filter api test:integration
                         Test Files  29 passed (29)
                              Tests  613 passed | 6 skipped (619)
                         Duration    520.91s      (Testcontainers: PostgreSQL+PostGIS,
                                                   Redis, Cassandra, OpenSearch)

  $ cd apps/mobile && npx expo export --platform ios --platform android
                         ios bundles (1):     _expo/static/js/ios/entry-….hbc     (6.5MB)
                         android bundles (1): _expo/static/js/android/entry-….hbc (6.9MB)
                         Exported: dist

  $ npx expo config --type introspect      (JEIGER_PROFILE=staging JEIGER_TLS_PINS=…)
                         NSPinnedDomains with both SPKI pins under NSPinnedCAIdentities
                         android:networkSecurityConfig: '@xml/network_security_config'
                         android:usesCleartextTraffic: 'false'

  $ npx expo install --check
                         @types/jest@30.0.0 - expected version: 29.5.14
                         jest@30.5.1        - expected version: ~29.7.0
                         typescript@7.0.2   - expected version: ~6.0.3
                         (the three deliberate deviations — PRD §12 question 165)
  ```

  **Files touched**

  - `apps/mobile` (79): `package.json`, `tsconfig.json`, `app.config.ts`, `eas.json`, `babel.config.cjs`, `metro.config.cjs`, `jest.config.cjs`, `.oxlintrc.json`, `.detoxrc.cjs`, `README.md`; `plugins/with-tls-pinning.js`; `scripts/{check-native-rules,check-sdk-pins}.mjs`; `src/lib/` (`env`, `deep-links`, `biometrics`, `can`, `chat-socket`, `fonts`, `masonry`, `api/` ×10, `session/` ×3, `push/` ×2); `src/components/` (`Screen`, `Gate`, `CardActionsSheet`, `ProfileFieldEditor`); `app/` (30 routes across `(auth)`, `(tabs)`, `biz`, `products`, `collections`, `events`, `friends`, `messages`, `profile`, `settings`, `i`); `test/` (4 suites, 59 tests, plus `setup.ts`, `test-env.js`, `materialise-expo-globals.js`); `e2e/` (`journey.test.ts`, `jest.config.cjs`). Deletes the TASK-001 placeholder `src/index.ts`.
  - `apps/api` (new): `migrations/1789002300000-CreateDeviceTokens.ts`; `modules/notification/devices/` (`entity`, `store`, `service`, `controller`, `dto`); `modules/notification/providers/` (`fcm-push.adapter`, `apns-push.adapter`, `push-http`, `push.types`); and three test suites (`push-adapters`, `devices`, plus additions to `dispatch.processor`, `channel-processors`, `providers`, `pipeline`, `data-rights-contributors`).
  - `apps/api` (edited): `providers/push.adapter.ts` (the fan-out its header promised), `processors/dispatch.processor.ts` (device enrichment), `processors/channel.processor.ts` (`isUnrecoverable`), `notification.types.ts` (`PushTarget`, `PushTokenDirectory`, `pushTokens` → `pushTargets`), `notification.constants.ts`, `notification.module.ts`, `notification-data-rights.contributor.ts`, `address.ts`, `infra/database/entity-registry.ts`, `modules/notification/README.md`, `.env.example`, `test/integration/account-erasure.integration.test.ts`.
  - `packages/contracts`: `src/devices.ts` (new) + its test, `src/account-data.ts` (the export's `devices` array), `src/index.ts`. `packages/config`: `src/env.schema.ts` (`APNS_ENVIRONMENT`).
  - `packages/ui-native`: `package.json` (SDK-57 pins), `jest.config.cjs`, `test/materialise-expo-globals.js` (new), `src/commerce/MasonryFeed.tsx`.
  - Root `package.json` (three `pnpm.overrides`), `pnpm-lock.yaml`.
  - `docs/adr/ADR-041-mobile-app.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` (§12 questions 164–179).

  **Known and accepted**

  - **The EAS dev build is unrun**, so that acceptance criterion is not evidenced. It needs an Expo account and a cloud builder, or a local Android SDK and Xcode. `expo export` for both platforms and `expo config --type introspect` are what is executed, and they are what fails first when a dependency or a config is wrong — `expo export` is what caught the `rn-get-polyfills` breakage. `eas-cli` is not a dependency (it peers on TypeScript `^5` against this workspace's 7), so it runs via `npx`. PRD §12 question 166.
  - **The Detox suite is unrun**, so the login → feed → like → collection journey is specified and not executed. Beyond the binary, Detox's Android side needs an instrumentation runner that a config plugin must register, and `@config-plugins/detox` is published for `expo@^53`. `TASK-035` owns the run. PRD §12 question 167.
  - **No push has reached a real device.** FCM and APNs credentials are an operator prerequisite and are not provisioned; the adapters are unit-tested through their transport port, and `isConfigured()` keeps the channel honestly dark rather than dead-lettering. PRD §12 question 168.
  - **Universal links do not resolve yet**, because `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` are not hosted and need signing fingerprints that do not exist until there is a signed build. The `jeiger://` scheme works, so every notification deep link still resolves. PRD §12 question 169.
  - **`jest@30.5.1` and `typescript@7.0.2` deliberately disagree with `expo install --check`**, because they are the monorepo's toolchain and do not ship in the app; `jest-expo` declares no peer on `jest`, and no suite uses snapshots. PRD §12 question 165.
  - **The map has no tile layer**, four composite profile field types render read-only (P72/P73), `range` search filters have no native control, a passkey-only account is sent to the web, CAPTCHA has no native widget, password reset opens the web, and the friends and collections lists show account ids because no batch name resolver exists. PRD §12 questions 170–178.
  - **The coverage floor is still failing and was before this task.** P25 recorded it; P26–P33 did not re-measure and this task did not either. Restoring the gate is `TASK-035`'s.
  - **The palette contrast defect is unchanged** and still `test.fail()`. P28's; PRD §12.
  - Files elsewhere in the repo remain not Prettier-clean, unchanged since P28 — only the files each task touches are formatted. Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged since TASK-001.
