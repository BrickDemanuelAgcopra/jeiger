- [ ] TASK-334 · RST-2 · AIP-1 · PLAN-2 · **Phase 4: quotas and Super Admin settings.** Per-plan quotas for guest texts and receptionist call minutes in the `quotas` table, and settings for TASK-330–TASK-333. After TASK-333.
- **Acceptance:**
  - A listing over its quota is refused with the quota's reason, not an error.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** the call-minutes half is built and pushed; not closed.

- Built: the `receptionist.minutes` quota, checked when a call arrives and spent when it ends, and the
  standing shown on the dashboard's receptionist page.
- A plan meters only once the plan builder gives it a `receptionist.minutes` limit and period. Until
  then nothing changes for any business.
- Not built: a quota for guest texts. Nothing in guest management sends a text today, and there is no
  registered sender (q1340), so there is nothing to count.
- Settings for TASK-330 to TASK-333 are config keys (`reservation.fee_charge_rules`,
  `inbox.automation_rules`, `inbox.automation_sweep_cron`, the two reply-draft prompt keys,
  `inbox.reply_draft_timeout_ms`), edited in the admin config console like every other key. No screen of
  their own was added.
- The quota is counted against the listing owner's account, as every quota is, so an owner with several
  listings shares one count across them.
- Not yet checked: a signed-in browser walk on the deployed site, and a real call.

**Released (2026-12-29):** v0.7.140 (commit 60d6ac0d; full CI run 52462309921 green; deploy run 52465495227, smoke 29 of 29). On production `GET /businesses/<id>/receptionist/minutes` answers 401 signed out, and an unknown route 404.
