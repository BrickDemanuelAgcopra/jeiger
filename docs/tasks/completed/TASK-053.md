- [x] TASK-053 · 2026-09-15 · PRD CS-4, CS-5, CS-6 · Feature map §12 (Invitation form; Organizer notified / Approve / Reject counter-proposal / renegotiation loop — Consumer organizer and participant columns) · PDD §8.2, §8.4, §15, §21 · ADR-061 (new) · PRD §12 q312–316 (new) · 37 files (listed below) · **the acceptance criterion executed in Chromium and WebKit against the real API, PostgreSQL and Redis, two people in two browser contexts**: organizer sends a Date Event (50-50) → console shows Invited, Round 0 of 3, countdown → re-send → invitee counter-proposes a later time by link → answered page (no token) → spent link says "Already answered" → organizer rejects round 1 → new round, Invited, history → invitee (signed in) opens the spent link and is sent in-app → counter-proposes again → organizer approves round 2 → **Confirmed** on the console, the event page (with the approved time) and the invitee's closed in-app form; `turbo run lint typecheck test` 33/33

  **Prompt:** P53 · **Commits:** `1c8f41f..HEAD` on `p20-products` (API re-send, web, e2e, docs, next-env restore and this record).

  **What was built**
  - **API — one new write (q242 → q312):** `POST /events/:eventId/participants/:participantId/resend` (`invitations/invitation-resend.service.ts`, route in `proposals.controller.ts`): send gate `@Requires(COST_SHARE_SEND_GATE)`, `Idempotency-Key`, invitation throttle; only a participant still `Invited` on a sent, non-terminal, unexpired event (404 / 409 / 410); a new token's hash replaces the old under the event row lock, dispatched after commit; window unchanged, no transition, no funnel step. Contracts `InvitationResendSchema`, `InvitationResendResultSchema`; DTOs; OpenAPI snapshot; README.
  - **`apps/web`:**
    - `/i/:eventId?t=` (replaces P52's placeholder): reads the link **without the session**; a signed-in participant (in-app read answers) is redirected to `/events/:id/invitation` and the link stays unspent; not found / already answered / expired as sentences; `noindex`, `referrer: no-referrer`. Event summary (`InvitationSummary`), description, Date Event product pictures, `CostShareTable` (RPS notice instead), status and answer countdown.
    - `/i/:eventId/answered?answer=&state=`: reads nothing, both values checked against closed lists.
    - `/events/:eventId/invitation`: the same details and form in-app; `?answered=` notice; closed form once answered.
    - `/events/:eventId/responses`: organizer only; state badge, invitations countdown, max rounds, counts by status, a card per participant (status, share, answered at, link unused, **Round n of max**), counter-proposal card (share / time in the event zone / venue, round countdown, Approve / Reject), history of decided rounds, **Re-send** where `canResend`.
    - `AnswerForm` (link | app): Approve / Reject submit buttons, Counter-propose fieldset drawn from `InvitationForm` (steps select, date + time in the event zone, venue search with availability hint; any combination; controlled; errors on `pct`/`startsAt`/`venueId`/`counter`); `Countdown` (server `now` first paint); `DecisionForm`, `ResendForm`.
    - `actions/invitation.actions.ts` (link answer: CSRF + origin, no session, token in body, redirect token-less; in-app answer; decide → redirect `?decided=`; re-send stays), `lib/invitation-form.ts` (pure), `lib/server/invitations.ts` (parsed reads), event page links **Responses** / **Your invitation**, `invitations.*` in `messages/{en,es}.json`.

  **Acceptance evidence**
  - **Playwright — `apps/web/e2e/invitations.spec.ts`, 4 passed (2 tests × Chromium, WebKit):**
    1. _counter-propose → reject → new round → counter in-app → approve → Confirmed_ — as in the headline; also asserts the answered URL does not contain the token, the decision outcome messages (`rejected_new_round`, `approved`), no buttons left on the row after confirmation.
    2. _invitation pages and console are axe- and CSP-clean; a forged link is not found_ — `/i/:id?t=` (real and forged), `/i/:id/answered`, `/events/:id/responses`: one h1, **no axe violations** (WCAG 2.1 A/AA, contrast tracked separately), **no CSP report**; forged token → `invitation-not_found`; `meta[name=referrer]` = `no-referrer`; a stranger gets the not-found page on the console.
  - **Regression:** `events.spec.ts`, `a11y.spec.ts`, `csp.spec.ts` (Chromium) 45 passed (the palette contrast `test.fail()` reported expected).
  - **Unit (web):** `invitation-form.test.ts` (answer reading incl. DST zone conversion, half time, empty counter, malformed venue; API errors to fields; RPS/rounds form rules; token-less paths; countdown arithmetic/units; `canResend`), `invitation-actions.test.ts` (12: link answer without session and with key, token-less redirect, pre-API refusal, field errors, used/expired named, malformed token/key/CSRF; in-app with session; reject/approve/final redirects, `denied:plan`; re-send path and 410), `answer-form.test.tsx` (5: actions and steps from the server, no share under RPS, no counter once rounds used, closed form, refusal on field keeps values, link vs app binding), `routes.test.ts` (+ `/i/*` public, `/invitation` and `/responses` not).
  - **Unit (API, contracts):** `invitation-resend.test.ts` (6: new hash replaces old and is what was dispatched, window/state/transitions unchanged; answered 409, stranger participant 404, non-editor 404, draft 409, expired 410, terminal 409, wrong kind field error; controller delegates and refuses a malformed body); `proposals.test.ts` (+ resend schemas).

  **Verification (executed)**

  ```
  $ pnpm -r outdated                  only the React Native / Expo group (pinned by the Expo SDK); nothing to upgrade
  $ npx turbo run lint typecheck test --continue
                                      Tasks: 33 successful, 33 total · config 67 · contracts 56 files / 1194 · ui 278
                                      · admin 210 · business 157 · web 23 files / 283 · api 312 files, 6018 passed | 1 skipped
  $ (apps/api) UPDATE_OPENAPI_SNAPSHOT=1 vitest run test/contract    16 passed (+ POST …/participants/{participantId}/resend)
  $ (apps/api) vitest run test/requires-sweep.e2e.test.ts test/admin-routes.e2e.test.ts   20 passed
  $ (apps/api) pnpm build; node dist/main.js                          ready 200; resend route answers 401 unauthenticated
  $ (apps/web) playwright test e2e/invitations.spec.ts                4 passed (Chromium, WebKit), next build + standalone
  $ (apps/web) playwright test events a11y csp --project=chromium     45 passed
  $ prettier --check (changed files)                                  All matched files use Prettier code style
  $ pnpm audit --audit-level high     4 moderate, no high/critical
  ```

  **Defects found and fixed**
  1. **Time assertions assumed a 24-hour clock**: the server formats `08:00 PM` in en-US; the spec accepts both.
  2. **The counter date/time were pre-filled with the event's own start**, which would have proposed the current time back with every share-only counter; the fields start empty (an empty field is not proposed).
  3. **`Date.now()` in Server Components failed `react(purity)`**; uses `new Date().getTime()` as the calendar page does.
  4. `next build` regenerated `apps/web/next-env.d.ts` and it was committed again (P52's defect 5); restored in `503287d`.
  5. Checked and not a defect: a refused counter resubmitted with the same render-time `Idempotency-Key` — the API releases the reservation on an error, so the corrected answer is processed.

  **Known and accepted**
  - The link token remains in the address bar and history while the tab is open (q313).
  - The participant sees no round counter (q315, q257); counter proposals may combine share, time and venue, unlike the UI kit's one-kind tabs (q314), whose English-only components are not used.
  - The e2e plants links and the participant–account link by SQL rather than reading Mailpit (q316, q247).
  - `test:integration` (Testcontainers) was not run: no migration, repository or SQL changed; the re-send uses existing `EVENT_NEGOTIATION` port methods, unit-tested over the cost-share fakes.
  - Running the API locally still needs `node dist/main.js` without the OTel import (P51's note). Node is 22.20.0 against engines ≥24.20.0.

  **Files touched**
  - **Contracts:** `src/proposals.ts`; `test/proposals.test.ts`.
  - **API:** `modules/costshare/invitations/invitation-resend.service.ts` (new), `proposals.controller.ts`, `costshare.module.ts`, `dto/proposal.dto.ts`, `README.md`; tests `test/modules/costshare/invitation-resend.test.ts` (new), `proposal-decision.test.ts`, `test/contract/openapi-surface.json`.
  - **Web:** `src/app/(consumer)/i/[eventId]/page.tsx`, `i/[eventId]/answered/page.tsx` (new), `events/[eventId]/invitation/page.tsx` (new), `events/[eventId]/responses/page.tsx` (new), `events/[eventId]/page.tsx`; `src/components/invitations/{answer-form,console-forms,countdown,invitation-details}.tsx` (new); `src/actions/invitation.actions.ts` (new); `src/lib/invitation-form.ts`, `src/lib/server/invitations.ts` (new); `messages/{en,es}.json`; `test/unit/{invitation-form,invitation-actions}.test.ts`, `answer-form.test.tsx` (new), `routes.test.ts`; `e2e/invitations.spec.ts` (new), `e2e/support/fixtures.ts`, `e2e/a11y.spec.ts`.
  - **Docs:** `docs/adr/ADR-061-invitation-ui.md` (new), `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q312–316, `docs/jeiger-feature-map.md` §12, `CLAUDE.md` (pages opened by a mailed single-use link), `Pending_Tasks.md`, `Completed_Tasks.md`.
