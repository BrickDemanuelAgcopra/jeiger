# ADR-108 — Showing the code is the consent, so the code is single-use; a scan makes a match and writes no like

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P87c · TASK-087c
- **Refs:** PRD `EVT-10` ("Instant Match via QR"), `DATE-4`, `RSVP-3`, `AUTH-6` ·
  PDD §4 `dating`, §5.1 `matches`, §6, §10, §21 · feature map §11 row 14
  ("Instant Match at events via QR — Scan — Host event — QR identity service,
  event access rules"), §15, §29, §40 (Dating ▸ Matching Rules) ·
  ADR-054 (the bearer-credential recipe) · ADR-075 (the match aggregate) ·
  ADR-103 §6 (the attendee QR) · PRD §12 questions 543, 668–672 ·
  `apps/api/src/modules/dating/instant-match/`,
  `packages/contracts/src/instant-match.ts`,
  `apps/api/src/migrations/1789007500000-InstantMatchAtEvents.ts`

## Context

`EVT-10` names three features and P87 was split five ways; this is the third.
Feature map §11 row 14 is the whole specification —

```
| Instant Match at events via QR | Scan | Host event | QR identity service, event access rules | B |
```

— and PDD says nothing about it at all. §29's entitlement matrix sells no tier
of it, §40 gives it no console, and no `config` key, flag key or feature key
existed. So, as with P87b, most of the work was deciding what **not** to
invent.

Two things in the repository had to be kept apart from it.

**"Instant match" already means something else here.** P68's Liked You calls
liking somebody back "instant match" (PRD §12 q393) — an ordinary like through
`POST /me/dating/swipes` whose answer is `mutual: true`. It has no code, no
event and no dedicated route. This is the unbuilt one, and conflating them
would have produced a feature that was already there.

**P86a's attendee QR is a different credential.** `rsvps.qr_token_hash` is an
_attendance_ token an organizer scans at the door. Reusing it would have let
one attendee check another in, which is a worse bug than anything Instant Match
could fix.

## Decision

### 1. Showing the code is the consent, so the code is single-use

`MatchService.createFromMutualLike` was the only way a match could exist, and
both people had acted. Here the person whose code is scanned **presses
nothing**: the credential has to carry their agreement by itself.

So a code is minted for one showing and spent by the answer. It is
`event_dating_codes`, ADR-054's recipe — 256 bits from the CSPRNG as base64url,
only the SHA-256 stored, looked up **scoped to its event** — with ADR-103 §6's
rotation (a mint replaces whatever that person was showing, so a screenshot
somebody kept stops working) _and_ a spent stamp, which the attendance QR does
not have.

The alternative — a code several people may scan while the event runs — is the
friendlier one and is recorded as PRD §12 q670. It was not chosen because the
holder gets no signal that somebody scanned until the match arrives, so a
photograph of their screen would match a stranger to them with nothing in
between. One showing, one agreement to meet one person.

The code has **no expiry of its own**, which is P86a's arrangement exactly: it
is bounded by the event's window and replaced by the next ask, and inventing a
TTL nobody documented would have been a third number with no source.

### 2. A scan makes a match and writes no like

Nothing may put a like in somebody's mouth. `dating_swipes` is untouched, and
what records the difference is two new columns on `matches`:

| column            | rule                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `origin`          | `MATCH_ORIGINS` (`mutual_like`, `event_qr`), the plain `col IN (${list(X)})` form so `check-catalogues.test.ts` watches it |
| `origin_event_id` | `(origin = 'event_qr') = (origin_event_id IS NOT NULL)`                                                                    |

The backfill is `mutual_like`, which every existing row is, and the migration
then **drops the default**: a writer that forgets the column would otherwise
quietly assert a mutual like.

Nothing else needed a like: the feed exclusion that matters
(`MatchExclusionContributor`) is every counterpart whatever the origin, and
the first-move rule, the expiry, the chat and the "It's a match" notification
are `createFromEventScan`'s by sharing `MatchService`'s own `ensureChat`.

A pair that is already matched **keeps its row, its origin and its timer** —
where two people met is not rewritten by meeting again — and the code is spent
anyway, so a scanner who retries gets the same match rather than a 409. A pair
one of them **unmatched** is terminal and answers the sentence a block answers,
because saying which of the two ended it would disclose it.

### 3. The claim runs inside the transaction that inserts the match

`InstantMatchStore.claim` is `UPDATE … WHERE used_at IS NULL RETURNING` in a
CTE (P50's rule), and `createFromEventScan` takes it as a callback it runs
under the pair lock, before commit. That ordering is the whole guarantee: two
people presenting one code take two different pair locks and then serialise on
the code row, and the loser's claim matches nothing — so its `throw` rolls the
match it had just inserted back with it.

Deliberately unlike P58's "a refusal after a settlement is raised outside the
transaction": nothing here needs recording, and the rollback is the point.

### 4. No feature key; the flag is asked in the service, at both acts

§29's matrix sells no tier of Instant Match, so a feature key would refuse
**every** account at `can()`'s `plan` step rather than gate anything — PRD §12
q543, now its seventh sighting. The capability is the `instant_match` flag with
an empty `gates` list, asked with `FlagsService.isOn()` (P82b: a flag with no
gated key has nobody to ask it), and both routes are waived `universal` in the
`@Requires` sweep.

It is asked at minting and at scanning and at neither read, so switching it off
stops new matches rather than stranding the ones it already made.

### 5. "Event access rules" is one config row, and the window is `checkInWindow`

`dating.instant_match_rules` is §11's three words as the one administered
object they describe:

| field                | shipped            | why                                                                                                                                                                                |
| -------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eventTypes`         | `RSVP_EVENT_TYPES` | the kinds that have an attendee list. A Date Event is two people who are already a couple and a Meetup Event is an invited list negotiating a bill; neither is a room of strangers |
| `opensBeforeMinutes` | 60                 | no document states one — this is `RSVP-3`'s scanner window, the only window the platform has ever stated around an event (q671)                                                    |
| `closesAfterMinutes` | 1 440              | the same, measured from the **end** for ADR-103 §7's reason                                                                                                                        |

A **working default** rather than none, which is the opposite of
`moderation.thresholds`' posture and is the right way round here: every number
is a _restriction_, so no row would mean no window and no kind list — wider
than anything an administrator would have chosen. What keeps a fresh install
closed is the flag, which ships off. `region` scope, because when people go out
and which gatherings this belongs at are both local judgements.

`instantMatchWindow` **is** `checkInWindow`, called with this feature's own two
numbers rather than re-implemented: a window around an event is one
calculation, and two of them could only ever disagree (the P56 rule). What must
not be shared is the _config_, or an operator moving the door scanner would
silently move this.

### 6. The pair's own rules are asked through the engine's existing question

The service asks, in order: the event (`EVENT_RSVPS.visibleTo` — 404 covers
both "no such event" and "not yours to see"), the flag, the code's **shape**
before any lookup, the event access rules with the scanner's own place on the
list, the code scoped to its event, the holder's place on the list, and then
`SwipeService.assertSwipeable`.

That last call is where Date Mode, a block either way and "that person is not
available" already live, and restating them here would have been a second
opinion on who may be shown to whom — the one that leaks. The **actor's** Date
Mode is asked with `viewerFactsOf(..., place)` at each act, so P75's rule holds:
a region that makes a photo verification a precondition of Date Mode applies to
Instant Match, which `matchFactsOf` alone would not have caught.

`instantMatchDecision` is asked **twice** — once before the lookup, without a
holder, and once after with one. `holderAttending` is optional and "absent
means not known yet", so there is one ordering written once rather than two
copies of it, and a closed window or a scanner with no place at the event costs
no query. The scanner's own absence is reported before the holder's, so
somebody with no business at the event never learns whether a stranger was on
its list.

### 7. Attendance is the registry's optional hook, and it fails the act

`modules/dating` may not read `rsvps`. `EventAttendanceRegistry` already exists
for the calendar and `modules/rsvp` already contributes to it, so P50's rule
applies — a registry gains an **optional hook** rather than a second registry
when an owner needs one more answer — and `attendingAmong(eventId, userIds)` is
it. A contributor that does not implement it claims nobody.

It **rejects** when a claiming contributor throws, which is the opposite of
`eventIdsFor` beside it. The difference is what the answer is used for: an
empty diary is a thin page, while an empty attendee list is a refusal that
reads as "you are not on the list" to somebody standing in the room. The
service turns a rejection into 503 (`GroupSignalRegistry`'s posture, and
`SwipeService`'s for a block list).

"On the list" is `LISTED_RSVP_STATUSES` — Yes **or** Maybe — the same rule
P86a's QR uses, because a Maybe who turned up is at the event and is the same
person the door scanner will check in.

### 8. §40 gives it no node, so it is explained on the one that exists

`GET /admin/dating/match-rules` gains an `instantMatch` block: the resolved
rules, the rows behind them, the flag key and a `featureKey` that is
explicitly `null`. Explained, never edited — the kinds and the window are a
`config` row Central Settings owns and the switch is a flag System ▸ Feature
Flags owns, so a second editor here could only drift from them (P74's shape,
and P85e's rule for a screen §40 gives no node).

## Consequences

- **A person can be matched without ever swiping.** Every surface that reads a
  match now has an `origin` to render, and `DatingMatchSchema` carries it.
- **Two credentials exist at one event and must never be confused.** The
  attendee QR admits you at the door; the dating code introduces you. Separate
  tables, separate helpers, separate routes, and the type of neither is
  assignable to the other.
- **A `going`-only reading was not chosen** (q669), so a Maybe can instant
  match. Narrowing it later is a config field; widening it would not be.
- **`AUTH-6` deletes both sides of a code**, the way a `matches` row goes when
  either party does. Forgetting the _scanner_ was the first attempt and is
  wrong twice over: the CHECK pairs the three spent columns, so nulling
  `used_by` nulls `used_at` with it and the code becomes **unspent** — a copy
  somebody took of the holder's screen would work again — and what would be
  left says "shown, and spent by nobody, for a match that no longer exists",
  which is not a record of anything the holder could point at. The export
  lists the codes an account _showed_ and never who scanned one; that is the
  match, and the match has its own export.
- **Nothing surfaces this yet.** The scanner is TASK-087e's (`apps/mobile`),
  and until then the only callers are `curl` and the tests — which is exactly
  the position q664 records for templates, with the same caveat: building the
  first caller is what finds out whether an API works.
