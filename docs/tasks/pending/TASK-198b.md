- [ ] TASK-198b · PRD §12 q543, q868, q1306 · **Option A: business-plan capabilities resolve from the business being acted on, not `users.user_type`** (owner, 2026-10-26). Closes q543 and q868.
  - Docs first (PDD identity / §6 `can()`).
  - Show the prod operator the design before any code.
  - Any migration must be backward-compatible with the release before it.
  - After TASK-198 and TASK-199b.
  - **Design proposed 2026-10-28: `docs/adr/ADR-176-business-capabilities-resolve-from-the-business.md`** (plan holder on `EntitlementContext`, written by the business and organization subject guards; steps 4 and 6 read the holder for business-audience keys, step 5 stays the caller's; `GET /me/can?businessId=` for scoped members; flag `business_plan_holder` default off; no migration). Awaiting the prod operator's design approval; no code before it.

Part: Part I
