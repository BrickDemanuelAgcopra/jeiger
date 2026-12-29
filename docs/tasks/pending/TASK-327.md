- [ ] TASK-327 · PAGE-2 · VER-2 · **Phase 3: Verified licence as a paid, expiring right.** Trade, issuing authority, region, number and expiry as fields; the `licenses` key asked on submission; a daily job that clears a lapsed badge only when no newer approval is live and reminds the owner beforehand; document ownership checked; licence details behind the badge. After TASK-326.
- **Acceptance:**
  - A renewed licence keeps its badge when the old row lapses.
  - A badge with no live approval is gone the day after its expiry, with no admin click.
  - A document that belongs to another account is refused.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the fields are optional in the API and required by the dashboard form (a reviewer can still set the expiry at the decision, and older clients keep working); the paywall is a switch that ships off, because no plan grants `licenses` yet and turning it on then would close the badge to everybody; the sweep rides the existing daily permit job. **Not built:** taking the badge away when the add-on is cancelled (only expiry removes it), the phone's licence details (TASK-328), a Playwright spec.
- **State (2026-12-29):** code complete (7f872e14), full CI 52451788133 green on 3e04672d; live in v0.7.138 (deploy 52455074461, smoke 29/29). Migrations `1789019400000` and `1789019410000` applied. On production `GET /businesses/:id/licence` answers `{"licence":null}` for a listing with no badge, and the admin licence read answers 401 without a session. The two expiry notices have no copy yet, so nothing is sent until an administrator writes it. **Left:** submit a licence with its fields on business.jeiger.com, approve it on admin.jeiger.com and read the details on the listing.

Part: Part K
