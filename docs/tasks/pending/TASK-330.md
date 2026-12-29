- [ ] TASK-330 · RST-8 · **Phase 4: no-show and late-cancel fees are charged.** A permitted staff member charges in full, in part or waives, with a reason, inside the configured window; a `transactions` row on its own stream, then a transfer to the venue less the platform fee; the policy shown before the card and in the confirmation. PRD §12 q1518.
- **Acceptance:**
  - Nothing is charged without a person's action, and nothing after the window.
  - The venue receives the amount less the `fee_schedule` fee; a waived fee moves no money.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the window and the platform's rate both ship unset, so no fee can be charged until the owner sets `reservation.fee_charge_rules` and writes a `reservation_fee` row; the charge names the held card, never the guest's default; the venue must have a payable account first; a waiver needs none of those. The guest-facing copy that said "JEIGER will not charge you" was corrected on web and phone. **Not built:** a refund of a charged fee from this screen (the finance desk's refund works on the ledger row), a Playwright spec, and a webhook hook for a pending charge (it is settled on the next read).

Part: Part K

**State (2026-12-29):** built; released in v0.7.139 (commit 4e062561; full CI run 52458430770 green; deploy run 52461867713, smoke 29 of 29). On production `GET /businesses/<id>/reservations/<id>/fee` answers 401 signed out and an unknown route 404. Closed until the owner sets `reservation.fee_charge_rules` and a `reservation_fee` fee row. Not yet checked: a signed-in browser walk, and a real charge (production runs Stripe sandbox keys, q1300).
