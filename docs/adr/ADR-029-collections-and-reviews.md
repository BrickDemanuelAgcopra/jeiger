# ADR-029 — Collections, reviews, and the seams between `content` and everything reviewable

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P22 · TASK-022
**Requirements:** `COL-1`, `REV-1` · **Touches:** `HOME-3`, `BIZ-6`, `SRCH-1`, `MED-1`, `TS-1`, `AUTH-1`, `AUTH-6`, `CFG-1`, `NOT-1`
**Supersedes nothing. Amends** [ADR-024](ADR-024-media-pipeline-and-moderation.md) (the `review` media owner is now claimed) and [ADR-028](ADR-028-search-indexing-and-query.md) §"deferred by design" (`rating`/`reviewCount` are now filled).

---

## Context

`modules/content` was opened by P17 with one of its four PDD §4 areas: the media
pipeline. This prompt ships the middle two — collections (`COL-1`) and reviews
(`REV-1`) — and three things elsewhere in the repository were waiting on them,
each a hole with a name:

- `ProductActionService` recorded a `wishlist` and a `rate` in Cassandra and
  performed neither. Its own header said so: _"a wishlist is a P22 collection, a
  rating is a P22 review"_.
- `BusinessSearchContributor` wrote `rating: null, reviewCount: 0` into every
  indexed document, _"present and unfilled, because the field has to exist
  before `minRating` and the rating sort can be written at all"_.
- `MEDIA_OWNER_TYPES` had carried a `review` entry since P17 that nobody
  claimed, which `MediaOwnerRegistry` answered as a 403 on every upload.

PRD §12 question 62 had already fixed the division of labour: **P20 counts
ratings; P22 averages them**, and `REV-1` owns the
minimum-threshold-before-display rule, because _"two averages computed in two
places would eventually disagree in public"_.

---

## 1. One review per person per entity

**Decision.** `UNIQUE (entity_type, entity_id, user_id)`. A second submission is
an edit of the same row; `POST /reviews/:entityType/:entityId` upserts.

Taken with the user rather than assumed, because `REV-1` does not say. The
argument for it:

- The aggregate becomes an average over **people** rather than over
  submissions. An enthusiast editing their five-star review ten times cannot
  move a business's rating.
- It gives `HOME-3`'s masonry `rate` action somewhere to land. Tapping four
  stars and then five is a person changing their mind, not two opinions.
- It matches what every comparable directory does, so it will not surprise
  anybody.

The cost is that "I visited again and it was better this time" is an edit rather
than a second review, which loses the history. If that turns out to matter, the
answer is a per-visit review keyed on something (`RSVP-3`'s check-in, `RST-1`'s
reservation) rather than an unbounded second row.

**The constraint is in the database, not in the service.** Two tabs racing
produce a 409 rather than two opinions, and that is a property nothing in the
code has to remember.

## 2. A rating may stand without words

**Decision.** `reviews.text` is nullable, and `review.min_length` applies **only
when text is present**.

`HOME-3`'s masonry card sends a bare star. The three ways to handle it:

|                              | Outcome                                                                           |
| ---------------------------- | --------------------------------------------------------------------------------- |
| Refuse it                    | The masonry's star icon is dead until somebody opens a full review form.          |
| A separate ratings table     | Two averages of the same thing, which PRD §12 q62 already ruled out.              |
| **A rating-only review row** | One row is a person's opinion of the entity; adding words later is an edit of it. |

The third. `review.min_length`'s description in the catalogue was narrowed to say
so, and the migration's `CHECK (text IS NULL OR length(btrim(text)) > 0)` makes
"no words" and "blank words" different things at the database level.

## 3. The display threshold is a function, not a rule three surfaces re-implement

**Decision.** `visibleAggregate(aggregate, threshold)` in
`packages/contracts/src/reviews.ts`, and `REVIEW_AGGREGATE_LOOKUP` — the only
read another module gets — applies it before answering.

Feature map §16 asks for a "minimum-threshold before display" and names no
number. `review.min_reviews_for_display` defaults to **3**: the smallest count at
which one outlier does not decide the average.

Two properties are deliberate and are asserted as a property test:

- Below the threshold, `rating` is `null` and **`reviewCount` is still the
  honest number**. Hiding both would make "no reviews yet" and "two reviews, not
  enough to average" look identical, and the second is a thing a reader can act
  on.
- The average is rounded to one decimal place _in the function_, so a card
  showing `4.3` and one showing `4.333333333333333` cannot both exist.

`ReviewAggregateService` has **no method that answers a raw average**, which is
what makes the threshold impossible to skip rather than merely documented. The
one place both are visible is `/admin/reviews/aggregates/:entityType/:entityId`,
because the point of that console is to see what the threshold is withholding.

## 4. The aggregate is materialised and recomputed, never incremented

**Decision.** `review_aggregates` holds `rating_sum`, `review_count`, a
histogram and `recommended_count` per entity, rebuilt from the entity's
published reviews **in the same transaction as the write that moved it**.

Three sub-decisions:

**A sum and a count, not a stored average.** Adding a review to a stored mean
needs the count anyway, and recomputing from the sum is exact where repeatedly
re-averaging a rounded number is not.

**Materialised, not computed per read.** `SRCH-1`'s `minRating` filter and rating
sort need the number _in the OpenSearch document_, and a result page would
otherwise aggregate twenty times.

**Recomputed, not incremented.** An increment would be cheaper and would be
wrong the first time a transaction retried, a review moved from `pending` to
`published`, or a moderator removed one — and wrong in a way nothing detects,
because there would be nothing left to compare against. It is the opposite trade
from `product_stats`, whose debounced job is right for a counter nobody reads for
correctness and wrong for a rating a business will complain about within the
hour.

The `CHECK (rating_sum BETWEEN review_count * 1 AND review_count * 10)` is what
catches a recomputation that counted a rating twice.

## 5. Two seams, and why each is its own registry

`modules/content` may read no other module's tables. It needs two answers about
every reviewable or savable entity — _is this visible to this viewer_, and _may
this principal act as its owner_ — so:

**`ContentSubjectRegistry`**, the `MediaOwnerRegistry` shape: the module owning
the entity registers a contributor in its own `onModuleInit`, an entity type
nobody has claimed refuses everything, and a contributor that throws denies.

**It is deliberately not `MediaOwnerRegistry` itself**, even though the two
would give identical answers today. They ask _different questions that happen to
share an answer_: "who may upload a photo to this listing" is content
management, "who may reply to a review of it" is reputation. The day a
deployment separates them, one registry would have to grow a second method — and
until somebody noticed, the reply permission would have changed silently with
the upload one. The vocabularies differ too: media hangs off `profile` and
`review`, neither of which is reviewable.

`canActAsOwner` failing closed has a consequence worth stating: it _allows_ a
review when `review.self_review_allowed` is false, because the caller reads a
`false` as "not the owner". A business owner can therefore review their own
listing while the `business` module is unwell. That is the lesser of two harms —
the alternative is refusing every review of every business during an outage — and
it is asserted by a test so it stays a decision.

Going the other way, `ContentModule` exports two narrow ports and no services:

| Port                      | Asked by                  | Answers                                    |
| ------------------------- | ------------------------- | ------------------------------------------ |
| `REVIEW_AGGREGATE_LOOKUP` | P21's search contributors | the rating a card shows, threshold applied |
| `CONTENT_QUICK_ACTIONS`   | P20's card actions        | save this, rate this                       |

**`CONTENT_QUICK_ACTIONS` is a synchronous port rather than a domain event**, and
CLAUDE.md allows both. What decides it is that both operations can _refuse_: a
wishlist tap that silently hit a collection limit would leave a filled heart on a
card that was never saved, and a rating outside the configured scale has to be a
400 on the request that sent it. An event is fire-and-forget and can answer
neither.

The effect runs **before** the Cassandra log, and the ordering is the point. The
log is the record of the tap and the collection or review row is the record of
the effect; if the effect was refused there was no tap to record, and a counter
that moved for an action the user was told had failed is a number that means
nothing.

## 6. `user.registered`, and how the two default collections come to exist

**Decision.** A new domain event, published by `modules/identity` after each of
its three creation transactions commits, consumed by
`CollectionDefaultsService`.

TASK-022's first acceptance criterion is that the defaults exist _on
registration_. `modules/content` may not read `users` and `modules/identity` may
not know that collections exist, so an event is the only mechanism CLAUDE.md
leaves. It is the one event name in `DOMAIN_EVENT_NAMES` that no design document
writes down, and that is recorded in PRD §12.

The alternative considered and rejected: **lazy creation on first read alone**.
An account that never opens the collections tab would never have them, and
`COL-2` gifts _from_ a shared Wishlist — a person can be sent a gift link before
they have ever looked at one.

What ships is **both**, because they cover different failures:

- the event handler, for an account that never opens the tab;
- `CollectionService.listMine` calling the same insert, because an at-least-once
  bus is also an at-_eventually_ bus and a client that registers and lists in the
  next breath must not see an empty page — and because it backfills every account
  created before this prompt, with no migration.

Both are safe because the insert is `ON CONFLICT DO NOTHING` against
`UNIQUE (owner_id, kind) WHERE kind <> 'custom'`. There is no `SELECT` first, so
there is no window between a check and a write for a redelivery to race into.
**That partial index is the actual guarantee**; the code merely uses it.

The payload carries `userType`, country and the door the account came in by, and
nothing that goes stale or is PII — a Redis Stream is a place messages sit for
days.

## 7. Three collection visibilities

Feature map §18 says `public/private, share, follow`, which is two things that
are not the same. A share link that only works for a _public_ collection is not a
share link, and a collection that becomes discoverable the moment it is
shareable is a privacy surprise.

|            | Reachable             | Listed | Followable |
| ---------- | --------------------- | ------ | ---------- |
| `private`  | owner + collaborators | no     | no         |
| `unlisted` | anybody with the link | no     | no         |
| `public`   | anybody               | yes    | yes        |

**An `unlisted` collection is reachable only through
`GET /collections/shared/:shareSlug`**, never by its id — otherwise the slug
would be decorative.

**The slug is minted, never derived**: 128 bits of `randomUUID`, not a hash of
the id or the name. A derivable slug is one anybody can compute for a collection
they were never shown. Revoking sets the collection private and **nulls** the
column; sharing again mints a **new** slug, so somebody who kept the old URL does
not get back in. `CHECK (share_slug IS NULL OR visibility <> 'private')` makes
that a database property.

Only the **owner** is told the slug in a response. A collaborator can already
reach the collection; handing them the link would let them re-share something the
owner shared with them alone.

## 8. What a collaborator may do

Feature map §18 names two operations — "collaborative (invite/remove)" — and no
rungs. So: a collaborator manages **items** (add, annotate, remove, including
items the owner added); the collection itself — its name, its visibility, its
collaborator list, its existence, its share link — stays the owner's.

There is **no stored `role` column**. The owner is `collections.owner_id` and is
never a row in `collection_collaborators`; a role column would have one legal
value today and would be an invitation to add a co-owner nobody asked for — a
person who could hand somebody else's collection away.

The two default collections **cannot be deleted**. A person who deleted their
Wishlist would be a person `COL-2` cannot gift to, and the next read would
silently make them a new empty one — which looks like the list was lost rather
than removed. Emptying it is what they meant.

## 9. Owner replies, and the private one

`review_replies.visibility` is `public | private`, and it is **fixed at
creation** — a private note the owner could later publish would be a promise
broken after the fact, which is why `ReviewReplyUpdateSchema` carries only a
body.

A private reply reaches its author, the review's author and a moderator working
the queue, and nobody else. That filter is applied **once**, in
`ReviewService.decorate`, rather than by each caller: doing it per call site is
how one endpoint eventually leaks one.

It is **not a DM**. `SOC-1`'s conversations are P24's, and threading an owner's
reply into an inbox that does not exist yet would be inventing a requirement.

`review.replies_per_review` defaults to **2** — one public answer and one private
note. Feature map §16 describes a reply as the owner's response, singular, and a
thread of twenty from a business under a one-star review is a fight rather than a
reply.

## 10. Where P22 refused to decide

**No recommendation algorithm.** `reviews.recommended` defaults `true` and
nothing in this prompt sets it false. `REV-2`'s fake-review detection is P85's,
and a heuristic invented now would be a threshold no document states. The column
and the count exist so P85 changes a service and not a schema.

**No Review of the Day**, for the same reason.

**No feedback vocabulary.** The "what people liked / went wrong" taxonomy is two
new `CONTENT_CATALOGS` (`review_liked`, `review_went_wrong`), shipped **empty**.
On a fresh platform the only legal value is no tags at all, which is the honest
state: an administrator has not written the vocabulary. Both are validated
against `catalog_items` rather than against a list in code.

**No ranking.** `default` sorting is helpful votes then recency, which is the only
ordering the documents' words support; feature map §16 gives the "Ranking
algorithm" to the Super Admin and states no rule, and P83 owns ranking.

**Nobody is notified of a new review yet.** `ContentSubjectRegistry` answers
_whether_ a principal may act as an entity's owner and cannot enumerate who they
are — asking it to would mean `modules/content` holding a list of every module's
team model. P44 builds the business inbox and owns the fan-out; until then the
trigger fires with no recipients, which `NotificationsService` records rather
than silently dropping.

## 11. The review list is offset-paged, not cursor-paged

**Decision.** `ReviewQuerySchema` carries `offset` and `limit`, and the response
carries `total`.

`PageQuerySchema`'s cursor is the right shape for the masonry, whose ordering is
a score and whose list is unbounded. It is the wrong shape here: `REVIEW_SORTS`
offers `highest` and `lowest`, whose key is a rating with five distinct values —
a keyset cursor over that has to carry the tiebreaker and still cannot skip
cheaply, while a review list is a page or two deep in practice.

The first draft of the schema carried a `cursor` field that nothing read, with
`ReviewService.list` pinned to `offset = 0`. The self-review found it: a field a
client could send that silently did nothing, on a list that could therefore
never go past its first page. Recorded here because "a catalogued field nobody
consumes" is the failure shape, not the specific field.

## 12. Two things the running stack found that no test did

**The editorial slot's location was `ON DELETE SET NULL`, which made deleting a
city fail.** `CHECK (kind <> 'city' OR location_id IS NOT NULL)` and `SET NULL`
are incompatible: nulling the column on a `city` slot violates the check, and
PostgreSQL then refuses the _location's_ deletion — an editorial pin blocking a
geography edit. It is now `ON DELETE CASCADE`, which is also the better rule on
its own terms: a slot scoped to a place loses its meaning when the place goes,
and silently widening a city pick to the whole platform is a promotion nobody
chose. This is a deliberate divergence from `search_featured_slots`, which has no
`kind` and therefore no slot that must name a place.

Found by `test/integration/content.integration.test.ts` against a real
PostgreSQL, which is exactly the class of thing the integration suite exists for.

**`GalleryController.list` was `@Public()` _and_ `@CurrentUser()`, which cannot
both hold.** The decorator throws a 401 when `request.user` is absent — the
ordinary case for a logged-out visitor — so every anonymous read of a business's
photos had been a 401 since P17, while the controller's header said the opposite.
P22 hit the same trap while writing the public collection and review reads, went
looking, and confirmed it against the running API. Fixed to `@Req()`, with a
regression test that passes a request carrying no user.

---

## Consequences

- `modules/content` now has three of its four PDD §4 areas. `QA-*` is P83's.
- Two registries and two ports are the module's whole outward surface. P42 and
  P43 make `group` and `event` reviewable by registering one contributor each;
  nothing in `modules/content` changes.
- Twelve new tables, twenty new config keys, three new domain events, two new
  content catalogues, three notification templates with copy.
- `REV-2` (P85) changes `ReviewService` and no schema. `COL-2` (P76) finds the
  Wishlist by `kind`. P44 fills the new-review fan-out.
- The rating on a search card is live: a new review reindexes its entity through
  the `review.created` CDC handler, and a **rating edit** reaches the index on
  the next write to that entity or the next reindex — deliberately, because
  making every edit a document rewrite would put an unbounded fan-out on a path
  that must stay small.
