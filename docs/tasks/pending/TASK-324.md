- [ ] TASK-324 · PLAN-4 · **Phase 3: a subscription may belong to one listing, and several can be held.** Nullable `business_id` on subscriptions; the entitlement matrix merges a listing's own rows with its owner's account rows; the billing page lists every live plan for the listing and adds or removes each on its own. PRD §12 q1513.
- **Acceptance:**
  - An add-on bought for one listing grants its rights there and nowhere else.
  - Two add-ons on one listing are two subscriptions; cancelling one leaves the other.
  - Subscriptions made before this task behave as before.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** an add-on is a plan an active business plan names in `addons` (no new plan kind); the buyer is the member pressing the button and any billing member may cancel; an add-on is never changed into another plan. It applies through the plan holder, so only while `business_plan_holder` is on. **Not built:** the phone's billing screen, a Playwright spec, and moving an add-on's payer to another member's card.

Part: Part K
