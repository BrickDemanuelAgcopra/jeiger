# ADR-152 — Dues and giving on two clients: the price is on the read, the controls are one decision, and the card stays on the web

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** P103c · TASK-103c (split from TASK-103; 103a dues, 103b fundraising, 103d consoles)
- **Refs:** PRD `RSVP-5` · PDD §4 (`rsvp`) · feature map §14 rows 6 and 7 (Consumer column) · ADR-150
  (membership dues), ADR-151 (fundraising campaigns), ADR-104 (paid tickets) · PRD §12 q656, q678,
  q680, q1032, q1043–q1048 · `apps/web/src/lib/giving-view.ts`, `apps/mobile/src/lib/api/giving.ts`

## Context

TASK-103a and 103b built the API for membership dues and fundraising campaigns and drew nothing.
Feature map §14's Consumer column asks for **Pay** (dues) and **Donate** (fundraising): a member must
be able to join a group's dues, pay a period that failed, and stop; a donor must see the campaign,
its totals and its donors, give and pledge. Both clients — the web and the phone — draw them, and
the phone has no Stripe SDK (q656).

## Decision

### 1. The price is on the read

Joining dues without a trial charges the first period **at once**, on the member's saved card, with
the `dues_fee` resolved on top through `fee_schedule`. `GET /groups/:groupId/dues` answered the plan's
amount and nothing about the fee, so no page could show what the press would charge. The read now
carries **`price`** — `{ currency, amountMinor, feeMinor, totalMinor, feeExempt }` — priced by
`DuesCycleService.price` exactly as `subscribe` charges it (the member's stored region, else their
own; the fee exemption asked again), and `null` when there is no live plan or the fee cannot be
resolved in the plan's currency (which `subscribe` refuses as `currency_mismatch` too). The Join
button carries the total. A donation needs no such change: its checkout answers the gift, fee and
total before Stripe Elements confirms the card, and the donate page shows the three first (q1043).

### 2. The controls are one decision, in contracts

What a member or a donor may do is a pure function both clients draw from, derived from the
transition tables the services ask under their row locks:

- `memberDuesActions(view)` → `join` (a live plan and no running dues), `resume` (a running cycle
  set to end), `pay` (`past_due` or `lapsed` with an open charge), `cancel` (a running cycle not
  already ending). Cancelling needs no plan: a switch turned off never strands somebody paying.
- `fundraisingDonorActions(view, now)` → `donate`, `keepPledge`, `pledge`, `withdrawPledge`, giving
  only while the API's `canDonate` holds **and** the deadline is after the given instant (the
  server's on the web; the read's on the phone). Withdrawing a pledge is always offered while it is
  open.
- `fundraisingBarPercent` (the bar is full past the goal; the label says how far past), and
  `parseGiftAmount` / `giftAmountText` — a typed gift as minor units in the currency's own decimals,
  string arithmetic, a thousands separator refused rather than guessed, round-tripped by property
  test in a zero-, two- and three-decimal currency.

Every figure is the API's: the totals are `fundraisingTotals`' (TASK-103b's acceptance), the dues
price is §1's.

### 3. The three ways a dues payment ends, on the web

The dues panel on `/groups/:slug` presses `subscribe`/`pay` with an `Idempotency-Key` minted when the
member commits. **At once:** a trial charges nothing, a card that needs nothing more settles — the
panel says so and refreshes. **3-D Secure:** the dues come back `pending` with a client secret;
`stripe.handleNextAction` shows the bank's challenge on the card already on the intent (a
`PaymentElement` would ask for a card again), and the group read settles the payment. The challenge
is keyed on **`pending`**, not on the secret, because the API answers the secret on every on-session
charge, success included. **No saved card:** the refusal `dues_no_saved_method` opens the card step
— a SetupIntent confirmed in Elements, then the same press with a **new** key after
`POST /me/billing/payment-methods/sync` re-read the card from Stripe (the plan checkout's
arrangement). Giving is `/events/:id/donate`: the gift, Continue, the three figures, then the card
in Elements; the donor lands on the event page, whose read settles their own open payments.

### 4. The phone keeps the card on the web (q656, fourth time)

Join, Pay, Donate and "give your pledged amount" open the web page that takes the card (the group
page; `/events/:id/donate`). Everything that takes no card is native: the plan, the price, where the
member stands, **Stop paying** (never gated), **Keep paying** (a resume charges nothing — should the
period have ended between the read and the press, a bank challenge is handed to the web), the totals
bar, the donor list, pledging and withdrawing, _My dues_ and _My donations_. Both cards re-read on
focus, so a member back from the browser sees what it did. A resume's key is per decision: stopping
and resuming again on the same screen is a new key, never a replay (q1045).

### 5. Two honesty rules the first real run found

- **"Anonymous" is the donor's choice, said only when they made it.** The donor list names people
  through `PROFILE_NAMES`, which reads `profiles` — and a fresh account has no profile row (q678) — so
  a donor who did not ask to be hidden arrived with no name and was drawn "Anonymous". A missing name
  is now "A supporter" on both clients (q1046).
- **A 5xx is worded by its status.** The API's exception filter strips a 5xx's message and reason
  (q680), so `payments_unavailable` — a deliberate 503 when Stripe is not configured — reached the
  panel as "An unexpected error occurred." The actions word a 503 as "nothing was charged" and any
  other 5xx as "refresh to see where things stand", never promising either way (q1047).

## Consequences

- One small API change in a client task (the dues `price`), unit-tested against what `subscribe`
  charges; the OpenAPI surface digest records response type names, so it did not move.
- `packages/ui` and `packages/ui-native` gain `FundraisingProgress`, a named `<progress>` / native
  progressbar whose figures are printed as well as drawn.
- The organizer's side — `g/[groupId]/dues`, the donations half of `/events/:id/money`, §40's Money ▸
  Tickets/Dues/Donations and the analytics facts — is TASK-103d's.

## References

- `apps/api/src/modules/rsvp/dues/dues-member.service.ts` (`quote`), `packages/contracts/src/dues.ts`
  (`DuesPriceSchema`, `memberDuesActions`), `packages/contracts/src/fundraising.ts`
  (`fundraisingDonorActions`, `fundraisingBarPercent`, `parseGiftAmount`, `giftAmountText`)
- Web: `components/groups/dues-panel.tsx`, `components/events/fundraising-{section,forms}.tsx`,
  `components/events/donate-checkout.tsx`, `app/(consumer)/{dues,donations}/page.tsx`,
  `app/(consumer)/events/[eventId]/donate/page.tsx`, `actions/giving.actions.ts`, `lib/server/giving.ts`
- Phone: `src/components/giving/{DuesCard,FundraisingCard}.tsx`, `app/{dues,donations}.tsx`,
  `src/lib/api/giving.ts`, `src/lib/giving-copy.ts`
