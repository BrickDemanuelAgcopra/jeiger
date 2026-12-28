- [ ] TASK-327 · PAGE-2 · VER-2 · **Phase 3: Verified licence as a paid, expiring right.** Trade, issuing authority, region, number and expiry as fields; the `licenses` key asked on submission; a daily job that clears a lapsed badge only when no newer approval is live and reminds the owner beforehand; document ownership checked; licence details behind the badge. After TASK-326.
- **Acceptance:**
  - A renewed licence keeps its badge when the old row lapses.
  - A badge with no live approval is gone the day after its expiry, with no admin click.
  - A document that belongs to another account is refused.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K
