- [ ] TASK-324 · PLAN-4 · **Phase 3: a subscription may belong to one listing, and several can be held.** Nullable `business_id` on subscriptions; the entitlement matrix merges a listing's own rows with its owner's account rows; the billing page lists every live plan for the listing and adds or removes each on its own. PRD §12 q1513.
- **Acceptance:**
  - An add-on bought for one listing grants its rights there and nowhere else.
  - Two add-ons on one listing are two subscriptions; cancelling one leaves the other.
  - Subscriptions made before this task behave as before.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K
