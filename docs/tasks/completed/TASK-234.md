- [x] TASK-234 · 2026-11-09 · EVT-18 · PRD §12 q1269 · **Canva's review of Version 2 (APPS-57215, "Revision Needed", 2026-11-08): connecting must work without errors, show the connected account, and use Canva's own branding** (owner, 2026-11-09).
  - **Canva's three findings:**
    1. Text in the listing's featured image. This is the owner's: replace the image in the Developer Portal.
    2. "Replace custom Canva branding with the approved Canva button and icon assets."
    3. "Fix the connection flow so people can connect their Canva account … without errors" and "show authenticated account details".
  - **What was wrong (item 3):**
    - The access token lives 15 minutes, and only the page's refresher renews it.
    - The refresh cookie is scoped to `/api/auth`, so `/api/canva/callback` could never renew a session.
    - Anybody who spent long enough at Canva signing in came back with no access cookie. The callback then sent them to `/?canva=failed`, which no page reads, so the result was the home page with nothing said.
    - Even a success was never said: no page read `?canva=`.
    - The 5–9 Nov jeiger-1 outage (TASK-232) also overlapped the review.
  - **Fix:**
    - **Resume under `/api/auth`.** A callback with no access token 303s to the new `/api/auth/canva/resume`. That route receives the refresh cookie, renews the session through `rotateSession` (`lib/server/session-rotation.ts`), then finishes the connection.
      - `rotateSession` is now the one function that spends a refresh token; `/api/auth/refresh` calls it too.
      - The resume route skips rotation while an access token is still there.
    - **Every outcome is named on the event it started from.**
      - The connect action sets a 10-minute `HttpOnly` `jg_canva_event` cookie (`Path=/api`).
      - Landings are `?canva=connected|failed|cancelled`, where `cancelled` is Canva's `access_denied`.
      - The edit page reads that through a closed list (`lib/canva-outcome.ts`), and the panel says a sentence for each.
    - **Account details.**
      - `profile:read` is requested again (it was dropped as unused at q1286).
      - `GET /v1/users/me/profile` is read once at connect, best effort, into the new `canva_connections.display_name` (migration `1789012890000`).
      - `GET /me/canva` answers `displayName`, and it is listed in the AUTH-6 export.
      - The panel says "Connected to Canva as {name}." next to Disconnect.
    - **Branding.**
      - Canva's own icon logo, `apps/web/public/brand/canva-icon.svg`, is the file from `https://www.canva.dev/assets/connect/Canva-logos.zip`, unaltered.
      - It titles the section and sits inside the Connect button beside its words, with 8 px clear space (Canva's brand and UI guidelines).
  - **Owner, in Canva's Developer Portal, before resubmitting:**
    - Tick `profile:read` (unticked at TASK-177b). Without it, Canva refuses the authorization request.
    - Replace the featured image with one carrying no text.
    - Then resubmit and answer APPS-57215.
  - **Files:**
    - Contracts: `packages/contracts/src/canva.ts`.
    - API:
      - `apps/api/src/modules/content/canva/{canva-http,canva.service,canva.entities}.ts`
      - `apps/api/src/migrations/1789012890000-CanvaConnectionDisplayName.ts`
    - Web:
      - `apps/web/src/{actions/canva.actions.ts,lib/cookies.ts,lib/canva-outcome.ts}`
      - `apps/web/src/lib/server/{canva-callback,session-rotation}.ts`
      - `apps/web/src/app/api/canva/callback/route.ts`, `apps/web/src/app/api/auth/{canva/resume,refresh}/route.ts`
      - `apps/web/src/components/events/{canva-cover,details-form}.tsx`, the event edit page
      - `apps/web/messages/{en,es}.json`, `apps/web/public/brand/canva-icon.svg`
    - Tests: `canva-http.test.ts`, `canva.integration.test.ts`, `canva-actions.test.ts`, `meetup-canva.spec.ts`.
  - **Verification:**
    - Contracts, api and web `typecheck` and `lint` pass, and `format:check` passes on the touched files.
    - The unit, integration and e2e suites run in CI.
    - The real walk on prod (reviewer account, at least 15 minutes at Canva) is the owner's, after `profile:read` is ticked.

Part: Part H
