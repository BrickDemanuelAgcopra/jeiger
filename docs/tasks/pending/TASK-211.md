- [ ] TASK-211 · RPS-5, PRD §12 q1335 (D1, D2), q1338 · **The RPS loser confirms before paying.** The result no longer confirms the event: the loser, organizer or invitee, gets an animated pop-up asking whether they will pay. Yes → Confirmed, then settlement. No → no charge, the date stays open, and the loser may pick another split (loser / winner 100/0, 90/10, 80/20, 70/30, 60/40 or 50/50) that the winner must confirm. No answer → no charge. The outage 50/50 asks both. `rps_challenge` goes on in prod the day this is live there (D2, the owner flips it). Acceptance:
  - unit: the result no longer confirms; Yes confirms once; No charges nothing; each split step (90/10 … 50/50) and a refused one (40/60, 55/45); the winner's Yes confirms a split, the winner's No returns it to the loser; expiry; the 50/50 needs both; the winner, a stranger or a second answer gets 409.
  - integration: result → Yes → settlement charges once (Stripe test mode); No → no charge; No → 70/30 → the winner's Yes → settlement charges the 70/30 once.
  - Playwright web: product → Date Event → RPS → the loser's pop-up → Yes → Confirmed.
  - Evidence: CI run ids.

  - **Design first (docs only):** feature map §12/§13, PRD RPS-5, §7.1 and q1338, PDD §9.1 and §9.2. Code only after the prod operator's review and the owner's confirmation.
  - **Migration (additive, 17890125xxxxx):** a new table `rps_payment_confirmations` (`id`, `event_id`, `user_id`, `loser_pct`, `answer` NULL | yes | no, `answered_at`; one row per question asked, at most one pending per event and user, enforced by a partial unique index). v0.7.11 ignores it, so it is backward-compatible. After a rollback a pending result is never charged: v0.7.11 does not read the table, and the event only confirms through `rps_resolved`, which nothing fires.
  - **Gate:** the confirm route is answering a result, not starting anything, so it is waived `self-service` in the requires sweep, as playing is.
  - **In flight at deploy:** a game resolved before the deploy stays Confirmed. A game still running resolves under the new code. Prod has no RPS Challenge event (`rps_challenge` has evaluated false since it was seeded).

Part: Part H
