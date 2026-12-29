- [ ] TASK-329 · PLAN-4 · **Phase 3: Super Admin for plans and add-ons.** Screens over the grant and revoke routes that have none, add-ons picked by name in the plan form, and subscribers listed per add-on. After TASK-328.
- **Acceptance:**
  - A grant and a revoke each leave an `admin_audit` row and change what the listing may do.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the subscribers page is a child of Plans (§40 gives it no node); a grant names the account and, for a business plan, optionally one listing, by id; ending a bought subscription stops the entitlement only and says billing is the provider's. Found on the way: the admin subscription response lacked `updatedAt`, which its strict schema requires, so the one read of it would have failed to parse. **Not built:** searching an account by name in the grant form, a Playwright spec.
- **State (2026-12-29):** code complete (3d7d438d), full CI 52451788133 green on 3e04672d; live in v0.7.138 (deploy 52455074461, smoke 29/29). On production `GET /admin/plans/:id/subscribers` answers 401 without a session and the subscribers page redirects to sign-in. **Left:** a signed-in walk on admin.jeiger.com: tick an add-on by name, grant it to a test listing, read the audit row, end it.

Part: Part K
