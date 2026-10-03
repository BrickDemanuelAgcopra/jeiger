# ADR-153 — Dues and giving for the people who run them: three consoles, one rules read, and the payout account nobody could open

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** P103d · TASK-103d (split from TASK-103; 103a dues, 103b fundraising, 103c the member's
  and donor's side)
- **Refs:** PRD `RSVP-5`, `MON-2`, `ANA-1` · PDD §4 (`rsvp`), §13 · feature map §14 rows 6 and 7
  (Business/Organizer and Super Admin columns), §28 row 4, §34, §40 Money · ADR-150 (membership
  dues), ADR-151 (fundraising campaigns), ADR-152 (the clients), ADR-104 (paid tickets), ADR-115
  (analytics) · PRD §12 q713, q1025–q1027, q1036, q1038, q1041, q1049–q1053

## Context

TASK-103a/b built the API for membership dues and fundraising and 103c drew the member's and donor's
side. Nothing yet let an organizer **set a dues plan, start a campaign, see who paid, waive, refund
or close**, and §40's Money ▸ Tickets/Dues/Donations still carried a `PlannedPanel` naming TASK-103.
§34's organizer dashboard listed dues as "absent until a producer exists" (q713).

## Decision

### 1. Each console lives where the API authorises it

- **Dues** are a group's and are paid into **one person's** account, so every manage route asks
  `permission.group.dues`, which only the Primary Organizer holds (q1027). The console is the
  business app's group console, a new **Dues** node drawn on that permission
  (`/g/:groupId/dues`): the figures, the plan, the members (paid, unpaid, retrying) and every billed
  period with its payout.
- **Donations** are an event's and its **editors'** (`EventAccess.canEdit`), and an event need not
  have a group — so they are the third half of the web's `/events/:id/money`, beside P77's cost
  share and P86c's tickets (P86c's rule). A fundraising event's organizer gets the Money link even
  before a campaign exists.
- **§40** is read-only: three panels — the ticket ledger, `GET /admin/dues-charges`,
  `GET /admin/donations` — each with its own filters, each form carrying the others' filters so one
  list does not reset the rest. Ids and figures, never a name; an anonymous gift is marked
  "anonymous to the public" (q1036). The P95 sweep still finds no Server Action on the page.

### 2. A form bounded by what the write accepts reads it from the owner

The plan write narrows the wire schema by `dues.intervals`, `dues.trial_max_days` and
`dues.amount_limits`, and refuses outright without a payable account for the Primary Organizer. A
form drawn from the contracts ceilings would offer a quarterly plan, a 365-day trial and a Save that
always 409s. So the owner gains **`GET /groups/:groupId/dues/manage/rules`** (same permission),
resolved by the same calls in the same context as `putPlan` — `{ intervals, trialMaxDays,
amountLimits, payoutsReady }` — and a unit test writes the bounds back: every offered interval and
the longest trial are accepted, one past each is refused, and `payoutsReady: false` is exactly when
`putPlan` answers `payouts_unavailable`. The plan check moved into one private `payoutsReady` both
call.

### 3. Every control is the service's rule, read from the summary

Four contracts functions, each the predicate its service applies under its lock:
`duesWaiveKind` (`owed` while a period is open, `next` for a paid-up member, nothing for a first
payment in flight or a finished cycle), `duesChargeRefundable` (paid, and not paid out — q1025),
`fundraisingOrganizerActions` (edit and close an `active` campaign; the currency locked by **any**
donation row, the service's own one-row query — q1041) and `donationRefundable` (collected, and the
one payout not claimed — q1038). Property tests hold each to its transition table. Plan, waive and
refund carry `@Requires('group.dues')`, so the console draws them on `can('group.dues')`, worded by
its step; the figures and lists are never gated — an organizer whose plan lapsed still sees who
paid. Closing and refunding a campaign carry no key (ADR-151 §2) and are always drawn.

### 4. The payout account nobody could open (q1050)

Dues refuse to start without a payable account, and a campaign's payout waits on one
(`no_payout_account`). The account is the organizer's **personal** Connect account
(`/me/payouts/*`, P68) — and **no surface called those routes**: an organizer could never be paid,
for dues, a campaign or a ticket. This task offers the onboarding step **where it blocks**: on the
dues page in place of the plan form, and in the donations half when the payout waits for it — a
country box (the DTO requires one) and the short-lived Stripe link returned for the browser to
follow, never redirected to. A payouts page of its own is q1050's open half. Found on the way: the
listing's own onboarding action sends no `country` at all, so it can only ever 400 (q1051, recorded,
not fixed).

### 5. The donations half is the write when there is nothing to read

`GET …/fundraising/manage` answers 404 both to a stranger and for a fundraising event whose campaign
nobody started. The page therefore decides from the event view: an editor of a fundraising event is
drawn the **start form** when the summary is absent (P86c: a form whose read is a 404 until the write
happens must be the write). The deadline is a date and a time **in the event's own zone**, converted
with `zonedLocalToIso` against the zone the action **re-reads from the API**, not one the form sent;
a blank time is the end of that day, 23:59 (q1053). The goal is minor units through the same parser a
gift is (`parseGiftAmount`).

### 6. Dues and gifts reach the organizer dashboard (q713, q1052)

The rsvp analytics source gains six facts, all on `platform` and `group` and drawn on the
`organizer` dashboard (and so on §40's `admin-organizer`): `dues.paid` and `dues.collected` (periods
paid that day and their face value — never the fee, still counted after a refund, the
`tickets.revenue` rule), `dues.failed` (a member's dues moving to `past_due`, once per period however
many retries follow) and `dues.lapsed` (the move to `lapsed`), both from the append-only transition
log; `donations.paid` and `donations.raised` (gifts paid that day and their face value). A donation
carries only its event, and the event's group is the event module's to say, so the source asks
`EVENT_RSVPS.factsFor` **once per event that took a gift that day** — the current group, not the
group as of that day (q1052). The all-migrations integration suite proves the six against real rows,
including a refunded period still counted, an open one and a failed gift not, and a charge's own
transitions not counted as failures.

### 7. Refusals say what they can

The API's filter strips a 5xx's message and reason (q680), so every money action here words a 503 as
"nothing was refunded/saved" and any other 5xx as "refresh to see where things stand" (q1047's
wording); a 409 keeps the module's own sentence (`payouts_unavailable`, `fundraising_currency_locked`).

## Consequences

- An organizer can now turn dues on, start a campaign and see every payment, and the platform's
  Money section lists dues and gifts. Locally, without Stripe, every refund and onboarding is refused
  honestly — the e2e asserts the row did not move.
- Finance & Billing holds the Money section but not `permission.community.read`, so it sees the
  ticket ledger here and a permission notice on the dues and donation lists (q1049).
- Paying members as a level (end-of-day count) is not a metric yet; a group's dues chart is flows only.

## References

`packages/contracts/src/{dues,fundraising,analytics}.ts`; `apps/api/src/modules/rsvp/{dues.controller,
dues/dues-organizer.service,analytics/rsvp-analytics.source}.ts`;
`apps/business/src/{app/(dashboard)/g/[groupId]/dues/page.tsx,actions/dues.actions.ts,
components/groups/dues-forms.tsx,lib/server/dues.ts}`; `apps/web/src/{components/events/
fundraising-money.tsx,actions/giving-manage.actions.ts}`; `apps/admin/src/app/(admin)/money/
tickets-dues-donations/page.tsx`.
