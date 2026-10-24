- [x] TASK-103a · 2026-10-02 · PRD RSVP-5, MON-2 (also AUTH-6, NOT-2) · PDD §4 (`rsvp` as-built note), §13 · feature map §14 row 7, §28 row 4 · ADR-150 (new) · PRD §12 q1024–q1034 (new). **TASK-103 split four ways before any code (overflow rule): 103a here; 103b fundraising, 103c clients, 103d consoles stay open.**
  - **What it is:**
    - **Contracts** (`dues.ts`): the plan, member and charge machines and the union log catalogue; `duesPeriodEnd` (calendar months, clamped, day-anchored), `duesRetryAt` (offsets from the due instant, `null` when spent), `duesNextReminderAt`; strict wire shapes; `DUES_ERROR_CODES` folded into `RSVP_ERROR_CODES`; ten `dues.*` config keys (`dues.amount_limits` unset, q1029); seven `events.dues_*` templates; the `dues.payment.updated` event; `permission.group.dues`, which only the Primary Organizer gets (q1027).
    - **Commerce:** a new `DUES_BILLING` port (saved card off-session, default card on-session with a client secret, refund Stripe-first through `RefundService`). It reuses `PlatformChargeService`, which gained an optional `payee` and `useDefaultMethod`; ads and the API are unchanged. `DuesPaymentAnnouncer` is wired into both webhook handlers, and `dues` was added to `claimByMetadata`.
    - **rsvp `dues/`:**
      - one migration with four tables, CHECKs in the watched form, `UNIQUE (dues_id, period_start)`, and an append-only log enforced by trigger;
      - the cycle: renew, attempt, settle, retry, lapse (membership untouched, q1024), remind, disputes, stray-payment refund;
      - join with a trial or a first period charged on-session (q1032); pay by hand, where a lapsed member starts fresh (q1030); cancel (q1031);
      - organizer: plan set or retired (a change applies at the next renewal, the currency is fixed while anyone pays, q1026), waive (the open or next period), refund until paid out (q1025), summary;
      - one payout per paid period, of the dues alone;
      - listeners for payments and leavers; erasure ends the cycle and then detaches;
      - read-only `/admin/dues-charges`;
      - the sweep, plus `ticket.sweep_cron` registered at last (q1034).
    - **Found, not fixed:** P86b ticket refunds never reach Stripe (q1033). They are recorded for scheduling.
  - **Verification:**
    - **Unit (acceptance — renewal/retry):** `apps/api/test/modules/rsvp/dues.test.ts` **34/34** cover:
      - trial end → charge;
      - renewal at the due instant, once under racing doors;
      - the 31st anchor;
      - a price change at the next renewal;
      - decline → retry at +24h → +72h → recovered, with three intents;
      - schedule spent → lapsed, unpaid, no more attempts;
      - pay by hand while past due or after a lapse;
      - pending → settled by the sweep;
      - stray money refunded;
      - waive now or in advance;
      - refund before the payout (fee kept or not) and refused after it;
      - leaver; retire; plan rules.
    - **Other unit tests:** `dues-migration.test.ts` 5/5, commerce `dues-billing.test.ts` 8/8, contracts `dues.test.ts` 17/17.
    - **Mutation-checked** (copied aside and back): an off-by-one in the retry schedule turns 3 tests red; removing the in-flight guard turns 1 red (that test was added after the first mutation survived).
    - **Integration:** `dues.integration.test.ts` **10/10** over every migration. It covers the real ledger and fee resolver; the webhook → `dues.payment.updated` → listener path; decline and recovery with one `transactions` row per attempt on `dues_fee` with the organizer as payee; lapse; two racing renewals giving one charge; a Stripe-first refund, then a payout of 1000 (not 1040); erasure; the CHECKs (23514/23505); and the trigger (0A000). The first run lost one test to `ECONNRESET` while the eight store containers were still booting; the re-runs were clean. The ten affected suites (dues, ads, coin-purchases, gifts, lifetime-plans, public-api-billing, settlements, wallet, tickets, rsvp) **10/10 files, 154/154 tests**.
    - **Migration:** `db:migrate` on a scratch database applied `CreateMemberDues1789010450000`, creating the 4 tables and 18 enabled template rows; the database was then dropped.
    - **Sweep** (`VITEST_MAX_WORKERS=6 turbo run test --concurrency=1 --continue`): **13/13 green**:

      | Package   | Tests               |
      | --------- | ------------------- |
      | config    | 68                  |
      | contracts | 3,174               |
      | api       | 11,661 (+1 skipped) |
      | game      | 50                  |
      | ui        | 310                 |
      | ui-native | 335                 |
      | admin     | 740                 |
      | web       | 926                 |
      | business  | 697                 |
      | mobile    | 578                 |

      The OpenAPI digest grew by +192 lines, all of it dues routes.

    - **Gates:** `turbo run lint typecheck` 23/23 and `pnpm format:check` clean, both at session start and at the end.
    - **`pnpm outdated`:** took nestjs-pino 5.3.1, pino 10.4.0, @aws-sdk/client-s3 and s3-request-presigner 3.1146.0, @google/genai 2.27.0. The recorded holds (swc, rrule-temporal, socket.io, jsdom, oxlint, stripe 23, expo-iap) and the Expo/React Native group are unchanged.
    - **Not run:** e2e (no surface in this task — 103c/d).
    - **Local state:** the eight `jeiger-local-*` stores were started (they were stopped); k3s stays stopped.
  - **Files:**
    - Contracts: `packages/contracts/src/{dues.ts (new), config-keys, notification-templates, domain-events, rbac, rsvp, index}.ts`; tests `test/{dues.test.ts (new), config-keys.test.ts, notification-templates.test.ts}`.
    - Commerce: `apps/api/src/modules/commerce/dues/{dues-billing.port, dues-billing.service, dues-payment.announcer}.ts` (new), `ad-billing/{platform-charge, ad-billing}.service.ts`, `api-billing/api-billing.service.ts`, `webhooks/handlers/{payment-intent, dispute}.handler.ts`, `commerce.module.ts`, `README.md`.
    - rsvp: `apps/api/src/modules/rsvp/dues/{dues.entity, dues.store, dues-cycle.service, dues-member.service, dues-organizer.service, dues-payout.service, dues-notifier.service, dues-timers.service, dues-listeners, dues-views.mapper, dues-data-rights.contributor}.ts`, `dues.controller.ts`, `admin-dues.controller.ts`, `dto/dues.dto.ts` (all new); `rsvp.module.ts`, `rsvp.processor.ts`, `rsvp-errors.ts`, `README.md`.
    - Shared API: `src/migrations/1789010450000-CreateMemberDues.ts` (new), `src/modules/notification/seed/rsvp-dues-copy.ts` (new), `notification-template-defaults.ts`, `src/infra/database/entity-registry.ts`; `apps/api/package.json`, `pnpm-lock.yaml`.
    - API tests:
      - new: `test/modules/rsvp/{dues.test.ts, dues-migration.test.ts, support/dues-harness.ts}`, `test/modules/commerce/dues-billing.test.ts`, `test/integration/dues.integration.test.ts`;
      - updated: `admin-routes.e2e`, `requires-sweep.e2e`, `contract/openapi-surface.json`, `quality/check-catalogues.snapshot.json`, `notification/seed-and-dto`, `rsvp/rsvp-jobs-and-admin`, and seven integration plus six commerce unit tests (the new handler parameter).
    - Docs: `docs/{JEIGER_PRD.md, JEIGER_PDD.md, jeiger-feature-map.md, adr/ADR-150-membership-dues.md (new), adr/README.md}`, `.claude/rules/{api-events-community, api-commerce-ads}.md`, both task files.
