- [x] TASK-090d · 2026-09-26 · PRD CMS-1, NOT-1 · Feature map §35 row 6, §32, §40 (Notifications ▸ Campaigns) ·
      Platform email and push campaigns — API. Blocked on PRD §12 q731 until the product owner decided (2026-09-26):
      a `marketing` family, **explicit opt-in everywhere**; every consenting account in a **country or city**;
      email to accounts **for this family only** (q247 stays open elsewhere). Split: the composer and consumer
      wording are TASK-090e.

  **Built.** Contracts: `marketing` in `NOTIFICATION_CATEGORIES`, `NOTIFICATION_OPT_IN_CATEGORIES`,
  `notificationPreferenceAllows` (asked by `PreferencesService.allows` at dispatch — `marketingOptIn` had never
  been read by any send path since P09), `marketing.campaign` template (email/push/inbox, no SMS),
  `marketing-campaigns.ts` (audience, request, views, rules, `marketingFanoutKey`), flag `marketing_campaigns`
  (off), config `marketing.campaign_limit` (1/place/24 h, q740) and `marketing.page_size`,
  `permission.campaign.send` (q741). API: identity `ACCOUNT_CONTACTS` (verified + active only, one caller);
  profile `PLACE_RESIDENTS` (walks each home up the tree; a filter, never a list); `modules/notification/
campaigns` (store, service, `/admin/campaigns` rules/audience/list/detail/send with `@RequiresIdempotencyKey`,
  `marketing` queue + `CampaignJobsModule` in `api-worker` only, erasure detaches the sender); migrations
  widening both category CHECKs into the watched `${list(X)}` form + `marketing_campaigns` /
  `marketing_campaign_pages`, and the template copy; Helm `api-worker` claims `marketing`; web/mobile family
  labels. ADR-117, PRD §12 q740–q742 (+ q731 decided, q247 note), feature map, module README, CLAUDE.md.

  **Verification.**
  - Contracts 2478 green, incl. a sweep of the consent rule over every family × channel × toggle × consent ×
    transactional against a written-out reference.
  - API unit: `campaigns.test.ts` 10/10 (switch asked for the place's country, SMS/unknown place refused per field,
    empty audience, per-place window with `resetsAt`, fan-out keeps only consenting accounts in the place,
    verified address only when emailing, redelivery counted once and re-triggered under the same key) —
    **mutation-checked** (dropping the place filter fails it); `account-contacts.test.ts` 2/2; sweeps
    (admin-routes, requires, route-shadowing, composition-roots, check-catalogues with its snapshot, OpenAPI
    digest regenerated) green. Whole api unit project: 459/460 files, the one failure the untracked
    `claude-md.test.ts` from the in-progress `.claude/rules` split.
  - Integration `campaigns.integration.test.ts` 6/6 on PostgreSQL (widened CHECKs, consent keyset, place walk,
    page-once CTE, finished ⇔ completed_at, erasure detach, dispatch consent) incl. **five overlapping sends →
    one campaign**, mutation-checked (without the place lock: five). Full `test:integration`: 68/69 files, 1162
    passed; the one failure (`services` "refuses a quote row…", the recorded clock-skew flake) **passes alone**
    10/10 and touches nothing changed here.
  - **Live, `api-core` + `api-worker` + `notification-worker`**: flag off → 403 `flag`; preview Toronto 1 / GB 1
    (counts only); send 201; second send to the place 429 with `resetsAt`; SMS and a missing Idempotency-Key 400;
    a consumer 403. The campaign row ended `sent`, 1 addressed, 1 page, audited. **Only** the opted-in Toronto
    account got the inbox item and the email (Mailpit, at its verified address, with footer, unsubscribe link
    and one-click `List-Unsubscribe`); the Toronto account that never opted in and the London one got nothing.
    Following the unsubscribe withdrew marketing consent (`marketing_opt_in = false`). The walk's accounts, the
    flag (back to off) and the MFA relaxation were removed afterwards.
  - `pnpm lint`, `pnpm typecheck`, `pnpm format:check` green; every other package's tests green.
