- [ ] TASK-339 · MON-6 · **Phase 6: tracked click-outs and partner commissions earned.** Ordering and booking links through a logged redirect marked as a paid link; outbound partners with a rate, an attribution window and a validation period; conversions imported and moved pending → approved → reversed; a reconciliation screen; referrals shown to the business and to Super Admin. After TASK-338. PRD §12 q1519.
- **Acceptance:**
  - A click-out is recorded once and the visitor still reaches the link.
  - A conversion reported after the attribution window earns nothing.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** the part that was missing is built and pushed; not closed.

- Already there before this task: an Order tap writes a referral, a partner's reported order inside the
  attribution window (`ordering.attribution_window_hours`) becomes a pending commission, and an admin
  records the partner's statement, which settles or rejects it (Monetization ▸ Ordering statements).
- Built now: booking links (an appointment link, a venue's own booking site) are counted when a visitor
  follows them, once per tap, naming nobody. The business sees the counts on its Analytics page and an
  administrator sees platform totals beside the ordering statements.
- Decided while building: the API records and never redirects, so the visitor always reaches the link
  and there is no redirect to abuse. No "approved after N days" state was added: a partner's statement is
  the approval.
- Not built: a "paid link" mark (nothing is a paid link today; see PRD §12 q1519), a list of a
  business's ordering referrals and reported orders, and the click-out count on the phone's booking link.
- Not yet checked: a browser walk on the deployed site.

**Released (2026-12-30):** v0.7.143 (commit 54c623b3; full CI run 52473913694 green; deploy run 52477375235, smoke 29 of 29). On production `POST /businesses/<id>/click-outs` with an invalid body answers 400 (nothing was written), and the two summaries answer 401 signed out.

**State (2026-12-29, later):** the phone now counts its two booking links too (commit 8184909e): "Book on
their site" on a listing's Book screen and a venue's own booking site on an event. One count per link
per visit to the screen, no session sent, and the link opens whether or not the count is written. Not
yet checked: on a phone. Needs the next app build.

- Evidence for the phone screens: commits 8184909e and 77d4db10; full CI run 52562375399 green on 77d4db10 (50 jobs; the phone's Jest suite is "Unit tests (native)"). Run 52550969324 on 8184909e was red on one test only, the solid-fill list, which 77d4db10 corrected.

- Built (2026-12-29): the lists. A business sees its Order taps, the orders providers reported from them
  (pending, approved, rejected or reversed) and the booking links visitors followed, on Analytics ▸
  Referrals and reported orders, linked from the click-out counts. An administrator sees the same rows for
  every listing or one, with each order's commission, on Partnerships/Affiliates ▸ Ordering referrals,
  linked from Ordering statements. Six read routes, no migration. Decided: the business's routes ask
  `permission.business.analytics` (the key of the page they hang off); the business is not shown the
  commission, which is what the provider owes JEIGER; the lists show the newest 50 with the count of all,
  with no paging; nobody is named because nothing stores who. Not built: the "paid link" mark (PRD §12
  q1519), paging past the newest rows, and these lists on the phone. Not yet run: its tests (CI only), and
  no browser walk.
- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
