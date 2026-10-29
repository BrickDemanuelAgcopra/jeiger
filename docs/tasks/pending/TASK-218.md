- [ ] TASK-218 · PRD §12 q164 (the mobile app pins the Expo SDK's versions) · CLAUDE.md (no unresolved high/critical advisories) · feature map: the iOS/Android consumer app (`apps/mobile`, `packages/ui-native`) · **Upgrade the mobile app to Expo SDK 58, and drop the GHSA-qr28-fpjm-wq7f audit exception it makes possible** (prod operator, 2026-10-29). Not started: a separate PR after the current Telnyx / F1 / F2 work.
  - **Why:** `decode-uri-component` ≤0.5.0 (high, published 2026-10-29) reaches the app as `expo-router 57.0.25 → query-string 7.1.3 → decode-uri-component 0.2.2`.
    - Every `expo-router` 57.x declares `query-string ^7.1.3`.
    - The patched `decode-uri-component` 0.5.1 is ESM-only and breaks `query-string`'s `require()`.
    - So the advisory is ignored in `pnpm.auditConfig.ignoreGhsas`, with its reasoning in `docs/security/dependency-exceptions.md`.
    - `expo-router` 58 has no `query-string` dependency.
  - **Scope:**
    - `expo` 58 and every Expo-managed package at the versions `npx expo install --check` asks for (PRD §12 q164: the SDK's versions, not the registry's latest).
    - `expo-router` 58.
    - Whatever React Native / Metro / Jest changes the SDK's release notes require.
    - Remove `GHSA-qr28-fpjm-wq7f` from `ignoreGhsas` and its row and paragraph from `dependency-exceptions.md`.
  - **Check after** (the moderates the 2026-10-29 audit listed under the mobile app; none fails the gate, none was ignored):
    - `uuid` <11.1.1 (GHSA-w5hq-g745-h8pq) via `@expo/config-plugins > xcode`
    - `decode-uri-component` ≤0.4.2 (GHSA-vcc3-ghjq-m6fr) via `expo-router > query-string`, which should go with the high
    - `stream-json` (GHSA-528h-pc64-c93x, GHSA-hqr4-qq8f-hg3x, GHSA-mjw6-4jj6-33hc) via `detox`
    - Record which ones the upgrade cleared, and the reason for any that remain.
  - Re-check the other Expo-CLI exceptions in the same file (`node-forge` GHSA-86w9-cpqp-85rv, `zod` 3.x GHSA-mrhx-c7xc-m3w5). Their "next Expo SDK bump" review is this task.

  **Acceptance:**
  - `expo-router` 58 is installed, and `npx expo install --check` is clean.
  - The GHSA-qr28-fpjm-wq7f ignore is removed, and `pnpm audit --audit-level=high` exits 0.
  - The mobile unit suites and the Detox run are green on CI.

Part: Part G
