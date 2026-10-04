# `dating` module

**PRD areas:** `DATE-*` · **Opened by:** P65 · TASK-065 (`DATE-2`) · **Extended by:** P66 · TASK-066 (`DATE-1`), P87c · TASK-087c (`EVT-10`) ·
**Source of truth:** PDD §4, §10 · ADR-073 · ADR-074

Swipe feed (**here**, P66), candidate ranking (**here**, P65), matching rules (P67), Liked You, Notes,
SuperSwipe, Spotlight, Discover (**here**, P68), Snooze and Incognito (**here**, P71), Bee (**here**, P105b).

## What P65 built

```
dating.module.ts                    api-core + api-worker: the engine, the filters, the controllers, erasure
dating-index.module.ts              the indexer: the `people` document source and the visibility registry
dating-preferences.module.ts        the one table, shared by both
index/people-search.contributor.ts  claims `people` in SearchDocumentRegistry, over DATING_PROFILES
index/people-document.builder.ts    pure: facts + preferences + visibility + fast_track → SearchDocument | null
index/candidate-visibility.registry.ts   P71's `'snooze'` registers `hiddenAmong`; a throw hides (Incognito is read-time)
candidates/people-query.builder.ts  pure: hard / basic / advanced+ethnicity layers → an OpenSearch body
candidates/candidate-engine.service.ts   Date Mode → exclusions → cache → retrieve → rank → relax → page
candidates/candidate-cache.ts       dating_candidates:{viewer}:{seed}:{fingerprint}, every method swallows
candidates/candidate-exclusion.registry.ts   P66's passes and P67's matches register; a throw fails the page
candidates/incoming-likes.port.ts   INCOMING_LIKES — the `likedYou` term; NoIncomingLikes until P66
preferences/                        dating_preferences (entity, store), the filters service and its controller
```

## What P66 built

```
swipes/dating-swipe.entity.ts        dating_swipes: one row per pair, two CHECKs, a backtrack is undone_at
swipes/swipe.store.ts                every write under the actor advisory lock; a like under the pair lock too
swipes/swipe-log.service.ts          swipe_actions + swipes_by_target (core keyspace): append, historyOf — nothing else
swipes/like-quota.service.ts         QuotaService under LIKE_QUOTA_COUNTER_KEY; the ceiling across planIdsOf; unset refuses
swipes/swipe.service.ts              mode → target → block → quota → transaction → afterCommit (log, dating.swiped)
swipes/swipe-likes.reader.ts         one reader behind INCOMING_LIKES (the likedYou term) and DATING_LIKES (P67)
swipes/swipe-exclusion.contributor.ts   'swipes' in CandidateExclusionRegistry: every live swipe, like or pass
swipes/me-dating-swipes.controller.ts   POST /me/dating/swipes (waived universal), POST …/backtrack (dating.backtrack), GET
swipes/admin-dating.controller.ts    GET /admin/dating/feed-rules (permission.dating.read): explained, not edited
swipes/dating-staging-seed.contributor.ts   writes nothing; reports dating.daily_like_quota deferred
```

## What P67 built

```
matches/match.entity.ts             matches: one row per pair (user_a < user_b UNIQUE), a rematch reactivates it, unmatch is terminal
matches/match.store.ts              every write under the pair advisory lock then FOR UPDATE; the two RETURNING CTEs; counterpartsOf, runningFor, pausedFor
matches/match.service.ts            re-verify → decide the mover and the bypass → insert → attach the chat (the effects run once) → timers, extend, rematch, unmatch, pause/resume
matches/match-projection.ts         pure: the row as one viewer sees it; a lapsed deadline reads `expired` before the job runs
matches/match-created.listener.ts   dating.swiped {mutual} → createFromMutualLike; a failed create is rethrown (redelivered)
matches/match-first-move.listener.ts   message.sent (kind match) → recordFirstMove — the backstop behind the send path's afterSent
matches/match-mode.listener.ts      user.mode_changed → pauseFor / resumeFor
matches/match-chat.gate.ts          the `match` kind's rules for social's ConversationRulesRegistry: maySend, afterSent
matches/match-contributors.ts       'matches' in CandidateExclusionRegistry; isMatch (active only) in ViewerRelationRegistry and DateEventMatchRegistry
matches/match.jobs.ts               the dating-match queue: match-expire, match-expiring, matchJobKey
matches/dating-match-jobs.module.ts   the worker (api-worker alone); an unknown job name fails
matches/me-dating-matches.controller.ts   GET /me/dating/matches, GET /:id, POST /:id/extend (dating.extend), /rematch (dating.rematch), /unmatch (waived universal)
swipes/admin-dating.controller.ts   + GET /admin/dating/match-rules (permission.dating.read): explained, not edited
```

## What P68 built

```
consumables/dating-consumables.store.ts   dating_like_signals, dating_spotlights, dating_discover_sets; Liked You's population query
consumables/signal.service.ts            SuperSwipe and Note: the like's checks → the Note's length and review → WALLET.spend → like + signal under both locks → log, dating.swiped {signal}, the notice
consumables/note-review.registry.ts      Review Before You Send's hook (P71 registers): none registered allows, strictest wins, a throw blocks
consumables/liked-you.service.ts         full vs blurred by can('dating.liked_you.full'); the blurred shape carries no identifying fact
consumables/spotlight.service.ts         a queued window per credit; refused 503 before spending while its two keys are unset
consumables/discover.service.ts          one stored set per Discover day, drawn by CandidateEngine.recommend
consumables/dating-discover-jobs.module.ts   the dating-discover warm-up (api-worker alone)
consumables/me-dating-consumables.controller.ts   /me/dating/{superswipes,notes,spotlight,liked-you,discover}
swipes/admin-dating.controller.ts        + GET /admin/dating/consumable-rules (permission.dating.read): explained, not edited
```

- **What a SuperSwipe or a Note is**: the pair's like plus a signal row (`signalDecision`), spending a `WALLET`
  credit and no daily like; `dating.swiped` is published with `action: 'like'` and the `signal` beside it.
- **Who sees whom in Liked You** is `LikedYouService`; the shape is the server's decision.
- **Who is boosted** is `dating_spotlights`, read by `CandidateEngine` into `rankCandidates`' `spotlight` fact.
- **What Discover shows** is the stored set for the day `discoverDayOf` names.

## What P69 built

```
share-date/date-share.entity.ts          date_shares (hash only, one live row per dater and event) and date_share_contacts (sealed)
share-date/date-share.store.ts           the lock, revoke-live, insert, lookups, the manager's keyset page, AUTH-6
share-date/date-share-token.ts           256-bit token, SHA-256 hash, the /share/date?t= URL from notification.web_base_url
share-date/date-share.service.ts         mint (flag, eligibility, cap, seal, revoke-then-insert, tell contacts), mine, revoke, the live view, change notices
share-date/share-date-change.listener.ts event.updated (details, schedule) and event.cancelled → dating.share_date_updated, no link
share-date/share-date.controller.ts      /events/:eventId/share-date (universal waiver) and the public /share-date?t=
share-date/admin-share-date.controller.ts   /admin/dating/share-date-rules, /share-dates (read), /share-dates/:id/revoke (permission.dating.manage)
matches/match-contributors.ts            + activeCounterpartOf in DateEventMatchRegistry (Suggest a Date)
```

- **What a Share Date shows** is decided on every read from `EVENT_DATE_FACTS` — never stored — and its expiry is
  `shareDateExpiresAt` over the live slot. Who may share is `shareDateEligibility`; "the match" is
  `shareDateCounterpart`.
- **Who is told** is `date_share_contacts`, opened only to send; the manager and the export never open them.

## What P70 built

```
matches/match-verification-request.service.ts  "ask match to verify": an active match's seat, once per match and asker
matches/me-dating-matches.controller.ts         + POST /me/dating/matches/:matchId/verification-request (universal)
```

- The request row cascades with the match; the export lists it (`MatchStore.verificationRequestsFor`).
- A Travel Mode dater is placed at the destination by `DATING_PROFILES`, so candidates and the people document
  follow without anything here knowing what travel is.

## What P71 built

```
visibility/dating-visibility.entity.ts / .store.ts / .module.ts   dating_visibility, shared with the indexer
visibility/dating-visibility.service.ts   snooze (durations, status, flag) → pause, event, snooze-end; wake; lapse; incognito on/off; plan re-check
visibility/snooze-visibility.contributor.ts   'snooze' in CandidateVisibilityRegistry (indexer): searchable: false
visibility/visibility-contributors.ts      'dating' in LeaderboardVisibilityRegistry (Incognito); 'review_before_send' in NoteReviewRegistry; subscription.changed
visibility/me-dating-visibility.controller.ts   GET /me/dating/visibility; PUT/DELETE snooze (universal / self-service); PUT incognito (dating.incognito) / DELETE
candidates/candidate-engine.service.ts    + hiddenFrom: snoozed to all, incognito unless they liked the viewer — every page, and Discover
matches/                                   pauseFor(…, 'snooze'); resumeFor needs both in Date Mode and unsnoozed; counterpartAway; snooze pause writable
matches/match-verification-request.service.ts   + the chat line through MATCH_CHATS.postVerificationRequest
```

- **Who is hidden by Snooze or Incognito** is `visibleToViewer` (contracts) over `dating_visibility`, asked at read
  time on every candidate page and Discover set; the index hides the snoozed as well. A failed read fails the page.
- **Which pause a paused match is under** is read from the two people: both in Date Mode means a snooze pause
  (chat writable); resuming needs both in Date Mode and neither snoozed.

## What P87c built

```
instant-match/dating-code.token.ts      ADR-054's recipe once more: 256 bits, base64url, only the SHA-256 kept
instant-match/event-dating-code.entity.ts   event_dating_codes: one live code per person per event, single-use
instant-match/instant-match.store.ts    mint (an upsert that replaces), findByHash (scoped to the event), claim (the CTE)
instant-match/instant-match.service.ts  the flag → Date Mode → the event rules → the code → assertSwipeable → the match
instant-match/instant-match.controller.ts   POST /events/:eventId/dating-code, POST /events/:eventId/instant-matches
matches/match.service.ts                + createFromEventScan: the same mover, expiry and chat, a different origin
event/calendar/event-attendance.registry.ts   + attendingAmong, the optional hook rsvp answers (a throw refuses)
swipes/admin-dating.controller.ts       + the `instantMatch` block on GET /admin/dating/match-rules: explained, not edited
```

- **What Instant Match is**: an attendee shows a code (`POST …/dating-code`, replacing whatever
  they had) and another attendee scans it (`POST …/instant-matches`), which opens a match when both
  are in Date Mode and both are on the event's attendee list. It is **not** P68's Liked You phrase
  for liking back (PRD §12 q393), and the code is **not** P86a's attendance QR — that one admits you
  at a door and would let one attendee check another in.
- **Showing the code is the consent**, so a code is **single-use**: the holder presses nothing when
  the scan happens. Re-presenting it from the same phone answers the same match; from anybody else's
  it is 409. The alternative is PRD §12 q670.
- **A scan writes no like.** `dating_swipes` is untouched; `matches.origin` (`MATCH_ORIGINS`) and
  `matches.origin_event_id` record what it was, paired by a CHECK and fixed at creation.
- **The claim runs inside the insert's transaction** (`createFromEventScan`'s `claim` callback), so
  two people presenting one code serialise on the code row and the loser's match rolls back with it.
- **The event access rules** are `dating.instant_match_rules` (region) — the kinds and the two window
  offsets — and the switch is the `instant_match` flag, asked in the service at both acts that begin
  something. §29 sells no tier, so there is **no feature key** (q543) and both routes are waived
  `universal`.
- **Who is at the event** comes through `EventAttendanceRegistry.attendingAmong`, never `rsvps`; a
  source that throws **refuses the act** rather than answering an empty list.
- **`AUTH-6` deletes both sides of a code** — the ones an account showed and the ones it scanned —
  the way a `matches` row goes when either party does. Forgetting the scanner would null the spent
  triple (one CHECK pairs them) and make a copied code work again. The export lists the codes an
  account showed, never who scanned one.

## What P105b built

```
bee/bee.store.ts                    bee_questions, bee_answers, bee_proposals, bee_proposal_runs — SQL, the ExperimentsStore shape
bee/bee-pilot.gate.ts               in the pilot = the `bee` arm of `bee_pilot`: expose() for the actor, assignmentFor() by profile country for others
bee/bee.service.ts                  home, answers, the day's draw (pool → pilot → answers → model or fallback), every read re-asks, accept/decline
bee/bee-admin.service.ts            questionnaire CMS (audited), cohort manager (FlagsService.update), the read-only assistant console
bee/bee-data-rights.contributor.ts  answers, both sides of every proposal, draw days
bee/me-dating-bee.controller.ts     GET /me/dating/bee, PUT …/answers, GET …/proposals, POST …/proposals/:id (both writes waived universal)
bee/admin-dating-bee.controller.ts  /admin/dating/bee (dating.read), …/questions (catalog.*), …/cohort (dating.read / flag.edit)
matches/match.service.ts            + createFromBee: createFromEventScan's path (createFromOrigin) with origin `bee`
```

- **Who is in the pilot** is `BeePilotGate` and nothing else — the experiment arm contains the flag's invite list
  and countries; no running experiment is nobody (PRD §12 q1083).
- **What Bee knows about a person** is their answers to live questions — choices, never free text (q1082) — and
  what a model is shown is those labels under a tag (`C1`…), never an id.
- **Who may be proposed** is the deck's pool (`CandidateEngine.recommend`) narrowed to the pilot and a complete
  questionnaire; **who is shown a proposal** is re-asked on every read; **a match** is `createFromBee` with the
  proposal marked inside its transaction.

## The rules, in one place each

- **When two people are a match** is `MatchService.createFromMutualLike`, reached from `dating.swiped`
  and re-verified through `DATING_LIKES` and `DATING_PROFILES` (both in Date Mode). One row per pair; the
  chat is `MATCH_CHATS`; the call that attaches the chat runs the effects, so a redelivery doubles nothing.
- **Who moves first** is `firstMoveDecision` (contracts) over `match.first_move_rules` and the three
  `MATCH_RULE_INPUT_FIELD_KEYS` from `matchFactsOf`, stored on the row at creation; the shipped rule table
  is empty (either may move first) until the gender keys exist (PRD §12 q381). The **Opening-Move bypass**
  is `firstMoveBypass`: the mover holds an Opening Move under the `opening_moves` flag.
- **Who may write into the chat** is `matchChatDecision` (contracts), asked by social on every send and
  typing event through `MatchChatGate`; a paused match follows `dating.mode_off_effects.chatsWritable`.
- **When the timer ends** is `expires_at`, settled by the `match-expire` job or by whichever act reaches
  the lapsed row first (`settleDue`); the first message (`first_message_at`) ends it for good.
- **Extend** is `extendDecision` against `match.extend_limit` (unset refuses 503 `unconfigured`) adding
  `match.extend_hours`; **rematch** is `rematchDecision` (an expired match only); **unmatch** is terminal
  and may file a `TRUST_REPORTS` report after commit.
- **Date Mode off** pauses every running window of the person (`paused_at`); on resumes by exactly the
  pause, only when the other person is on too.
- **Who counts as matched** for the other modules is an **active** match (`isMatch`); the feed exclusion
  covers every counterpart whatever the status.

- **What enters the index** is decided by `DATING_PROFILES` (public answers, plus the birthdate and the
  seeking answer) and by `toPeopleDocument` (Date Mode off with `dating.mode_off_effects.hiddenFromCandidates`
  deletes; a visibility contributor hides).
- **What a query asks** is `buildPeopleQuery`. The hard layer is never relaxed. Distance always bounds
  retrieval (`search.default_radius_km`, `search.max_radius_km`).
- **How a pool is ordered** is `rankCandidates` in `@jeiger/contracts`, on `dating.weights`, under
  `candidateSeed(viewerId, utcDay)`. Deterministic per viewer per day; the cache is a convenience.
- **Which filters are premium** is `profile_fields.premium` (the nine §15 fields seeded); `ethnicity` is
  `filters.ethnicity`, confined by an `eligibility_rules` row. Both are asked through `can()` — on the
  advanced route as a refusal, at read time as a degradation.
- **Who may never be shown** is `SOCIAL_GRAPH.blockedIdsFor` plus `CandidateExclusionRegistry`, applied to
  the query and again to the cached page. The `'swipes'` contributor is every live swipe target.
- **What a swipe does to a pair** is `swipeDecision` (contracts): write, idempotent, or `already_swiped`.
- **What Backtrack undoes** is `backtrackDecision` (contracts): the latest swipe, iff a live pass; no chaining.
- **How many likes** is `LikeQuotaService`: `dating.likes.unlimited` bypasses; otherwise `dating.daily_like_quota`
  (highest across the account's plans) spent through `QuotaService` at the daily boundary in
  `quota.reset_timezone`; unset refuses. The card it was spent on comes back (`release`) whenever the write did
  not happen.
- **A backtracked card returns** through the cache (`dating.candidate_cache_seconds`); the response carries the
  `targetId` so the client puts it back on top now.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through an exported service interface or a
  domain event; they never import its store and never read `dating_preferences`.
- This module reads no other module's table: `profiles`, `profile_field_values` and `user_badges` come through
  `DATING_PROFILES`; the catalogue through `ProfileFieldService`; blocks through `SOCIAL_GRAPH`; the index
  through `PEOPLE_INDEX`.
- Every mutating endpoint carries `@Requires('<feature.key>')` or is a documented waiver (`updateBasic`
  self-service, `swipe` universal — the quota is asked service-side), and emits a domain event
  (`dating.preferences_updated`, `dating.swiped`).
- Product rules are config rows — `dating.weights`, `dating.candidate_pool_size`,
  `dating.candidate_cache_seconds`, `dating.daily_like_quota`, `dating.mode_off_effects` — never constants here.
- `swipe_actions` and `swipes_by_target` see no UPDATE, DELETE or TRUNCATE outside `AUTH-6` erasure in
  `dating-data-rights.contributor.ts`; `test/modules/dating/swipe-log.test.ts` greps for it.
- Other modules ask about likes through `DATING_LIKES`, never `dating_swipes`; about matches through
  `ViewerRelationRegistry` / `DateEventMatchRegistry` (`isMatch`, and P69's `activeCounterpartOf`) and never
  `matches`.
- P69 reads events through `EVENT_DATE_FACTS`, seals contacts through `CONTACT_VAULT`, names people through
  `PROFILE_NAMES`; `share_date.expiry_hours_after_end` and `share_date.max_contacts` are config rows.
- P87c reads the event through `EVENT_RSVPS` and the attendee list through `EventAttendanceRegistry`
  (both the event module's, both `@Global()`), and reaches the pair's own rules through
  `SwipeService.assertSwipeable` and `MatchService.createFromEventScan`; it reads no other module's
  table. `dating.instant_match_rules` is a config row, never a constant here.
- P67 reaches social through `MATCH_CHATS` and `ConversationRulesRegistry`, trust through `TRUST_REPORTS`,
  flags through `FlagsService`, the queue through `QueueService`; it reads no other module's table. Product
  rules are `match.default_expiry_hours`, `match.extend_hours`, `match.extend_limit`,
  `match.first_move_rules`, `match.expiring_notice_hours`, `dating.mode_off_effects` — never constants here.
