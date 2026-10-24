- [x] TASK-061 · 2026-09-17 · PRD RPS-1, CS-2 (touching RPS-2, CS-4, CS-7) · PRD §7.1 steps 1–6 · PDD §9.1, §19, §21 (`date_event.require_match`) · Feature map §13 · files listed below · api unit **332 files, 6,332 passed + 1 skipped**; api integration **whole suite 40 files, 747 passed + 6 skipped, 1 failed** (`trust` lapse timing, passed 19/19 on its own re-run, not touched here); the new `rps-challenge.integration.test.ts` **5/5** against real PostgreSQL + Redis + Cassandra (re-run after the last change with `rps.integration` 9/9); `turbo run lint typecheck test --continue` **32/33** (the one failure is `@jeiger/ui-native` `Select` hitting Jest's 5 s timeout under parallel load, with no diff in that package, and 309/309 when run alone); mutation checks caught by the tests; `format:check` clean on every changed file

  **Prompt:** P61 · **ADR:** `docs/adr/ADR-069-rps-challenge-lifecycle.md` · **PRD §12:** q346–q350 added (q310 and q344's payload question closed by them).

  **Two decisions taken with the product owner before any code.** (1) `date_event.require_match` **fails closed until P67**: while the rule is on and no match check is registered, every Date Event invitee is refused. This was chosen over "accounts only until P67" and "unenforced until P67" (q346). (2) Under the RPS Challenge **`new.rps_challenge` replaces `new.event_invitation`**, carrying event details and product pictures, rather than sending both or leaving the challenge unfired (q347). A third was asked when the environment needed it: stopping `jeiger-k3s` for the integration runs, since Testcontainers' OpenSearch failed its readiness check twice while k3s used ~130% CPU. It was restarted afterwards.

  **What shipped**

  - **Accept → game.** `modules/game/challenge/rps-challenge.listener.ts` handles `event.participant.responded`. It re-asks the answer, `RPS_BINDING.awaitsGame`, a Date Event in `PartiallyAccepted`, and exactly one accepted invitee plus the organizer, both accounts. Then it calls the idempotent `GameService.create` (P60: game, cycle 1, `game.created`, `new.rps_accepted` with `/play/{gameId}` to both). It **rethrows** so the bus redelivers. It is a subscription because cost share cannot import the game module (ADR-069 §1).
  - **Reject → Cancelled + organizer told.** The move was already `all_rejected`. `InvitationRespondedListener` now sends `new.rps_declined` for a declined challenge, and gives an accepted one a truthful `stateText` ("the match decides who pays").
  - **The challenge is the invitation.** `InvitationDispatcher` picks `new.rps_challenge` under the scheme. The payload gained `startsAt`, `venueName`, `products` and `expiresAt`, and the copy shows them, with push and inbox opening the in-app form. `refreshSeededTemplateCopy` plus migration `1789003500000-RpsChallengeInvitationCopy` replace copy only in rows no administrator has saved.
  - **A challenge is two accounts.** `challengeAccountErrors` (`invitee_needs_account`) applies at `setTerms`, in the draft view and at send.
  - **Bug found by reading: an accepted challenge could be expired mid-match.** `invite_expired` leaves `PartiallyAccepted`, the state a challenge waits in while it is played. `expire` now skips an event whose deferred terms have every remaining invitee accepted.
  - **The require-match hook.** `modules/event/participants/date-event-match.registry.ts` (exported from the `@Global()` event module; P67 registers `isMatch`) answers `not_an_account` / `no_match_check` / `not_a_match`. It is asked at participant add (403 `invitee_not_eligible` with `refusal`) and again at send **before the row lock** (field error `invitee_not_a_match`).
  - **Gates verified, not rebuilt.** `@Requires` with `rps.challenge` on `PUT …/cost-share` and the scheme catalogue's `can()` at send already cover the `rps_challenge` flag, the region list and the plan. The integration suite denies the key and shows both refusals.

  **Files touched**

  - Contracts: `src/cost-share.ts` (two error codes), `src/event.ts` (`DATE_EVENT_INVITEE_REFUSALS`, `DATE_EVENT_INVITEE_REFUSAL_MESSAGES`), `src/notification-templates.ts` (`new.rps_challenge` variables); `test/event.test.ts`.
  - API (new): `src/modules/game/challenge/rps-challenge.listener.ts`, `src/modules/event/participants/date-event-match.registry.ts`, `src/migrations/1789003500000-RpsChallengeInvitationCopy.ts`. Amended: `game/game.module.ts`, `event/event.module.ts`, `event/event-errors.ts`, `event/participants/event-participant.service.ts`, `costshare/negotiation/negotiation.service.ts`, `costshare/invitations/invitation-dispatcher.service.ts`, `costshare/invitations/invitation-responded.listener.ts`, `notification/seed/rps-copy.ts`, `notification/seed/notification-template-defaults.ts`; READMEs of `game`, `event`, `costshare`.
  - API tests (new): `test/integration/rps-challenge.integration.test.ts`, `test/modules/game/rps-challenge.listener.test.ts`, `test/modules/event/date-event-match.registry.test.ts`. Amended: `test/modules/costshare/{negotiation.service,invitation}.test.ts`, `support/costshare-fakes.ts`, `test/modules/event/event-participants.test.ts`, `support/event-fakes.ts`, `test/modules/notification/seed-and-dto.test.ts`, `test/integration/{cost-share,invitation,proposal-rounds}.integration.test.ts` (rule off, registry passed), `test/quality/testing-strategy.test.ts` (both §7.1 waivers now say the API half is proven; owner still TASK-062).
  - Web e2e: `e2e/support/fixtures.ts` (`allowEventCreation` writes `date_event.require_match = false`, `restoreDateEventMatchRule`, `participantIdByName`), `e2e/events.spec.ts` (the RPS invitee is a real second account linked by SQL, q348), `e2e/invitations.spec.ts`, `e2e/meetup-journey.spec.ts`.
  - Docs: `docs/adr/ADR-069-rps-challenge-lifecycle.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q346–q350, `docs/jeiger-feature-map.md` §13, `CLAUDE.md`.
  - Dependencies: none added. `pnpm outdated` showed only the Expo/RN SDK 57 group (pinned by design) and `jsdom` 30.1.0 (held back since P59 because it breaks `packages/ui` menu tests).

  **Verification**

  ```
  pnpm --filter api test                  332 files, 6332 passed | 1 skipped
  vitest --project integration            40 files, 747 passed | 6 skipped | 1 failed (whole suite)
    failure: trust › restrictions › stops applying the moment it lapses — a 900 ms expiry
    checked 1.2 s later against the container's now(); re-run alone: trust 19/19
  rps-challenge.integration.test.ts       5/5 — §7.1 steps 1–6: RPS terms (override refused, shares
                                          null) → send → one new.rps_challenge with venue, product
                                          image and link → accept by link → game InProgress for
                                          organizer/guest, game.created, new.rps_accepted to both with
                                          gameId → redelivery makes no 2nd game or message → expiry job
                                          mid-match is a no-op → room view parses → best of 3 by
                                          commit/reveal → Finished, organizer 0% / guest 100%,
                                          Confirmed, new.rps_result to both; reject → Cancelled, no
                                          game, new.rps_declined, spent link 409; rps.challenge denied
                                          → setTerms and send refused, Draft; no-account invitee
                                          refused; require_match on + no check → send refused, then a
                                          registered check → Sent; copy refresh leaves an edited row
  turbo run lint typecheck test --continue  32/33; @jeiger/ui-native Select 5 s timeout under load,
                                          309/309 alone (untouched package)
  contracts 1342 · game 42 · web 252 · admin 222 · business 189 · ui 278 · config 67 · mobile 68
  mutation checks                         expiry skip removed → 1 unit + §7.1 integration fail;
                                          no-check fails open → 3 unit + 1 integration fail;
                                          dispatcher always sends the plain invitation → unit fails
  ```

  **Not done, and why**

  - **The web and mobile e2e were not run.** Local `api-core` and `web` were not serving, so the Playwright specs would skip. They were updated to stay valid under the new rules (fixture turns the rule off, the RPS invitee is a real account) and typecheck and lint clean, but no run backs them.
  - **The consumer form cannot send a challenge by itself** (q348). It takes a name and an address, and nothing links an address to an account (q247). With the rule on it cannot add a Date Event invitee at all, until P67 or a config write.
  - **No sweep for an accepted challenge whose game creation dead-lettered** (q349), and **a declined challenge still publishes no `event.cancelled`** (q350, true of every `all_rejected` since P45).
  - **Environment:** `jeiger-k3s` was stopped for the integration and turbo runs with the product owner's agreement and restarted afterwards. No config rows or local data were changed.
