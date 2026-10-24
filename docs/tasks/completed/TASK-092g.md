- [x] TASK-092g · 2026-09-26 · MON-2, PLAN-2 · **Value drivers — API** (ADR-126, PRD §12 q818–q825). Its consoles, the
      web "remove ads" prompt and the support form are split to **TASK-092i** (overflow rule; q816).
  - **Pay-to-remove-ads conversion** (feature map §39): a serve that drew units for a signed-in viewer mints a prompt
    id (`AdUpgradePromptService`, `ads_free_upsell` flag, `ads.upgrade_prompt_hours` = 24, q818) — 128 bits naming a
    Redis record of the account, placement and instant — returned by `/ads/serve` as `upgradePrompt` (q819).
    `POST /me/subscriptions` and `/me/lifetime-purchases` take `adPromptId`; `SubscriptionAttributionService` claims it
    through the new `AD_UPGRADE_PROMPTS` port and keeps it only when it is the buyer's **and** the plan grants
    `ads.free` (`PLAN_IN_FORCE.grantsFeature`, new) — ignored, never refused. `subscription_attributions` (new) keeps
    the checkout's surface (dropped before) and the prompt; the invoice webhook writes both onto the **first** charge's
    ledger row (`billing_reason: subscription_create`), renewals stay `system`; a lifetime sale carries the prompt on
    its sale row. `GET /admin/finance/ad-free-conversions` divides upgrades by impressions per placement (`null` rate
    where nothing was served, q825).
  - **Support-tier routing**: `support_requests` (trust) — `POST|GET /me/support-requests` (waived `universal`,
    `support_requests` flag asked in the service), tier frozen at filing from `can(support.priority)` (a throw files
    standard), `due_at` from `support.response_sla_hours` (region, **unset**, q820), at most
    `support.open_requests_max` (5, q821) open under a per-account advisory lock; `GET /admin/support/requests`
    (`permission.user.read`) in `compareSupportQueue` order (contracts, property-tested) with `overdue` at the
    server's `now`; `POST …/:requestId/status` along `SUPPORT_REQUEST_TRANSITIONS`, audited, on the new
    `permission.support.manage` (Customer Support); erased and exported through `DataRightsRegistry`.
  - **Early-access flags**: feature key `early_access` (no plan holds it, q822) and flag targeting `earlyAccess: true`,
    answered lazily through `EarlyAccessRegistry` (flags) filled by `EarlyAccessContributor` (entitlement) — asked only
    for a flag that names it, once per `evaluateAll`; absent or throwing is "no".
  - **Boost SKUs**: `consumable_skus.boost_json` (Spotlight only, frozen by trigger); the wallet receipt carries the
    spent lot's terms (through `sku_id`); Spotlight runs a pack credit on them (`unconfigured` now decided after the
    spend, the credit handed back); `dating_spotlights.multiplier` and a per-candidate multiplier in
    `rankCandidates`. Ad promotion packages unchanged (q823).

  **Files.** `packages/contracts/src/{value-drivers(new),ad-tracking,ads,commerce,lifetime-plans,wallet,dating,
feature-keys,flag-keys,flags,config-keys,rbac,index}.ts`, `packages/contracts/test/{value-drivers(new),
dating-consumables,feature-keys,flag-keys,flags}.test.ts`; `apps/api/src/migrations/{1789008900000-SubscriptionAttribution,
1789008910000-ConsumableBoostTerms,1789008920000-CreateSupportRequests,1789008930000-SpotlightMultiplier}.ts` (new);
  `apps/api/src/modules/ads/{ads.constants,ads.controller,ads.module}.ts`, `ads/serving/{ad-server.service,
sponsored-units.port}.ts`, `ads/serving/upgrade-prompts.{port,service}.ts` (new);
  `apps/api/src/modules/commerce/{commerce.module,dto/admin-commerce.dto,finance/admin-finance.controller}.ts`,
  `commerce/subscriptions/{subscription-attribution.service(new),subscription.service,lifetime-purchase.service}.ts`,
  `commerce/webhooks/handlers/invoice.handler.ts`, `commerce/wallet/{admin-consumables.controller,
consumable-catalog.service,wallet.dto,wallet.port,wallet.service,wallet.store}.ts`;
  `apps/api/src/modules/dating/{candidates/candidate-engine.service,consumables/dating-consumables.store,
consumables/spotlight.service}.ts`; `apps/api/src/modules/entitlement/{entitlement.module,can/early-access.contributor(new),
matrix/entitlement-matrix.service,subscriptions/plan-in-force.port,subscriptions/plan-in-force.service}.ts`;
  `apps/api/src/modules/flags/{early-access.registry(new),flag-evaluator,flags.module,flags.service}.ts`;
  `apps/api/src/modules/trust/{trust.module,support/support-requests.controller(new),support/support-requests.service(new)}.ts`;
  tests: `apps/api/test/integration/value-drivers.integration.test.ts` (new), six hand-listed suites given the new
  migrations (wallet, store-billing, dating ×4), `flags`/`ads` integration, unit `ad-server`, `flags.service`,
  `webhooks`, `wallet.service`, `spotlight-discover`, `money-consoles` and fakes; the `admin-routes`/`requires-sweep`
  sweeps, `check-catalogues.snapshot.json`, `openapi-surface.json`; `docs/adr/{ADR-126-value-drivers.md(new),README.md}`,
  `docs/JEIGER_PRD.md` (q818–q825), `docs/JEIGER_PDD.md` (§5.2, §21), `docs/jeiger-feature-map.md` §39; both task files.

  **Verification.**
  - **Acceptance** — `value-drivers.integration.test.ts` (12, every migration applied): a prompt minted for Alice's
    masonry serve, carried into her ad-free subscription, is recorded beside it and written onto the first charge
    (`surface home_masonry`, `ad_prompt_id`, `ad_placement`) while the renewal is `system` with neither; Bob's checkout
    carrying Alice's prompt and Carol's upgrade to a plan that still shows ads attribute nothing; the report gives
    masonry 200 impressions / 1 conversion / rate 0.005 / USD 1,000 and search a measured 0. The priority request
    filed an hour later is first in the queue, overdue at 14:00 against its 4 h; transitions audited, closed is
    final, the sixth open request refused, the flag refusal, erasure through the registry; CHECKs refuse a half
    prompt, an uncatalogued placement or tier, boost terms on a non-Spotlight, a multiplier of 1, and any edit of terms.
  - **Mutation checks**: the queue sorted without `compareSupportQueue` → the priority test fails; attribution without
    the `ads.free` plan check → Carol's test fails; both restored.
  - Integration also green: wallet, store-billing, dating-candidates/-consumables/-matches/-swipes, flags, commerce
    (8 files, 137) and ads, organizer-pricing, lifetime-plans, price-books (4 files, 56).
  - Unit: contracts 124 files / 2,635; api 471/472 files, 8,804 passed — the 11 failures are the untracked
    `claude-md.test.ts`, as at 092c/d/f; admin 35 / 560; web 59 / 662. Boot sweeps (`admin-routes`,
    `requires-sweep`, `route-shadowing`, `public-routes`, `composition-roots`, `bootstrap`, contract) green; the
    OpenAPI digest regenerated and read (five new operations; filing documented 201).
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓.
  - No live `api-core` walk this task; the routes are covered by the boot sweeps and the integration suite.
