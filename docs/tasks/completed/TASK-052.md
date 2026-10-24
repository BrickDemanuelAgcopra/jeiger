- [x] TASK-052 · 2026-09-15 · PRD EVT-1, EVT-2, EVT-3, EVT-4, EVT-5, EVT-6, EVT-7, EVT-8 (form options), EVT-9, CS-1, CS-2, CS-3, CS-7 (state badge), HOME-4, BIZ-5 · PRD §7.1 steps 1–4, §7.2 steps 1–2 · Feature map §11, §12 (Consumer columns) · PDD §6, §7 step 5, §8.1, §8.3 · ADR-060 (new) · PRD §12 q305–311 (new) · 64 files (listed below) · **the acceptance criterion executed in Chromium and WebKit against the real API, PostgreSQL, Redis, Cassandra and OpenSearch**: masonry card → Create Event ▸ Date Event → form with the product as Theme → venue picked from search with an availability hint → invitee → RPS Challenge hides estimate, override and table → Send → event page badge **Sent**; Meetup Custom % with one row at 35% → `not_in_steps` shown in that participant's row only, the 105% total under the table, corrected → saved; `turbo run lint typecheck test` 33/33

  **Prompt:** P52 · **Commits:** `6007f7b..HEAD` on `p20-products` (deps, contracts + API reads, web, e2e + fixes, docs and this record).

  **What was built**
  - **Contracts:** `event-wire.ts` (new) — `EventSchema`, `OrganizerEventSchema`, `EventViewSchema` + `isOrganizerEvent`, `EventPageSchema`, `EventParticipantSchema`, `OnlineAccessSchema`, `SavedEventSchema`, calendar feed and integration shapes, `EventFormRulesSchema`, each written against the API's DTO mapper; `cost-share.ts` — `CostShareView.pctSteps`, `allocateMinor` (moved from the API engine, which re-exports it), `notInStepsMessage` (engine and form share the wording), `splitCostShareErrors`, `previewCustomShareErrors`, `participantCapFor`.
  - **API — two reads, no new write:** `GET /events/form-rules` (`form-rules.controller.ts`, five config keys through `ConfigStore`, declared before `:eventId`); `pctSteps` on every `CostShareView` (`NegotiationService.present`). OpenAPI snapshot + READMEs updated.
  - **`apps/web`:**
    - `/events/new` (replaces P29's placeholder): kinds from `gateAll(event.create.meetup|date)` (allow → choice, upgrade → note), draft Theme and venue shown, `createEvent` converts the draft (`draftId`) or preselects `?venue=`.
    - `/events/:id/edit` (organizer view only): **Details** (title, HTML-subset description with DOMPurify preview, cover upload through `/api/media` owner `event`, date/start/duration/IANA zone → instant via `zonedLocalToIso`, topics ≤ `maxTopics`, hosts from friends + speaker names, format with online/hybrid only where `can()` allows and the online bundle, address, "how to find us", repeat only where `event.recurring` allows and never for cost-share kinds, AI button only where `event.ai_generate` allows — 501 explained); **Venue** (search through `/api/venues` with start/duration/party size → availability-hint badge, pick/clear, venue map via `SearchMap searchable={false}`); **Theme** (product search through `/api/products/search`, "+" up to `maxThemeProducts`, remove); **Participants** (name/email/phone rows, cap `event.max_participants`, Date = one invitee); **Cost sharing** (schemes from `GET …/cost-share/schemes` verbatim; `schemeInputs` hides every cost input under the RPS Challenge; estimate + editable override; apportionment table; CUSTOM per-row percentage inputs with live step/sum check, live exact amounts, server errors placed in the row by `party`); **Send** (readiness checklist = what the API refuses; publish if draft, then `participants/send` with an `Idempotency-Key` minted at render); copy / delete draft / cancel with reason. Locked once `state !== 'Draft'`.
    - `/events/:id` (public by one exact route pattern): kind + state badge (organizer view or cost-share view) or publication status, cover, when in the event's zone, cancellation notice, edit link and organizer tools, description via `RichText`, online bundle as sent, hosts and topics, Theme products, venue (+ booking status for the organizer), participants' statuses and `CostShareTable`, RSVP panel (Going/Maybe/Not going, guests) where settings exist, photos (album gallery + upload when `canContribute`), reviews (`ReviewComposer`/`ReviewList` with `entityType=event`, composer reason otherwise), comments with replies, save, event chat (→ Messages), `.ics` (relayed per viewer) and Google Calendar template link.
    - `/events` (attending / hosting / saved / past, paged, `pending` notice) and `/events/calendar` (month grid of attending ∪ hosting placed by each event's zone, calendar feed issue/rotate/revoke with the URL shown once, Google Calendar connect + `/settings/integrations/:provider/callback` finishing P49's OAuth).
    - `lib/server/events.ts` (every read parsed; 404 → null; expired token retried as visitor), `lib/event-form.ts` (pure rules), `actions/event.actions.ts` (19 actions, CSRF + same-origin + session, row-keyed cost-share errors, `denied:<reason>` for a `can()` refusal), BFF routes `api/venues`, `api/products/search`, `api/events/[eventId]/calendar.ics`; Events in the nav; group events tab entries now link to the event page; `events.*` in `messages/{en,es}.json`.

  **Acceptance evidence**
  - **Playwright — `apps/web/e2e/events.spec.ts`, 8 passed (4 tests × Chromium, WebKit):**
    1. _product card → Date Event → RPS Challenge hides the cost inputs → send → Sent_ — card menu opens `/events/new?draft=` with the product in the Theme and kind "Date Event"; details saved in Europe/London; `Kōya Izakaya` found by venue search **with its availability badge** and chosen; one invitee (add form then gone); `50-50` shows estimate, override and table, **Rock-Paper-Scissors Challenge hides all three** and shows the RPS notice, saved, still hidden after the server re-render; Send → redirected to `/events/:id` whose badge reads **Sent**, with Theme and venue; the edit form then has no Send and no participant form.
    2. _Meetup Event: a custom share outside the steps is refused on its own row_ — two participants, Custom %, 40/35/30 → Sam's row carries "A share must be one of 10, 20, … 100%." with `aria-invalid`, Alex's and the organizer's rows carry none, "105%" under the table; Sam → 30 → "Cost sharing saved.", no alert, sum 100%.
    3. _my events and the calendar list what the organizer hosts; pages are axe- and CSP-clean_ — hosting list and month grid contain the event; `/events/:id`, `/edit`, `/events/new`, `/events?list=hosting`, `/events/calendar` each one visible h1, **no axe violations** (WCAG 2.1 A/AA, contrast tracked separately as elsewhere) and **no CSP report**.
    4. _a visitor is shown nothing of a draft, and is sent to sign in for its form_ — not-found page; `/edit` → `/login?next=`.
  - **Unit (web)** — `event-form.test.ts` (DST-correct zone conversion and round trip, formatting, `schemeInputs` incl. RPS, float-free money parsing, send readiness incl. Date invitee, month grid, zone-placed calendar days, Google link), `cost-share-form.test.tsx` (schemes rendered verbatim; RPS hides estimate/override/table; live and server row errors land only in the named row; bad total under the table; exact preview amounts), `event-actions.test.ts` (only the scheme's inputs sent; 400 `details.errors` → `shares.<party>`; `denied:plan`; CSRF refusal; publish-then-send with the form's key, no second publish, malformed key refused), `routes.test.ts` (+ event page public, `/events`, `/new`, `/calendar`, `/edit` not).
  - **Unit (contracts, API)** — `event-wire.test.ts` (11: public vs organizer view, list row, strictness, participant, rules, `pctSteps` required, `allocateMinor`, error split, engine-identical preview, Date cap); `event-form-rules.test.ts` (each limit from its key at global scope; admin change visible next read); `negotiation.service.test.ts` (+ `pctSteps` on `setTerms` and `view`).

  **Verification (executed)**

  ```
  $ pnpm -r outdated                  @nestjs/* 12.0.3, vitest + @vitest/coverage-v8 5.0.1 applied;
                                      React Native / Expo group left (pinned by the Expo SDK)
  $ npx turbo run lint typecheck test --continue
                                      Tasks: 33 successful, 33 total · config 67 · contracts 56 files / 1193 · ui 278
                                      · admin 210 · business 7 files / 157 · web 20 files / 251
                                      · api 311 files, 6012 passed | 1 skipped
  $ (apps/api) UPDATE_OPENAPI_SNAPSHOT=1 vitest run test/contract   16 passed (+ GET /events/form-rules)
  $ (apps/api) pnpm build && pnpm db:migrate && pnpm db:seed         no pending migrations; seed ran
  $ (apps/web) next build && serve-standalone                         /events, /events/[eventId], /edit, /calendar, /new,
                                                                      /api/events/[eventId]/calendar.ics built
  $ (apps/web) playwright test e2e/events.spec.ts                     8 passed (Chromium, WebKit)
  $ (apps/web) playwright test feed groups business a11y csp --project=chromium
                                      65 passed (the palette contrast test is test.fail(), reported expected)
  $ (apps/web) playwright test auth account messaging profile search --project=chromium
                                      31 passed, 1 skipped (search's index-dependent test, skipped by design)
  $ prettier --check (every file changed since 16dc9d9)             All matched files use Prettier code style
  $ pnpm audit --audit-level high     4 moderate, no high/critical
  ```

  **Defects found and fixed**
  1. **Send never left the form** (acceptance run): the action's revalidation re-rendered the edit page in `Sent`, which unmounts the Send section, so its client effect could not navigate. Send, create, copy and delete now `redirect()` from the Server Action (recorded in CLAUDE.md).
  2. **"Cost sharing saved." vanished**: the form was keyed on the scheme, so a successful save remounted it. Keyed on the party set.
  3. **A browser would refuse to submit 35%** with `step=10`, so the row error could never be shown; the input takes `step=1` and the form explains the steps.
  4. **My own API test fixtures** lacked `pctSteps` and a mock's second argument (`tsc -p tsconfig.test.json`, which the first local typecheck did not use); fixed before the final turbo run.
  5. `next build` regenerated `apps/web/next-env.d.ts` with double quotes and it was committed; restored.

  **Known and accepted**
  - **The home feed's card menu raises a report-only CSP `style-src-elem` inline report** when opened (P29's Radix dropdown); the event-route sweep uses its own page so it hears only `/events/*`. Not investigated here: no feed or UI-kit code changed.
  - Venue search reads `business_index`, so the spec's SQL-seeded listing is indexed by running the operator's `search:reindex business` in `beforeAll` (about a minute); P51's note on `claim-to-masonry.spec.ts` (index answering `[]` for unindexed rows) is the same property.
  - Form limits are stated at the global scope while some are enforced per region (q309); Date Event invitees are not restricted to matches until P61 (q310); hosts come from friends (q307); the description is an HTML subset, not an editor (q306).
  - Running the API locally still needs `node dist/main.js` without `--import ./dist/telemetry/otel.js` (P51's note).
  - `test:integration` (Testcontainers) was not run: no repository, migration or SQL changed; the one service change (`present()` reads the steps row) is unit-tested.
  - Node is 22.20.0 against an engines range of ≥24.20.0 (pnpm warns); unchanged by this task.

  **Files touched**
  - **Contracts:** `src/event-wire.ts` (new), `src/cost-share.ts`, `src/index.ts`; `test/event-wire.test.ts` (new); `package.json`.
  - **API:** `modules/event/form-rules.controller.ts` (new), `event.module.ts`, `dto/event-response.dto.ts`, `README.md`; `modules/costshare/negotiation/negotiation.service.ts`, `dto/cost-share.dto.ts`, `engine/apportion.ts`, `README.md`; tests `test/modules/event/event-form-rules.test.ts` (new), `test/modules/costshare/negotiation.service.test.ts`, `test/modules/costshare/invitation.test.ts`, `test/contract/openapi-surface.json`; `package.json`.
  - **Web:** `src/app/(consumer)/events/{page,new/page,calendar/page,[eventId]/page,[eventId]/edit/page}.tsx`, `src/app/(consumer)/settings/integrations/[provider]/callback/route.ts` (new), `src/app/api/{venues,products/search,events/[eventId]/calendar.ics}/route.ts` (new), `src/app/api/media/route.ts`, `src/components/events/{event-fields,new-event-form,details-form,venue-picker,theme-picker,participants-form,cost-share-form,organizer-actions,event-page-actions,calendar-controls}.tsx` (new), `src/components/search/search-map.tsx`, `src/actions/event.actions.ts` (new), `src/lib/{event-form,server/events}.ts` (new), `src/lib/routes.ts`, `src/lib/server/business.ts`, `src/app/(consumer)/layout.tsx`, `src/app/(consumer)/groups/[slug]/events/page.tsx`, `messages/{en,es}.json`; `test/unit/{event-form,event-actions}.test.ts`, `test/unit/cost-share-form.test.tsx` (new), `test/unit/routes.test.ts`; `e2e/events.spec.ts` (new), `e2e/support/fixtures.ts`; `package.json`.
  - **Admin, business, config, ui:** `package.json` (vitest 5.0.1).
  - **Docs:** `docs/adr/ADR-060-event-ui.md` (new), `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q305–311, `CLAUDE.md` (server-backed forms over per-entity rules), `Pending_Tasks.md`, `Completed_Tasks.md`.
  - **Root:** `pnpm-lock.yaml`.
