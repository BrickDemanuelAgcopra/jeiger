- [ ] TASK-199b · AUTH-3 (rotation and reuse detection per ADR-017) · **A business and admin session lasts as long as its refresh token, not 15 minutes.** Business and admin have no refresh route and no refresher, so `jgb_at` / `jga_at` expire with the access token (`security.access_token_ttl_minutes`, default 15), and `proxy.ts` then sends every navigation to `/login` (TASK-199's finding). Port web's `POST /api/auth/refresh` and its session refresher to both apps: one caller per app, because a refresh token presented twice revokes the family.
  - **Prove** it fixes the owner's 15-minute bounce to `/login`: a Playwright spec with a short `security.access_token_ttl_minutes` that is still signed in past the TTL.
  - **Same defect:** admin `endImpersonationAction` → `restoreOperatorSession` reads `refreshToken()` inside a Server Action (always `undefined`, `.claude/rules/web-consoles.md`), so it never restores the operator's session. Move the restore behind a route under `/api/auth/*`.
  - **Afterwards:** check whether the admin "reload before every save" symptom disappears, and say so in TASK-197's file. If it does, TASK-197 shrinks to the route-cache ENOENT.
  - Prod operator, 2026-10-26: its own PR, after TASK-198.

Part: Part I
