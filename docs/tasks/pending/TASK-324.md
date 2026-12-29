- [ ] TASK-324 · PLAN-4 · **Phase 3: a subscription may belong to one listing, and several can be held.** Nullable `business_id` on subscriptions; the entitlement matrix merges a listing's own rows with its owner's account rows; the billing page lists every live plan for the listing and adds or removes each on its own. PRD §12 q1513.
- **Acceptance:**
  - An add-on bought for one listing grants its rights there and nowhere else.
  - Two add-ons on one listing are two subscriptions; cancelling one leaves the other.
  - Subscriptions made before this task behave as before.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** an add-on is a plan an active business plan names in `addons` (no new plan kind); the buyer is the member pressing the button and any billing member may cancel; an add-on is never changed into another plan. It applies through the plan holder, so only while `business_plan_holder` is on. **Not built:** the phone's billing screen, a Playwright spec, and moving an add-on's payer to another member's card.
- **State (2026-12-29):** code complete (650596be, fix 6514e296), full CI 52447341777 green on 6514e296; live in v0.7.137 (deploy 52450391003, smoke 29/29). Migrations `1789019300000` and `1789019310000` applied. On production `GET /businesses/:id/plan-subscriptions` answers 401 without a session. No plan names an add-on yet, so the panel draws nothing. **Left:** name an add-on in the plan builder, turn `business_plan_holder` on, and walk a purchase on business.jeiger.com (production runs Stripe sandbox keys).

Part: Part K
