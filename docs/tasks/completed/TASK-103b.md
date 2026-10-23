- [x] TASK-103b · 2026-10-03 · PRD RSVP-5, MON-2 (also AUTH-6, NOT-2) · PDD §4 (`rsvp` as-built note), §13 ("Donations") · feature map §14 row 6, §28 row 4 · ADR-151 (new) · PRD §12 q1035–q1042 (new).
  - **What it is:**
    - **Contracts** (`fundraising.ts`): campaign, donation and pledge machines plus the union log catalogue; **`fundraisingTotals`**, the one definition of raised, remaining, percent, donors, pledged, fee, refunded, charged back and pending (with `publicFundraisingTotals`); `pledgeReminderAt`; strict wire shapes; `FUNDRAISING_ERROR_CODES` folded into `RSVP_ERROR_CODES`; eight `fundraising.*` config keys (`fundraising.amount_limits` unset, q1042); four `events.*` templates; `donation.payment.updated`; the `donation` ledger type (in `SALE_TRANSACTION_TYPES`) and the `donation_fee` stream (`wave: null`, consumer payer).
    - **Commerce:** a new on-session-only `DONATION_BILLING` port (checkout with a payee and fee and no payment method, so the donor confirms a card in Elements; refund Stripe-first through `RefundService`) built on `PlatformChargeService`. `DonationPaymentAnnouncer` is wired into both webhook handlers, and `donation` was added to `claimByMetadata`.
    - **rsvp `fundraising/`:**
      - two migrations: `DonationFeeStream` (the CHECK widening) and `CreateFundraising` (4 tables, CHECKs in the watched form, `UNIQUE (event_id)`, `UNIQUE (transaction_id)`, a partial UNIQUE for one open pledge per person, and an append-only log enforced by trigger);
      - the campaign: set (`@Requires('event.create.fundraising')`, editors, audited, currency locked once anybody has given), close early or at the deadline (pledges expire, payout scheduled), cancel on `event.cancelled` (full refunds, fee included, q1039);
      - donate (fee on top, q1035), pledge, withdraw, the public view and donor list (anonymity dropped in the mapper, q1036), `GET /me/donations`;
      - one idempotent `settle` for every door; the Stripe-first refund with a per-donation hold; one payout per campaign claimed under the campaign lock (q1038);
      - the sweep (`fundraising.sweep_cron`, registered); data rights (withdraw open pledges, then detach); read-only `/admin/donations`.
  - **Verification:**
    - **Acceptance (the totals test):**
      - contracts `fundraising.test.ts` **25/25**, including four fast-check properties: raised equals the collected gifts, order-independence, a refund lowers raised once, and a kept pledge moves from pledged to raised without being counted twice;
      - `fundraising.integration.test.ts` "the totals test": random campaigns (every donation status, erased donors, refunds, chargebacks, pledges; 25 runs, fixed seed) written to the real tables, with **`totalsFor` equal to `fundraisingTotals`** over the rows read back, own-campaign scoping, and the donor page, organizer page and payout transfer agreeing.
    - **Mutation-checked** (copied aside and back): raised counting refunded gifts, the erased-donor `DISTINCT` fallback removed, and expired pledges counted in pledged each turn the totals test red; removing `markPaid`'s transition guard turns both redelivery tests red (unit and integration); a payout ignoring disputes turns its test red.
    - **Webhook idempotency:** `payment_intent.succeeded` delivered three times through announcer → bus → listener → one `paid` transition, one receipt, raised counted once (unit and integration); the `UNIQUE (transaction_id)` refusal is shown (23505).
    - **Unit:** api `fundraising.test.ts` **34/34** (campaign rules, fee on top, fee exemption, decline then honoured late money, pledges, anonymity including the name-lookup arguments, refunds incl. refused and after payout, crashed refund holds, disputes holding the payout, pending-payment wait, stray money after the payout claim, cancelled events incl. a sweep retry, sweep closes, abandonment and reminding once); `fundraising-migration.test.ts` 6/6; commerce `donation-billing.test.ts` 8/8.
    - **Integration:** `fundraising.integration.test.ts` **11/11**; the twelve affected suites run one per process: ads 24, coin-purchases 13, dues 10, gifts 22, lifetime-plans 13, public-api-billing 12, settlements 15, wallet 9, revenue-streams 4, finance-analytics 5, notification 10, fundraising 11 — **148/148**. A first attempt with the files in one vitest process collided on the shared database (`relation "config" already exists`), which was environmental.
    - **Migration:** `db:migrate` on a scratch database applied `DonationFeeStream1789010460000` and `CreateFundraising1789010470000` and created the 4 tables; the database was then dropped.
    - **Sweep** (`VITEST_MAX_WORKERS=6 turbo run test --concurrency=1 --continue --force`): 12/13 green on the first run. api reported **11,707 passed + 1 skipped** with one "Failed to start forks worker" error for `campaign-store-and-controller.test.ts`, the known load symptom; that file re-run alone was 9/9.

      | Package   | Tests |
      | --------- | ----- |
      | config    | 68    |
      | contracts | 3,199 |
      | ui        | 310   |
      | game      | 50    |
      | ui-native | 335   |
      | admin     | 740   |
      | web       | 926   |
      | business  | 697   |
      | mobile    | 578   |

      The OpenAPI digest grew by +186 lines, all of it fundraising routes. The requires sweep, admin-routes, public-routes and route-shadowing tests are green.

    - **Gates:** `turbo run lint typecheck` 23/23 and `pnpm format:check` clean, both at session start and at the end (lint first caught a default `fast-check` import and an `includes` on a constant list).
    - **Not run:** e2e (no surface in this task — 103c/d). `pnpm outdated` was not run this session.
  - **Files:**
    - Contracts: `packages/contracts/src/{fundraising.ts (new), commerce, fees, revenue-streams, revenue-attribution, config-keys, notification-templates, domain-events, rsvp, index}.ts`; tests `test/{fundraising.test.ts (new), config-keys.test.ts, notification-templates.test.ts}`.
    - Commerce: `apps/api/src/modules/commerce/donations/{donation-billing.port, donation-billing.service, donation-payment.announcer}.ts` (new), `webhooks/handlers/{payment-intent, dispute}.handler.ts`, `commerce.module.ts`, `README.md`.
    - rsvp: `apps/api/src/modules/rsvp/fundraising/{fundraising.entity, fundraising.store, donation-settlement.service, fundraising-campaign.service, fundraising-donor.service, fundraising-payout.service, fundraising-notifier.service, fundraising-timers.service, fundraising-listeners, fundraising-views.mapper, fundraising-data-rights.contributor}.ts`, `fundraising.controller.ts`, `admin-donations.controller.ts`, `dto/fundraising.dto.ts` (all new); `rsvp.module.ts`, `rsvp.processor.ts`, `rsvp-errors.ts`, `README.md`.
    - Shared API: `src/migrations/{1789010460000-DonationFeeStream, 1789010470000-CreateFundraising}.ts` (new), `src/modules/notification/seed/rsvp-fundraising-copy.ts` (new), `notification-template-defaults.ts`, `src/infra/database/entity-registry.ts`.
    - API tests:
      - new: `test/modules/rsvp/{fundraising.test.ts, fundraising-migration.test.ts, support/fundraising-harness.ts}`, `test/modules/commerce/donation-billing.test.ts`, `test/integration/fundraising.integration.test.ts`;
      - updated: `admin-routes.e2e`, `requires-sweep.e2e`, `contract/openapi-surface.json`, `quality/check-catalogues.snapshot.json`, `notification/seed-and-dto`, `rsvp/rsvp-jobs-and-admin`, and 19 webhook-handler constructions (seven integration, six commerce unit files).
    - Docs: `docs/{JEIGER_PRD.md, JEIGER_PDD.md, jeiger-feature-map.md, adr/ADR-151-fundraising-campaigns.md (new), adr/README.md}`, `.claude/rules/{api-events-community, api-commerce-ads}.md`, both task files.
