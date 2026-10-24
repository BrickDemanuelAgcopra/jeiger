- [x] TASK-092i · 2026-09-26 · MON-2, MON-5, PLAN-2 · **Value-driver and finance-analytics surfaces** over TASK-092g's
      and 092h's routes (PRD §12 q831, q832). The web "remove ads" prompt is **not built** — `apps/web` has no
      `/ads/serve` slot and no subscription checkout, both TASK-094's (q832, recorded on its line).
  - **`apps/admin` — Analytics ▸ Revenue** gains a _Finance analytics_ section beneath the P89 console, over its own
    `?days=` window (N UTC days ending yesterday, `financeWindowForPreset`): ARPU/ARPPU per currency (an uncountable
    ARPU — a window older than the 32-day active-account sets — is "—" with the reason), cohort LTV for the last six
    UTC months, the linear forecast (below three months a dash and why), remove-ads conversions per placement (a
    `null` rate "—", never 0%) and the advertising CPC/CPM and market split. Every read is parsed with its contracts
    schema and asks `permission.analytics.view`, the node's (q831).
  - **System ▸ Support Console** gains the support queue in the API's `compareSupportQueue` order: tier, the request,
    status + `overdue` (the API's verdict at the server's `now`, printed), "no SLA for this tier" where `due_at` is
    null, a link to the member's dossier, and Take / Return to the queue / Close drawn from
    `SUPPORT_REQUEST_TRANSITIONS` on `permission.support.manage` (a read-only holder is told which permission moves
    it). A move revalidates and redirects with a closed-list `?moved=` outcome, keeping the `?status=` filter.
  - **Subscriptions ▸ Consumables**: boost minutes and multiplier on the create form (both or neither —
    `readBoostTerms`; the bounds and "Spotlight only" are `AdminCreateConsumableSkuSchema`'s), and a Boost column
    (`90 min × 2.5` or "region's terms"). Create-only, as the database freezes the terms.
  - **Early access explained**: an _Early access_ panel on System ▸ Feature Flags (what `{"earlyAccess": true}`
    matches, that no plan grants `early_access` by default, which flags target it, a link to the matrix), and
    `ENTITLEMENT_KEY_NOTES` under the `early_access`, `support.priority` and `ads.free` cells of the entitlement
    matrix.
  - **`apps/web` — `/settings/support`** (linked from Settings): file a request (words held in state and dispatched
    from `onSubmit`, so a refusal keeps them — P88e), the member's list with status and a Priority badge, a deadline
    only where one is configured; with `support_requests` off (asked through `myFlagsOf`) the form is replaced by a
    sentence and the list stays. The 403 `flag` and 409 `too_many_open` refusals are worded; en + es copy.
  - **Two API defects the first caller found.** (1) `POST /me/subscriptions` and `/me/lifetime-purchases` could not
    carry the prompt at all: 092g added `adPromptId` to the contracts schemas and the services, but not to the
    **DTOs** the global pipe applies, so under `forbidNonWhitelisted` any body naming it was a 400, and the
    controllers never passed it on. Both DTOs now declare it (`@Matches` the 22-character id) and both controllers
    forward it. (2) The live walk then found `BillingService.assertConfigured`/`assertNotFrozen` refusals escaping
    `mapSubscriptionError` as a **500** on both routes (a deployment without Stripe, a frozen account); they now go
    through `mapBillingError` (503 / 403).

  **Files.** `apps/admin/src/lib/value-driver-consoles.ts` (new), `lib/entitlement-matrix.ts`,
  `lib/server/{monetization,support}.ts`, `actions/support.actions.ts` (new), `actions/consumables.actions.ts`,
  `components/analytics/finance-analytics-panels.tsx` (new), `components/support/support-move-form.tsx` (new),
  `components/subscriptions/{consumable-forms,entitlement-grid}.tsx`, `app/(admin)/{analytics/revenue,
system/support-console,system/feature-flags,subscriptions/consumables}/page.tsx`;
  `apps/admin/test/unit/{value-driver-consoles.test.ts(new),server-boundary.test.ts}`,
  `apps/admin/e2e/{value-drivers.spec.ts(new),support/fixtures.ts}`; `apps/web/src/lib/server/support.ts` (new),
  `actions/support.actions.ts` (new), `components/settings/support-request-form.tsx` (new),
  `app/(consumer)/settings/{support/page.tsx(new),page.tsx}`, `messages/{en,es}.json`,
  `apps/web/e2e/{support-requests.spec.ts(new),support/fixtures.ts}`; `apps/api/src/modules/commerce/{dto/commerce.dto,
subscriptions/me-subscriptions.controller}.ts`, `apps/api/test/modules/commerce/ad-prompt-checkout.test.ts` (new);
  `docs/JEIGER_PRD.md` (q831, q832), `docs/jeiger-feature-map.md` §39; both task files.

  **Verification.**
  - **Playwright admin** `e2e/value-drivers.spec.ts` — **5/5 on Chromium and 5/5 on WebKit** against a live
    `api-core` (fresh build; 092g/092h's five migrations applied as `jeiger_api` — they had never been applied
    locally — and `db:seed`): a priority request filed 110 minutes after a standard one is first and overdue, the
    standard one reads "no SLA for this tier"; Take → stored `in_progress`, Close → stored `closed` with
    `closed_at`, the closed filter lists it with no control; the Read-only Auditor sees the queue, the permission
    sentence and no button; Analytics ▸ Revenue draws all five panels with their parsed figure lines and no read
    notice, and at `?days=90` "Active accounts: — ·"; a Spotlight pack created with 90 min × 2.5 is stored
    `{"minutes":90,"multiplier":2.5}` and listed so, half a set refused on its field with no row, terms on a
    SuperSwipe refused with no row; the flag manager's panel and its link to `/subscriptions/entitlements`. Admin
    axe sweep over every console screen and CSP sweep green (12, the contrast `test.fail` as before).
  - **Playwright web** `e2e/support-requests.spec.ts` — **3/3 on Chromium and 3/3 on WebKit**: filed from Settings
    → stored `open`, listed "Waiting", the Priority badge exactly when the stored tier is `priority`, axe WCAG 2.1 AA
    clean; with five open, the next filing is refused "…Nothing was sent", the subject and description still in the
    form and no row stored; flag off → form gone, sentence shown, all five still listed. **Mutation check:**
    uncontrolled fields without the `onSubmit` dispatch → the refusal test fails on an emptied subject; restored.
    (Controlled state alone already survives React's reset for text inputs — the first mutation, removing only
    `onSubmit`, still passed, and is why the second was needed.)
  - **Live walk** (curl-equivalent script as Finance/Billing + Customer Support): the five finance reads, the
    support queue and the SKU list each answered 200 and **parsed with their contracts schema**; `POST
/me/subscriptions` carrying `adPromptId` now passes validation (refused `not_sellable` for an unpriced
    placeholder plan, as it should be); `POST /me/lifetime-purchases` answered **500** (defect 2), then **503**
    after the fix; `POST /me/support-requests` with the flag off 403 `flag`.
  - Local-state note: this database's `free`, `free_page` and `organizer_starter` plans carry a `support.priority`
    cell written on 2026-09-08 (no seed writes it), so a fresh local account files as priority; the web spec asserts
    the badge against the stored tier rather than assuming one.
  - Unit: admin **36 files / 581** (value-driver-consoles 20: the window as `[from, to)` ending yesterday, cohort
    months across a year boundary, rates, placement labels both ways, every status's moves swept against
    `SUPPORT_REQUEST_TRANSITIONS`, the filter's closed list, boost terms against the API's schema, notes only on
    catalogued keys; **mutation**: moves not from the table → 2 fail; restored); web **60 / 670**; api
    `ad-prompt-checkout.test.ts` 7 (both DTOs admit and shape-check the id under the global pipe's options, both
    controllers forward it, billing refusals map to 503/403; **mutation**: the committed DTOs → 2 fail; restored);
    api full **473/474 files, 8,815 passed** — the 11 failures are the untracked `claude-md.test.ts`, as at 092g/h.
    The OpenAPI digest is unchanged (it records paths and statuses, not body fields).
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓.
  - No CLAUDE.md edit (the working tree holds the user's own change to it).
