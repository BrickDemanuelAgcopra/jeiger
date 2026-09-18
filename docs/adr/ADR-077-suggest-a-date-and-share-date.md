# ADR-077 — Suggest a Date, and Share Date as a live link

**Status** Accepted · 2026-09-18 · P69 · TASK-069
**References** PRD DATE-6 · AUTH-6 · NOT-2 · PDD §5.2 · §10 · §19 ("Share Date and verification gating") ·
§21 (`date_event.require_match`) · Feature map §15 (Suggest a Date, Share Date) · §40 (Dating ▸ Share Date) ·
ADR-054 (invitation tokens) · ADR-069 §5 (`DateEventMatchRegistry`) · ADR-075 (matches) · PRD §12 q346,
q348, q399–q407

## Context

PRD DATE-6 is two sentences: _Suggest a Date routes into the Date Event form_, and _Share Date
auto-populates from the confirmed Date Event_. PDD §10 adds the shapes: `POST /events/drafts { type: 'date',
matchId }` "seeds both participants", and Share Date "reads the confirmed event to populate a shareable,
updatable link with an expiring token". Feature map §15 marks Suggest a Date experimental ("geo experiment,
eligibility, rollback") and gives Share Date "feature manager, link security, geo flag". P43 had reserved
`event_drafts.match_id` and refused a value; P61/P67 had made `date_event.require_match` real.

Three problems had to be settled: a draft that names no product, where "who is on this date" is decided,
and what "updatable" means for a link whose token only exists as a hash.

## Decisions

### 1. A draft's source is a product, a match, or both — and the database says so

`from_product_id` becomes nullable and a CHECK names the two legal sources: a product draft keeps at least
one theme (P23), a draft without a product carries a match and no themes. `match_id IS NULL OR type = 'date'`
and "`match_id` set ⇔ `invitee_user_id` set" are CHECKs too. The open-draft index becomes
`(created_by, from_product_id, match_id, type) NULLS NOT DISTINCT`, so a second Suggest a Date returns the
first draft exactly as a second tap on a card does. A product plus a match is allowed — it is the product
card's own flow with the person already chosen (q401).

### 2. The event module asks the owner of matches through the registry it already has

`DateEventMatchRegistry` gains an **optional hook** (the P50 rule: one more answer, not a second registry),
`activeCounterpartOf(userId, matchId)`, which the dating module's `MatchRelationContributor` answers from
`matches` (an **active** match the caller holds a seat in). `counterpartOf` fails closed: no answering
contributor, a throw, or two contributors naming different people all mean "no such match" — a 404, so a
match id never confirms whose it is. The draft stores the answer (`invitee_user_id`), and **conversion asks
`date_event.require_match` again** before writing that person as an account participant, because a match
can expire between the tap and the submit. The send path asks a third time (P61). The flag
`suggest_a_date` is asked when the draft is made; its targeting is the geo experiment and its state the
rollback (q406).

### 3. Share Date belongs to dating and reads the event through a port

Feature map §15 files Share Date under dating, and its rows are about a dater's safety, so `date_shares`
and `date_share_contacts` are `modules/dating`'s. What the link shows is the event's, so the event module
exports `EVENT_DATE_FACTS` — the `EVENT_BOOKINGS` shape cut to the question: type, status, state, title,
organizer, account participants, slot, `online` (never the link), free-text address and the venue's
name and address (`VenueService.placeOf`).

### 4. "Updatable" is a property of the read

Nothing about the date is copied into `date_shares`. `GET /share-date?t=` asks `EVENT_DATE_FACTS` on
every request, so a venue or time the daters change is what the friend sees next; the expiry is computed
the same way (`share_date.expiry_hours_after_end` past start + duration), so a reschedule moves it. The
token is the invitation token's recipe (ADR-054): 256 bits, base64url, SHA-256 stored, `t` in the query
string where `SENSITIVE_KEYS` redacts it from pino and OpenTelemetry. Forged is 404, revoked and expired
are 410 with `reason`, so the page can say which.

### 5. One live link per dater per event, shown once

A partial unique index allows one un-revoked row per `(event_id, created_by)`; minting again revokes the
previous row under an advisory lock in the same transaction, so a forgotten link cannot outlive the one its
owner is looking at, and five concurrent mints leave one live link (integration-tested). The URL exists in
the create answer and in the one message each trusted contact receives; it cannot be re-sent (q405).

### 6. Trusted contacts are sealed, told once, then told of changes without the link

Contacts are an address or a number (CHECK), sealed through `CONTACT_VAULT` with their own AADs
(`date_share_contacts.email|phone`), capped by `share_date.max_contacts`. `dating.share_date` (email/SMS)
carries `{{{shareUrl}}}`; `ShareDateChangeListener` sends `dating.share_date_updated` on `event.updated`
(`details`, `schedule`) and `event.cancelled`, **without** the link, one trigger per contact keyed by the
envelope id, logging and acknowledging on failure (the P61 rule for a notification listener) (q404).

### 7. A safety feature is gated by a flag and a rule, never a plan

Feature map §29 sells no tier of Share Date, so the two mutating routes carry no `@Requires()` and are
waived `universal`; the gate is the `share_date` flag (seeded off; its `countries` targeting is the "geo
flag") plus "a dater of a confirmed Date Event". Revoking is never gated, not even by the flag.

### 8. The manager explains, lists without names, and revokes with a reason

`GET /admin/dating/share-date-rules` and `GET /admin/dating/share-dates` read under
`permission.dating.read`: the keys, both flags, `require_match`, counts, and ids/dates/counts per link —
no names, no contacts, no link. "Link security" is `POST …/share-dates/:id/revoke` under a new mutating
`permission.dating.manage` (Trust & Safety, Super Admin), audited inside its transaction. The console is
TASK-074's (q403).

## Consequences

- A match's display name is shown to somebody the other dater chose. That is the feature as written, and
  whether the match should be told is recorded (q407).
- The link cannot be recovered; a dater who lost it mints another, which turns the old one off.
- Every change notice depends on `event.updated` being published, which a Date Event does because it is
  published before it is sent.
- `event_drafts`'s P43 index is gone; `down` refuses while any match draft exists rather than deleting them.
