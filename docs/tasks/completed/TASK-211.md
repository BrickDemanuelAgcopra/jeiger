- [x] TASK-211 · 2026-10-28 · RPS-5 · PRD §12 q1335 (D1, D2), q1338 · **The RPS loser confirms before paying.** A decided game no longer confirms the event: it proposes loser 100 / winner 0 and asks the loser, organizer or invitee, in an animated pop-up. Yes → `rps_resolved` → Confirmed → settlement, as before. No → no charge; the date stays open, the loser picks another split (100/0 … 50/50) and the winner confirms it; the winner's No hands the choice back. The loser may instead Cancel the date: no charge, both notified. No answer → the existing invite expiry, re-armed from the result, and no charge. The outage 50/50 asks both and confirms when both say yes. `rps_challenge` goes on in prod the day this is live there (D2, the owner flips it).

## Design

Design 1736fb21, owner-confirmed to the prod operator on 2026-10-28, with the operator's amendments a–h folded into the feature map §13, PRD RPS-5, §7.1 and q1338, and PDD §9.1 and §9.2. The counter-proposal engine is not used. One additive table and four routes are added. Settlement, `decidedByRps`, the `commission_rps` stream and the dispute detector are unchanged, because a Yes fires the same `rps_resolved` a result used to.

## Code (API)

**Schema:**

- `1789012580000-CreateRpsPaymentConfirmations` (additive): `rps_payment_confirmations`, one row per question asked.
  - Columns: who was asked, `kind` (result / split / fallback), `loser_user_id`, `loser_pct`, `answer` (yes / no / cancel) and the times.
  - Constraints: CHECKs from the catalogues (snapshot updated); an answer has a time; 50–100; a loser unless it is the fallback.
  - A partial unique index allows one open question per event and person.
- `1789012590000-RpsConfirmationCopy`: `new.rps_result` and `new.rps_fallback` stop saying the event is confirmed. The seeder's own rows only; the variables are unchanged.

**Contracts:** `rps-payment.ts`: the kinds, answers and stages, `rpsLoserSplitSteps` (from `costshare.pct_steps` ≥ 50, so no new key), and the view and request schemas.

**Cost share:**

- `RpsBindingProvider`:
  - `bindResult` and `fallBackToFiftyFifty` write the proposed shares, ask (`askPayment`), and re-arm `invite_expires_at` from now (`event.invite_expiry_hours`). They no longer move the event.
  - `confirm` fires `rps_resolved`; `writeSplit` writes a picked split; `scheduleAnswerExpiry` uses the existing invite-expiry job.
  - Idempotency is unchanged: the rewritten scheme is the marker.
- `RpsPaymentService` takes the answers under the event row lock:
  - `view`, `confirm` (Yes/No), `split` (the loser, after a No), `cancel` (the loser).
  - The winner, a stranger and a second answer get 409; a split outside the steps gets 400.
  - Notices go out as `new.event_decision` through `ProposalNotifier.rpsPayment`.
- `RpsPaymentController`:
  - `GET /events/:eventId/rps/payment`;
  - `POST …/rps/confirm`, `…/rps/split` and `…/rps/cancel`, each with `@RequiresIdempotencyKey()` and `@GameThrottle()`.
- The requires sweep waives all three POSTs as `universal`, the reason it gives `GamesController`.
- `CostShareDataRightsContributor`: erasure removes the person's questions; the export gains `rpsPaymentAnswers`.

**Event:**

- `EVENT_GAME_CANCEL` / `EventGameCancelProvider` → `EventService.cancelAsGameLoser`: the existing cancel without the edit check (cost share proved who was asked).
- It keeps the cutoff, `status = cancelled`, the cancel audit row naming the loser, and `event.cancelled`, which cost share already answers with `organizer_cancel`. No new event state.
- Cost share checks the asker under its own lock, which is released before the event module cancels, so the loser's Yes can land in between. `cancelAsGameLoser` therefore re-reads the event under `FOR UPDATE` (the lock every negotiation move takes) inside its own transaction and refuses (`not_cancellable` → 409) unless it is still `PartiallyAccepted` and published. A Yes that lands first wins: Confirmed, and nothing is cancelled (the prod operator's review of 9c51f504).

**Game:**

- `GameService` schedules the question's expiry after commit, and announces nothing until a Yes.
- `outcomeTextFor` copy: the loser is asked, and the winner is told the other person decides.

## Code (web)

See the PR description: the pop-up component, where it is mounted, and the en/es strings.

## Copy

Owner-approved through the prod operator on 2026-10-28, with one change: the result sheet's headline is "You lost the match." / "{opponent} lost the match." instead of "The bill's on you." / "The bill's on {opponent}." (`packages/ui` and `packages/ui-native`, their tests, and the web e2e that assert it). Every other string in PR #181's description stands.

## Tests

- **Unit:**
  - `rps-payment.service.test.ts` covers every transition:
    - the result's Yes / No;
    - the organizer losing;
    - forged answers (the winner, a stranger, a second answer → 409);
    - the splits 70 and 60, and refused ones (40, 55, 101);
    - the winner's Yes and No;
    - Cancel the date from the result and from the picker, refused for the winner and a stranger, a second cancel, and past the cutoff;
    - Yes first, then Cancel (409), and a Yes landing between Cancel's check and the event's cancel (409, still Confirmed);
    - the 50/50 needing both, and one No ending it;
    - an expired event.
  - `rps-binding.test.ts` is rewritten: it proposes and asks, no `rps_resolved`, `confirm`, `writeSplit` 90/70/50, the fallback asks both, and idempotency.
  - Also: `event-lifecycle.test.ts` (the loser's cancel takes the row lock, and a Confirmed date is not cancelled); game fakes and tests (expiry scheduled, nothing announced); `game-events.test.ts`; the data-rights export; contracts `rps-payment.test.ts`.
- **Integration:**
  - `rps-challenge.integration.test.ts`: PRD §7.1 steps 1–6, where the result waits and a forged Yes from the winner gets 409. The loser's Yes confirms it, a second Yes gets 409, and `event.confirmed` (settlement's only trigger) is published once.
  - `rps-challenge.integration.test.ts`, against the event module's real cancel: Cancel the date → cancelled by the loser, no `event.confirmed`; and the loser's Yes committing between Cancel's check and the cancel → Cancel 409, the event published and Confirmed, `event.confirmed` once, the answer `yes`.
  - `rps.integration.test.ts`: the timer-decided result waits and the organizer-loser's Yes confirms it; the outage 50/50 confirms on the second Yes; the sweep proposes rather than confirms.
- **Snapshots:** OpenAPI surface (the four routes) and the CHECK catalogues.
- Evidence: the PR's CI run id. Locally only lint, typecheck and format (owner, 2026-10-25).

## Not in this task

- The phone's pop-up is TASK-211b.
- The pop-up copy (en + es) and the notice sentences are public wording: the owner approves them through the prod operator before the merge (amendment g).
- The charge itself is settlement's, unchanged, and starts only from `event.confirmed`. This task proves that a Yes publishes it once and that a No, a cancel or silence never publishes it. A Stripe test-mode charge is not re-driven from a game here.

Part: Part H
