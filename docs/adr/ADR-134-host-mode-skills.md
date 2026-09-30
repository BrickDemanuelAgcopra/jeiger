# ADR-134 — Host mode: the restaurant's skills run the guest's own path, on the caller's number

- **Status:** Accepted
- **Date:** 2026-09-29
- **Task:** P99b · TASK-099b
- **Refs:** PRD `AIP-1`, `RST-1`, `RST-2`, `RST-3` · feature map §22, §23 row 2, §39 · PDD §4 (`restaurant`),
  §8.5, §8.10, §8.11, §8.12, §21 · ADR-089 (reservations and the waitlist), ADR-130/131 (the Guest Manager),
  ADR-132 (menus and ordering), ADR-133 (the receptionist and its skill registry) · PRD §12 q896–q900 (and
  q537, q886, q893)

## Context

Feature map §23 row 2 is Host mode: "reservation booking/modification/cancel, waitlist add, current wait,
dietary questions", with Guest Manager integration in the Super Admin column; row 1 adds an "SMS
appointment/takeout link". P99a (ADR-133 §4) left the seam: `ReceptionistSkillRegistry`, on the `@Global()`
`AiModule`, takes skills a module registers — a key, a line the model reads, `availableFor(business)` and
`run(input, call)` — and shipped none, so every Host request was "I can't do that by phone". TASK-099b's
acceptance is call-flow tests through each Host skill with mocked telephony and a mocked model (the P99a
harness), and "a skill refusing a guaranteed area or a closed waitlist is spoken, not dropped".

Everything a skill needs already exists in `modules/restaurant`: P81's book and line, P97's floor, P98's
menus and ordering links. None of it was written for a caller with no account.

## Decision

### 1. Seven skills, registered by the restaurant, each through the path a guest's own act takes

`HostSkills` (`modules/restaurant/host/host-skills.ts`, a provider injected by nothing) registers
`host.book_reservation`, `host.modify_reservation`, `host.cancel_reservation`, `host.join_waitlist`,
`host.current_wait`, `host.dietary` and `host.order_link` in its `onModuleInit`. Each calls the service a
guest's own act calls — `ReservationService`, `WaitlistService.join`, `WaitlistService.summary`,
`MenuService`, `OrderingService` — rather than a second implementation, so a phone booking is refused by
exactly the rules the Reserve page is, lands in the same book the dashboard, the Guest Manager's floor and
guestbook read, and sends the same notices. The receptionist reads none of these tables; the restaurant
reads no call.

### 2. A booking is one act; a change needs the code and the number

The guest's path is hold → confirm. On a call the caller has already given the name and the line is the
number, so `bookByPhone` is both in one transaction: the owner's `can('reservations')`, `assertAccepting`,
`reservationFit` under the venue lock, the policy copied onto the row, source `phone`, then the confirmation
texted, reminders and `reservation.updated`. **A phone cannot hold a card**: a party the policy wants one for
is refused before any lock. The account caps are carried by the caller's number at this restaurant, under a
new advisory lock on it (`lockGuestPhone`), and the same number asking for the same start and party gets the
booking it has — a telephony provider may redeliver a turn, and the skill runs before the call row's version
check. Changing or cancelling needs the confirmation code **and** the caller's number to be the booking's
(q896): caller ID can be forged and a code overheard. `modify` and `cancelOwn` were split so the phone paths
run their in-transaction halves (`moveIn`, `cancelIn`) rather than copies.

### 3. What is offered is the capability; what the book says is spoken

`availableFor` asks what the act asks, of the owner: the `restaurant` flag for the listing's country and,
for the book, the line and the wait, `can('reservations')`; cancel, dietary and ordering ask the flag only.
The book's **state** is never availability: a closed waitlist, a full room or a taken guaranteed area is a
refusal the caller hears in their language, a full slot with the nearest starts `reservationSlots` offers
that party (in the insisted-on area only), and the call listens on. A turn asks all seven skills at once, so
they share one in-flight read of the listing; nothing is cached past it, so a lapse stops the next turn.

### 4. Words are configuration; names stay the restaurant's

Every sentence is `receptionist.host_phrases` (en, es; tag → subtag → `en`, P99a's resolution through the
shared `phraseFromBook`); dates, times and lists go through `Intl` in the call's language and the listing's
zone. A model's inputs are English words (`tomorrow`, a weekday, `7:30pm`), and the turn prompt gains
`{{today}}`. Area and dish names are matched by their words (`matchSpokenName`: articles dropped, plurals
singular, two fits are no answer — an allergy question about the wrong dish is worse than "I couldn't find
it"), and spoken as the restaurant wrote them (q898).

### 5. The line quotes the heuristic; a texted link is a `phone` referral

A caller joining the waitlist is quoted P81's heuristic, never the estimate model — the receptionist's own
turn has already spent seconds of a live line — and its `locale` is the call's, so its texts follow it. An
ordering link is the first link the listing's Order button offers for the mode, recorded as a referral with
the new surface `phone` and earning exactly as a tap does; the ledger records such an order's surface as
`system`, because a phone call is not a `COMMERCE_SURFACES` value (q899). The public tap route still takes
only the tap surfaces.

## Consequences

- `reservations.source`, `waitlist_parties.source` and `restaurant_order_referrals.surface` gain `phone`
  (migration `HostModeSources`, the P75 widening); the business dashboard labels it "AI receptionist".
- A booking's confirmation text is in the notification default language — `reservations` has no locale
  (q898) — while everything spoken follows the call.
- A `restaurant` rollout targeted by city, category or plan answers **off** for every call, because a call
  carries only the listing's country (q900).
- A card-required party cannot book by phone and is told to book online; no link is texted, since every
  booking link carries an attribution source (q897).
- Tests: `test/modules/restaurant/host-skills-call-flow.test.ts` drives calls through the P99a harness (now
  `support/receptionist-harness.ts`) against P81's and P98's real services; `packages/contracts/test/host.test.ts`
  covers the pure half.

## References

PRD §12 q896–q900 · PDD §8.12 · `packages/contracts/src/host.ts` ·
`apps/api/src/modules/restaurant/host/host-skills.ts` ·
`apps/api/src/migrations/1789009300000-HostModeSources.ts`
