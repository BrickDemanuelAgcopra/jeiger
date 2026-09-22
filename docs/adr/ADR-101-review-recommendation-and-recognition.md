# ADR-101 — Review recommendation and reviewer recognition: one finding, two readers, and three rules that ship differently

- **Status:** Accepted
- **Date:** 2026-09-22
- **Prompt:** P85c · TASK-085c
- **PRD:** `REV-2`, `REV-3` · **Feature map:** §16 rows 3 and 7, §40 (`Users ▸ Elite/Recognitions`) · **PDD:** §4 `content`, §5.1, §21
- **Supersedes nothing.** Extends ADR-029 (reviews and collections), ADR-058 (the Super Organizer engine), ADR-072 (the RPS badge engine), ADR-099 and ADR-100 (the detectors whose findings this reads).

## Context

Feature map §16 has two rows and between them they name eight things:

> "Recommended vs non-recommended reviews, fake-review detection, Review of the
> Day | See | — | Recommendation algorithm, risk scoring, selection logic"

> "Reviewer recognition: Recognitions, Elite (Gold/Black), check-in badges,
> achievements, first-to-review; Super Organizer; Meetup+ badge; RPS badges |
> Earn | Earn | Rule engine, thresholds, approve/revoke, badge config"

Most of the second row is already built. `super_organizer` is ADR-058's nightly
engine, the three `rps_*` keys are ADR-072's, `meetup_plus` is catalogued
`awardedBy: 'plan'`, and both verification badges are ADR-078's. `REV-2`'s
"minimum thresholds before display" is `review.min_reviews_for_display`, applied
inside `REVIEW_AGGREGATE_LOOKUP` since P22 so no caller can forget it. What was
left is `reviews.recommended` (a column whose comment has reserved it for this
prompt since P22), Review of the Day (implemented nowhere), and the two Elite
tiers (catalogued `awardedBy: 'earned'`, with no engine and no threshold key).

Three rules, and the interesting thing about them is that they ship
**differently from one another**, for reasons this file is mostly about.

## Decision

### 1. One scan, two readers — and `content` decides its own column

P85b's `PolicyDetectorPass` already scores a review for `fake_review`, `spam`,
`scam` and `hate_harassment`, and `ReviewService.scanText` already had the
`PolicyScanResult` in hand and threw it away. Its comment named this task.

So `reviews.recommended` is written from **the same findings**, by
`ReviewRecommendationService` in `modules/content`, and nothing new is sent to
any vendor. The alternative — reading `trust_detections` back — was rejected on
a detail: `DetectionStore.record` is `ON CONFLICT DO NOTHING` on
`(detector, entity_type, entity_id, found_on)` and answers `null` when the
detector already fired for that entity today, so the second edit of a review
would have no row to read and would be indistinguishable from a clean scan.

The division of labour is the module rule, and it matters more than the
plumbing: `modules/trust` decides whether a **case** is opened, and
`modules/content` decides how it **displays its own row**. Neither reads the
other's tables.

**De-recommending is not enforcement.** A not-recommended review stays
published, stays readable, and stays in `review_count` and `rating_sum`. What
changes is `recommended_count` — the "92% recommend" figure — and eligibility
for Review of the Day. `TS-2`'s thirteen actions remain a moderator's, on the
case the detector opened. ADR-100 §2's claim is untouched: nothing in
`modules/trust` learned to act.

### 2. A negative judgement has no default; a positive one may

This is the line the three rules fall on either side of.

| Key                                | Ships                  | Why                                                                                      |
| ---------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------- |
| `review.recommendation_thresholds` | **no row at all**      | the number at which a machine decides somebody's words do not count is a policy decision |
| `review.elite_criteria`            | working numbers        | awarding a badge harms nobody, and both earlier badge engines ship numbers               |
| `review.review_of_the_day`         | a pool, and no weights | the pool is what the feature's name promises; a weight is an invented ordering           |

`moderation.thresholds` and `trust.detector_thresholds` are the two precedents
for the first, and the `review.` block of `config-keys.ts` has said since P22
that the recommendation algorithm was the one review rule it would not default.
An unset key reads as "no kind has a rule", never as an outage — the
`MediaDetectorPass.thresholds` arrangement. So a deployment that turns the
detectors on **still recommends every review** until somebody writes a number,
which is a fifth independent off-switch on top of ADR-100's four.

`group.super_organizer_criteria` and `rps.badge_thresholds` are the precedents
for the second, and both carry hysteresis for the reason a badge that flickers
night to night is worse than no badge: `review.elite_criteria` earns a tier at
`minReviews` and keeps it at `keepReviews`, with a schema `.refine` refusing the
inverted pair.

### 3. A person's decision outranks the machine's, in both halves

`EARNED_BADGES` has refused to override an administrator since P50. This adds
the same rule for reviews, and enforces it the way P70 does — as a condition on
the write rather than a read followed by a write:
`recommendation_decided_by` is set by `POST /admin/reviews/:id/recommendation`,
and both the scan path and any later pass write
`WHERE recommendation_decided_by IS NULL`. A moderator who has put a review back
has settled it, and a rescan after the author edits a comma cannot undo that.

`recommendation_kind` and `recommendation_score` are the record — kept because
a case's evidence is quoted in an appeal, and exported under `AUTH-6` because a
machine's judgement about your review is something the platform holds about you.
They are **not** on the consumer response: `recommended` is public and has been
filterable since P22, but "a model scored this 0.91 for fake_review" is an
accusation, and publishing it beside somebody's name would make the detector's
mistakes public before a moderator had looked at one.

### 4. Review of the Day is a pool and an order, stored as a key

ADR-094 §2's rule, applied for the second time. The **pool** is
`review.review_of_the_day`'s five conditions (recent, recommended, published,
long enough, good enough) and is what the feature's name promises; the **order**
is its four weights, applied inside the pool and unable to reach outside it.
With every weight zero — the shipped state — `pickReviewOfTheDay` draws on a
seed of `(day, reviewId)` and returns a **null score**, which is how a reader is
told the review was _chosen_ rather than _ranked_. "No weights" must not mean
"whichever row the planner returned first".

`review_of_the_day` stores the **review id**, never a copy — ADR-088's rule for
`date_shares`. An edited review is what the next reader sees, a moderator's
removal at lunchtime stops it being the day's review at lunchtime, and a deleted
one takes its day with it. `UNIQUE (review_id)` is "never the same review twice"
as a database rule rather than as something the selection has to remember.

**The job picks; the read never does.** `DiscoverService` draws its daily set
lazily because an empty Discover is a person staring at a blank screen; a Review
of the Day nobody has picked is a section a page does not render, and making a
public `GET` write a row would be a write per cold cache.

**There is no region column.** §16 states no market scope, and a `?region=` that
always fell back to the global row would be a lever that does nothing whatever
it is set to — worse than a missing one (ADR-094 §5). Recorded as q622.

### 5. `first_to_review` is added; check-in badges and achievements are not

§16 names three things this engine might award beyond the two Elite tiers.
`first_to_review` is a **fact** — you either wrote the first published review of
something or you did not — so it needs no threshold and is catalogued.

"Check-in badges" and "achievements" are not, and will not be until somebody
states them. **Nothing in the platform is a consumer check-in**: the restaurant
kiosk's is a host marking a party arrived, and RSVP check-in is TASK-086's.
"Achievements" names no achievement anywhere in any document. `badges.ts`'s own
rule is that a vocabulary is easier to grow than to shrink once granted, and a
badge awarded on a rule this repository invented is exactly the thing that
cannot be taken back cleanly. Recorded as q621.

### 6. `EARNED_BADGES` gains a read, because hysteresis needs one

`recognitionBadges` cannot decide without knowing what the account holds — that
is what hysteresis _is_. P50's engine reads that from its own
`organizer_reputation` row and P64's has none to apply, so neither needed it;
adding a `reviewer_recognitions` table holding three booleans `user_badges`
already holds would be a second answer to one question. So the port gains
`heldAmong(userId, badgeKeys)`, narrowed to the keys the caller owns —
`VerificationBadgesPort.holds`' shape — and it is a read: this is not a way to
enumerate somebody's badges.

## Consequences

- **A fresh deployment de-recommends nothing, awards Elite on the catalogued
  numbers, and has no Review of the Day until `review.recognition_cron` first
  fires.** The three shipped states are different on purpose and each is argued
  above.
- **`ReviewResponse` gained `updatedAt`.** `ReviewSchema` has required it since
  P22 and neither mapper sent it, so every client parsing a review with the
  contracts schema was parsing a shape the API does not answer — found by the
  first thing that wanted to embed `ReviewSchema` in another response. P51's
  rule, fourth sighting.
- **`review-recognition` is a new queue and `ContentJobsModule` a new
  worker-only module**, which means `ContentModule` exports two services for the
  first time. Both are named in the module header as the exception they are, on
  `GroupModule`'s terms.
- **A new badge key means a migration.** `user_badges_key_check` is built from
  `BADGE_KEYS` and a long-lived database keeps the list it was created with
  (P75), so `CreateReviewRecognition` drops and re-adds it and the
  `check-catalogues` snapshot is updated in the same commit. Its `down()` fails
  while a `first_to_review` row exists, as `RpsBadgeKeys` does.
- **Two CHECKs are implications, not equivalences** (P82b): a recommended review
  may still carry the finding a moderator overruled, and refusing that state
  would refuse the override itself.
- **The recognition population is unbounded.** Every account with a published
  review inside the window is scored, one query each. `OrganizerReputationService`
  has the same shape and gets away with it because organizers are few; reviewers
  are not. It cannot be narrowed to "whose figures moved" — a review ageing
  _out_ of the window moves a figure with nobody touching a row — so bounding it
  means a shorter window or a watermark column, and both are decisions nobody
  has taken. Stated on `reviewerIdsSince` rather than left to be discovered.
- **The surfaces are TASK-085e's.** Nothing renders `recommended`'s reason,
  Review of the Day or the Elite tiers yet; §40's `Users ▸ Elite/Recognitions`
  is still the catch-all.

## References

- Feature map §16 rows 3 and 7, §40
- PRD `REV-2`, `REV-3`; §12 q620 (the numbers nobody has chosen), q621 (check-in
  badges and achievements), q622 (Review of the Day's market scope)
- PDD §21 — `review.recommendation_thresholds`, `review.elite_criteria`,
  `review.review_of_the_day`, `review.recognition_cron`
- ADR-029 (reviews), ADR-058 (the first badge engine), ADR-072 (the second),
  ADR-088 (a link that stores the key), ADR-094 §2 and §5 (pool and order, and a
  lever that does nothing), ADR-099 and ADR-100 (the detectors)
