- [ ] TASK-338 · PAY-4 · **Phase 6: merchant vouchers — deals and gift certificates.** Tables beside `gifts`, reusing its code, reveal, redemption, expiry, payout and dispute handling; merchant offer with paid amount, face value, promotional end date, quantity cap and fine print; review before sale; fee fixed at purchase; buy for oneself; partial redemption, paid value first; web and phone; merchant and Super Admin screens. PRD §12 q1517.
- **Acceptance:**
  - A partly redeemed voucher keeps its balance; the paid part never expires and the promotional part does.
  - The merchant is paid the redeemed amount less the platform fee, and a refund returns only what is unredeemed.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** built end to end on the API and on the web: the business's offers and counter, the
admin's review, and the buyer's pages. The phone has no voucher screens.

- Built: the rules and arithmetic (property tests), the fee stream and ledger type, the three tables;
  offers on the dashboard's Gifts page and their review on the admin's Money ▸ Gifts page; purchase with
  an on-session payment, activation when the payment is read as succeeded, a rotating code, partial
  redemption at the counter with the merchant's payout per redemption, an administrator's refund of
  unredeemed paid value and a retry for payouts; the "Redeem a voucher" panel on the dashboard.
- Also built: the buyer's pages on the consumer site — a listing's offers at `/biz/<slug>/vouchers` with
  payment, and `/vouchers` with each voucher's balance and its code.
- Not built: the buyer's screens on the phone; disputes on a voucher's charge; a buyer's own refund
  request; admin buttons for refund and payout retry (the routes exist).
- Closed until the owner sets `voucher.rules` and a `voucher_fee` fee row. Production runs Stripe sandbox
  keys (q1300), so no real money can move yet.
- A new offer's currency is typed by the merchant; a listing has no currency of its own.
- A card that fails leaves the voucher cancelled and the buyer starts again; a second card on the same
  payment is not supported.
- Not yet checked: a signed-in browser walk on the deployed site, and a payment in Stripe test mode.

**Released (2026-12-30):** v0.7.142 (commit b053dc10; full CI run 52470356091 green; deploy run 52473977128, smoke 29 of 29). On production `GET /businesses/<id>/vouchers-on-sale` answers 200 with an empty list (vouchers are closed), the offer, purchase, redeem and refund routes answer 401 signed out, and `/vouchers` on the site sends a signed-out visitor to sign in.

**State (2026-12-29, later):** the buyer's screens are on the phone (commit 8184909e).

- Built: what a listing sells at `/biz/<slug>/vouchers`, linked from the listing while something is on
  sale; a person's own vouchers at `/vouchers`, linked from "Gifts sent to you", with what is left on
  each and a button that shows a code for the counter.
- The card stays in the browser, as it does for gifts: Buy opens the site's page for the listing, and
  the wallet reads again when the person comes back.
- Not built on the phone: redeeming a voucher from the business side (the dashboard's panel is web only).
- Not yet checked: on a phone. Needs the next app build.
- Evidence for the phone screens: commits 8184909e and 77d4db10; full CI run 52562375399 green on 77d4db10 (50 jobs; the phone's Jest suite is "Unit tests (native)"). Run 52550969324 on 8184909e was red on one test only, the solid-fill list, which 77d4db10 corrected.
- Built (2026-12-29): redeeming a voucher from the business side on the phone. The gift counter at `/b/<id>/gifts` has a "Redeem a voucher" panel: scan or type the code, Check the code (nothing is redeemed), then an amount and Redeem, as on the dashboard. An amount that is not one, or is more than is left, is refused on the phone before anything is sent; a lost answer drops the balance so the code is checked again. The buyer's wallet now draws the code as a QR as well, so the counter has something to scan. Not yet checked: on a phone.
- Built (2026-12-29): the three leftovers, on the API, the admin console and the consumer site. (1) Money ▸ Gifts has a "Sold vouchers" panel (`GET /admin/vouchers`, four views: refund requests, money owed, held, newest) with Refund, Retry payouts and Approve / Decline buttons. (2) A buyer can ask, on `/vouchers`, for a refund of the paid value they have not spent. Asking refunds nothing: an administrator approves it (the existing refund) or declines it with a reason. Asking is closed until `voucher.rules` states `refundRequestDays`; no window ships. (3) A card dispute on a voucher's charge holds the voucher: no code, no redemption, no refund and no payout retry. Won lifts the hold; lost keeps it for good. Decided: the hold is a column (`vouchers.hold`) and a separate read (`GET /me/vouchers/standing`), not a new status, because the installed phone app reads the status list it was built with; a held voucher is refused with the existing `not_active`. Request-and-approve was chosen because no document says a refund may be automatic (PRD §12 q1522). Not built: the hold and the refund request on the phone's wallet; a notification of the answer (the buyer reads it on the page); filing a disputed voucher with Trust & Safety; any automatic refund; an admin e2e spec for the new panel. Migration `1789020200000-VoucherHoldsAndRefundRequests` (additive). Not yet checked: any test run (CI only), a browser walk, a dispute in Stripe test mode.
- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
