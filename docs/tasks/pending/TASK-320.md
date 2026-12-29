- [ ] TASK-320 · ADS-4 · **Phase 1: Super Admin for advertising.** Per-campaign performance, the list of ad invoices, grant and void a credit with a reason and an audit row, cancel a campaign, and a view of invalid clicks. After TASK-319.
- **Acceptance:**
  - Each action is refused without `permission.ad.manage` and leaves an `admin_audit` row.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the invalid-click view is the campaign's Performance panel (the count per day and placement; individual clicks are not stored); Cancel is for auction campaigns only. **Not built:** a Playwright spec for the credit forms.
- **State (2026-12-29):** code complete (0f443aea), full CI 52426632354 green; live in v0.7.135 (deploy 52429729310, smoke 29/29). On production the two new admin reads answer 401 without a session. **Left:** signed in on admin.jeiger.com, grant a credit to a test advertiser, take it back, read a campaign's Performance panel and cancel a test auction campaign.

Part: Part K
