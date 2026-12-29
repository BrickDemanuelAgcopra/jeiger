- [ ] TASK-330 · RST-8 · **Phase 4: no-show and late-cancel fees are charged.** A permitted staff member charges in full, in part or waives, with a reason, inside the configured window; a `transactions` row on its own stream, then a transfer to the venue less the platform fee; the policy shown before the card and in the confirmation. PRD §12 q1518.
- **Acceptance:**
  - Nothing is charged without a person's action, and nothing after the window.
  - The venue receives the amount less the `fee_schedule` fee; a waived fee moves no money.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the window and the platform's rate both ship unset, so no fee can be charged until the owner sets `reservation.fee_charge_rules` and writes a `reservation_fee` row; the charge names the held card, never the guest's default; the venue must have a payable account first; a waiver needs none of those. The guest-facing copy that said "JEIGER will not charge you" was corrected on web and phone. **Not built:** a refund of a charged fee from this screen (the finance desk's refund works on the ledger row), a Playwright spec, and a webhook hook for a pending charge (it is settled on the next read).

Part: Part K

**State (2026-12-29):** built; released in v0.7.139 (commit 4e062561; full CI run 52458430770 green; deploy run 52461867713, smoke 29 of 29). On production `GET /businesses/<id>/reservations/<id>/fee` answers 401 signed out and an unknown route 404. Closed until the owner sets `reservation.fee_charge_rules` and a `reservation_fee` fee row. Not yet checked: a signed-in browser walk, and a real charge (production runs Stripe sandbox keys, q1300).

- Built (2026-12-29): refunding a charged fee from the reservations screen, and the venue's share coming
  back with it. Not yet on CI and not released.
  - The payout: `ReservationFeeBillingService.payOut` now uses TASK-340's `PAYEE_RECOVERIES` as the dues
    payout does. It holds back what the venue owes for an earlier lost or refunded charge, and once the
    transfer has gone it says which charge the payout paid (the fee less JEIGER's share). With nothing owed
    it sends what it sent before. A fee paid out before this release has no line and is not recovered from.
  - The refund: `POST /businesses/:id/reservations/:reservationId/fee/refund`, the same permission as the
    charge (`permission.reservation.manage`), a required reason, the whole charge. It goes through the
    finance desk's `RefundService`, so the ledger's refund row, Stripe's refund and the recovery of the
    venue's share happen in one place. Table `reservation_fee_refunds` (migration `1789020420000`) records
    who, when and why; `admin_audit` gets `reservation.fee_refund`.
  - Decided: full refunds only, because how a part refund divides between the venue and JEIGER is undecided
    (PRD §12 q1523); a part-charged fee is refunded for what was charged. A refunded fee stays the
    reservation's one answer and cannot be charged again. No time limit on a venue's refund (the charge
    window bounds deciding, and `billing.refund_window_days` bounds only a buyer's own refund). One refund
    stands per charge; a second press is refused, a failed refund may be asked again, and one whose answer
    never came is asked again on the next read with the same key. A fee whose venue share had not been sent
    yet is refunded and the share is then never sent. JEIGER gives its own share back to the guest; only
    what the venue was sent is taken back from the venue.
  - Not built: a part refund; a refund button for administrators (the finance desk's ledger refund still
    works and has the same effect); a notice to the guest or the venue's team; a Playwright spec. A refund
    Stripe reports as pending is shown as refunded and recovers nothing from the venue, because nothing
    advances it later (TASK-340's open gap). The guest-facing copy on web and phone did not change: it
    promises nothing about refunds.
  - Not yet checked: any test run (tests run on CI), a signed-in browser walk, a real refund.
- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
