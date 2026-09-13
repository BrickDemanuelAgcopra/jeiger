# ADR-051 — An event is one kind plus a format and a price, its publication is a status beside PDD §8.1's state, and its contacts go through a vault the event module cannot see inside

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P43 · TASK-043
- **Refs:** PRD `EVT-1`, `EVT-2`, `EVT-3`, `EVT-5`, `EVT-6`, `HOME-4` · feature map §11,
  §29, §32 · PDD §5.2 `events`, `event_themes`, `event_participants`, §6, §7 step 5,
  §8.1, §11, §21 · ADR-050 (groups; the "release, don't delete" erasure) · PRD §12
  questions 81, 223–227 · `apps/api/src/modules/event/README.md`

## Context

`modules/event` held one slice before P43: P23's `event_drafts`, the pre-fill behind a
masonry card's _Create Event_. Downstream seams were waiting for an aggregate that did
not exist yet. `event_index` had a mapping and a subscription with no source. `MEDIA_OWNER_TYPES`
and `COLLECTION_ENTITY_TYPES` carried an unclaimed `event`. `taxonomy.max_topics_per_event`
was unused, and `events.new_event` was a template with no trigger.

The prompt lists thirteen event "types": in-person, online, hybrid, repeating, network,
paid, free, fundraising, template, community, elite_only, meetup and date. PDD §5.2 gives
`events` one `type` column. The two cannot both be literal, because the thirteen values are
not exclusive: a paid, online, fundraising meetup is a real event.

## Decision

### 1. One kind, one format, one price — each gated

`events.type` is the **kind**:
`standard | meetup | date | network | fundraising | template | community | elite_only`.
The other two dimensions get their own columns:

- **Format** is `format` (`in_person | online | hybrid`, reusing `EVENT_FORMATS`).
- **Price** is `is_paid`.

`repeating` waits for P49's recurrence engine. `free` is simply `is_paid = false`.

`EVENT_TYPE_RULES` in `@jeiger/contracts` maps each kind to `event.create.<type>` and to its
flag, or to none. `POST /events` carries `@Requires({ anyOf, select })`, which picks the key
from the body, so the plan and flag steps of `can()` decide. That makes each kind
**individually flaggable**:

| Kind          | Flag                                |
| ------------- | ----------------------------------- |
| `network`     | `network_events`                    |
| `fundraising` | `fundraising` (P08's existing flag) |
| `template`    | `event_templates`                   |
| `community`   | `community_events`                  |
| `elite_only`  | `elite_events`                      |
| `date`        | `date_events`                       |

`standard` and `meetup` have no flag. P23's Meetup draft already worked without one.

The format and the price are gated **in the service** by `EventCapabilities`, which runs
`can()` on the keys feature map §29 already names: `event.online`, `event.hybrid` and
`event.ticketing`. A route gates one key; this refuses with the pipeline's own reason and
upgrade path. No duplicate keys were created.

The table `event_type_rules` is **upserted** from the catalogue on every deploy (the `roles`
precedent), so an auditor reads with `psql` exactly the matrix the code enforces. It has no admin write.

A `community` kind additionally needs `permission.community.manage`. That check lives in the
service rather than in the permission's `gates`, because `rbac.ts` allows `gates` only for
business-audience keys, and `event.create.community` is not one.

### 2. Publication is `status`; negotiation stays `state`

PDD §8.1's `state` is a negotiation machine (`Draft → Sent → … → Confirmed`). P45 and P46 drive it.
A group's RSVP event never negotiates, yet it still has to be published, cancelled and
archived. So `status = draft | published | cancelled | archived` is a separate column with
its own transitions (`EVENT_STATUS_TRANSITIONS`). P43 writes `state = 'Draft'` and never moves it.

The database holds the invariants a bug in the service must not break:

- A Date Event has no group.
- A published event has a title, start, duration and time zone.
- A cancellation carries both its time and its reason.
- An archived event remembers what it was, so restore has something to return to.

**Delete** is for drafts only; published events are cancelled. **Archive** accepts only a
cancelled or ended event. **Cancel** is refused within `event.cancel_cutoff_minutes` of the start.

### 3. The quota is spent on publish

`events.per_month` is on `POST /events/:id/publish`, not on create. Nobody sees a draft, and a
limit on drafts would count abandoned forms (q224). `copy` carries the create selector,
because a copy is a new draft of that kind.

### 4. Contacts are sealed by identity, through `CONTACT_VAULT`

A participant who is not a member is a name plus an email or phone. That is PII, so it is
column-encrypted like `users.email`. `PiiCipher` stays private to `identity`, which exports a
narrow port instead: `seal(field, value) → {envelope, index}` and `open(field, envelope)`,
for the two AADs `event_participants.email|phone`. The blind index is **the same keyed HMAC
as `users.email_index`**, which gives two results:

- Partial unique indexes stop the same person being added to an event twice.
- P46 can recognise an invitee who already has an account without decrypting anything.

### 5. The cap is a lock; the throttle fails closed

`event.max_participants` is counted with `SELECT … FOR UPDATE` on the event row, inside the
transaction that inserts. Without the lock, two concurrent adds would each count 49.

The anti-spam limit is `event.participant_invites_per_day`: a Redis fixed-window counter per
organizer per UTC day, in the `OtpThrottle` shape. It **fails closed**, because an
unreachable Redis must not turn into unlimited invitations. It counts _attempts_: a refused add
still spends one, and `RedisCounter` has no decrement to hand it back.

### 6. Groups answer through `GROUP_EVENTS`

`GroupModule` is now `@Global()` and exports one port: `contextFor`, `contextsFor`,
`activeMemberIds` and `isActiveMember`. The event module never reads `groups`. ADR-050 said P43 would add this export.

### 7. What the index holds

`EventSearchContributor` indexes an event only when all of these hold:

- it is published and has not ended;
- it is standalone or in an approved public group;
- its kind is not `date` or `elite_only`.

A two-person date is not a directory entry, and an Elite event is not public (q225). Any
other event is `null`, which deletes the document. Publish, a live edit and a cancel emit
`event.published`, `event.updated` and `event.cancelled`, and `SearchCdcConsumer` reindexes on all three.

### 8. Drafts convert in one transaction

`POST /events { draftId }` takes the draft's themes, venue, category, currency and product
provenance. It stamps `converted_event_id` **conditionally** in the same transaction, so a
lost race produces no second event. `POST /events/drafts` gains two fields:

- `venueBusinessId`, a preselected venue that `VenueService.isEligibleVenue` validates.
- `matchId`, stored on a new column and refused with `not_supported` until P69.

A draft still requires a product. A venue-only draft (_Create Event here_ with no product)
is not in scope.

### 9. Erasure releases, as groups do

Erasing a person has four effects:

- Their drafts, participations and hostings are deleted.
- Their draft events are deleted.
- Their upcoming published events are **cancelled** with a stated reason, so attendees are not left waiting.
- Every other event keeps its row, with `organizer_user_id` and `created_by` nulled.

## Consequences

- Thirteen prompt values become eight kinds plus two columns. A report that wants "paid
  online events" queries two columns rather than parsing one.
- Adding a kind means four steps: a catalogue entry, a feature key, a flag if wanted, and a
  CHECK-constraint migration (the CHECK is written from the catalogue).
- The saved list returns an empty page marked `pending: 'P49'` (q226).
- `POST /events/ai-generate` answers 501 `{pending:'P84'}`, and the interceptor hands the
  quota back because the handler threw.
- An invitee added by email only is not found by an erasure of the account that owns
  that email. The erasure looks rows up by `user_id` (q227).
- The limits (title 120, description 10 000, hosts 10, speakers 10, advance 365 days,
  duration 7 days, themes 10, invites 200/day) are config rows with working defaults
  that no document states. Each catalogue entry's `source` names the requirement it serves and
  says "ADR-051 working default", and changing one is one config write.
