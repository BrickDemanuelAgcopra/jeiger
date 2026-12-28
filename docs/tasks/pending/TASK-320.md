- [ ] TASK-320 · ADS-4 · **Phase 1: Super Admin for advertising.** Per-campaign performance, the list of ad invoices, grant and void a credit with a reason and an audit row, cancel a campaign, and a view of invalid clicks. After TASK-319.
- **Acceptance:**
  - Each action is refused without `permission.ad.manage` and leaves an `admin_audit` row.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K
