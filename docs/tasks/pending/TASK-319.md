- [ ] TASK-319 · ADS-4 · **Phase 1: ad policy.** Structured rejection reasons and a restricted-category list in config; the advertiser sees the reason. After TASK-318.
- **Acceptance:**
  - A campaign whose subject is in a restricted category cannot be submitted.
  - A rejection carries a reason code and the advertiser reads its wording.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the reason is kept off the `AdCampaign` shape, which the installed phone app parses strictly; restricted categories are checked at submission of an auction campaign and ship empty. **Not built:** the same check when a promotion is bought, and an automated text check of the creative.
- **State (2026-12-29):** code complete (1fe3005a), full CI 52429738515 green; live in v0.7.136 (deploy 52437362652, smoke 29/29; migration `1789019000000` applied). On production the advertiser's review read answers 401 without a session. **Left:** reject a test campaign with a rule on admin.jeiger.com and read the rule on the advertiser's campaign page; the restricted list is the owner's to fill.
- **Built (2026-12-29):** the restricted-category check now also runs when a business buys a promotion (`PromotionService.purchase`), through one function shared with the auction's submission (`apps/api/src/modules/ads/campaigns/ad-policy.ts`): same list (`ads.restricted_category_ids`), same reason (`restricted_category`, 403), worded by the dashboard's existing `ads.errors` entry. It refuses before the campaign row is written or a card is asked. **Decided:** an organizer's own Event Boost (`purchaseAsOrganizer`) is not asked, because the buyer is a person with no listing and no document says a venue's category refuses somebody else's boost. **Not built:** that organizer case, and the automated text check of the creative. Unit test added (`promotion.service.test.ts`), not run locally.

Part: Part K

- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
