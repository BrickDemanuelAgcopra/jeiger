- [ ] TASK-211 · RPS-5, PRD §12 q1335 (D1, D2), q1338 · **The RPS result needs the loser's confirmation.** The result proposes the shares (loser 100 / winner 0, or 50/50 on the outage fallback) and no longer confirms the event. The loser confirms (event Confirmed, then settlement), counters (existing rounds) or declines (no charge); an unanswered result expires under `event.invite_expiry_hours`. `rps_challenge` goes on in prod the day this is live there (D2, owner flips it). Acceptance:
  - unit tests for every new transition: accept, counter to max rounds, decline, expiry, the 50/50 fallback, and a forged client "accept" for the wrong user refused;
  - integration: game resolves → proposal → accept → settlement charges once (Stripe test mode, idempotent); decline → no charge;
  - Playwright web: product → Date Event → RPS → loser confirms → Confirmed.
  - Evidence: CI run ids.

  - **Design first (docs only, this commit):** feature map §12/§13, PRD RPS-5 and §7.1, PDD §8.1, §9.1, §9.2, §6, PRD §12 q1338. Code is written only after the prod operator reviews the design and the owner confirms it.
  - **Migration (additive, 17890125xxxxx):** `event_cost_shares.result_origin` (`rps_result` | `rps_fallback`, NULL) and `awaiting_organizer_confirm` (boolean, default false). It is backward-compatible with v0.7.11, which ignores both. A rollback leaves a pending result unconfirmed. v0.7.11 never charges it without the invitee's approval, and expires it if nobody answers.
  - **In-flight games at deploy:** a game resolved before the deploy stays as it was (Confirmed). A game still running resolves under the new code. In prod, `rps_challenge` has been off since it was seeded (flags evaluate: false), so prod holds no RPS Challenge event; staging may, and those follow the rule above.

Part: Part H
