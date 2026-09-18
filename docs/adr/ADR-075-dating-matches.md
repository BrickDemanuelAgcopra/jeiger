# ADR-075 — Matches: one row per pair, rules that are pure functions of config, a timer that is a column, and a conversation kind another module governs

**Status** Accepted · 2026-09-17 · P67 · TASK-067
**References** PRD DATE-4 · DATE-6 · AUTH-5 · PROF-5 · SOC-1 · NOT-2 · PDD §5.1 (`matches`) · PDD §10 ("Match
timers") · PDD §14 · Feature map §15 row 5 · §19 · §29 · §32 · §38 · ADR-018 (`dating.mode_off_effects`) ·
ADR-058 (`EVENT_CHATS`) · ADR-066 (a deadline is a column) · ADR-068 (reminders, `afterCommit`) · ADR-069
(`date_event.require_match`) · ADR-073 (the candidate engine) · ADR-074 (swipes, `DATING_LIKES`) · PRD §12
q7, q21, q346, q381–q387

## Context

PDD §10 gives the feature in one line: _Match timers: `matches(expires_at)` + delayed jobs; extend increments
`extend_count` up to `match.extend_limit`._ Feature map §15 row 5 adds what a person sees — mutual like →
match, a 24h first-move timer, first-move rules by gender/orientation/nonbinary, an Opening-Move bypass,
expired / extend (+72h, limit) / rematch, unmatch — and what an administrator sees: a rules engine and the
three `match.*` keys. `DATE-4` adds "all values in config tables".

Three seams were waiting on "the match": `CandidateExclusionRegistry` (`'matches'`, P65),
`ViewerRelationRegistry.isMatch` (P18: `PROF-5`'s `matches` visibility and `dmControl: matches`) and
`DateEventMatchRegistry` (P61: `date_event.require_match`, which refused every Date Event invitee until
something registered — q346). `CONVERSATION_KINDS` has carried `match` since P24 as "catalogued, not
creatable", because a dating chat without a first-move timer would be a way around `DATE-4`. P66 left
`dating.swiped {mutual}` published and `DATING_LIKES` exported for exactly this.

What the documents leave open: what the first-move rule _is_ (the option keys it would be written against
ship empty, q370); what stops the timer; what "Opening-Move bypass" means mechanically; how a chat kind whose
rules live in another module is enforced; and what happens to a running window when Date Mode goes off.

## Decisions

### 1. One row per pair; a rematch reactivates it; unmatch is terminal; the timer is a column

`matches(user_a < user_b UNIQUE, status, conversation_id UNIQUE, first_mover, first_move_bypass,
first_message_at, expires_at, paused_at, extend_count, rematch_count, unmatched_by, …)`. The unique pair is
what makes "are these two matched?" one row and what lets `SELECT … FOR UPDATE` on that row serialise every
decision about it. A **rematch reactivates the same row** (fresh window, `rematch_count` up, `extend_count`
reset) rather than inserting a second relation; an **unmatch is terminal** (`(status <> 'unmatched') =
(unmatched_by IS NULL)`, the P58 rule that a status meaning "not decided" must stop saying so). The `'matches'`
exclusion hides every counterpart whatever the status: an unmatched person reappearing in a feed cannot be
taken back (q382).

`expires_at` decides; the `dating-match` queue's `match-expire` job is its mirror. The job carries the instant
it was scheduled for and re-checks it under the row lock (P47's rule); an extend, a resume or a rematch writes
a new instant and enqueues a new job, and the stale one completes having done nothing. Any act that reaches a
lapsed row settles it first through the same method the job calls (`settleDue`), and the projection reads a
lapsed deadline as `expired` before the job runs — so nothing depends on BullMQ order. A refusal decided under
the lock after a settlement is **raised outside the transaction**, or the settlement would roll back with it.

### 2. Who moves first is a pure function of a config table, decided once, and ships as "either"

`match.first_move_rules` is `{ rules: [{ mover: {genders?, orientations?}, other: {…} }] }`, evaluated in
both directions by `firstMoveDecision` in `@jeiger/contracts`: a rule that fires one way names a mover; one
that fires both ways, no rule, or a person of an unlisted gender (the nonbinary case the feature map names)
answers "either". The default is **empty** because the `gender` and `orientation` option lists ship empty for
an administrator to write (q41, q370) — a rule against keys nobody has chosen would match nobody, and a
guess would ship as behaviour (q381). Bumble's documented rule is one row once the keys exist. The mover is
stored on the row at creation so a later profile edit does not move a match's goalposts. The rule inputs
(`MATCH_RULE_INPUT_FIELD_KEYS`: gender, orientation, opening moves) come through a new `DATING_PROFILES`
method, `matchFactsOf`, **whatever their visibility** — the birthdate argument: compared, never shown, and
`orientation` (a sensitive field) leaves the profile module only as the input to a boolean.

The **Opening-Move bypass** is "the mover holds at least one Opening Move under the `opening_moves` flag
resolved for them" (`firstMoveBypass`), also decided at creation: either may write, the timer is untouched
(q386). The **first message ends the timer** for good (`first_message_at`); no reply window follows, because
none is documented (q384).

### 3. A conversation kind another module governs: a port to open it, a registry to gate it

`MATCH_CHATS` (social, the `EVENT_CHATS` split): the dating module decides that there is a match and who is in
it; social stores the thread — one per match on `conversations_subject_key`, both `member`s, nobody `owner`.
`hide` is a leave for both (an unmatch), `reopen` a rejoin (a rematch).

What may be _written_ is asked on every send through a new `ConversationRulesRegistry` in social:
`GATED_CONVERSATION_KINDS` (`match`) name the kinds whose sends need the owner's decision, and the registry
**refuses a gated kind nobody has registered** (a locked kind with no lock is the `DATE-4` bypass the
"catalogued, not creatable" note exists to prevent) and **refuses when the contributor throws**. The dating
module's `MatchChatGate` answers with `matchChatDecision` — unmatched, expired (a lapsed column counts),
`mode_off` on a paused match unless `dating.mode_off_effects.chatsWritable` at the sender's region, and
`first_move` for the non-mover until somebody wrote. The gate comes before the shape and the allowances, so a
locked chat consumes nothing, and the chat gateway's typing relay asks the same registry — a locked chat
that showed "typing…" would leak the lock (q387). The first move is recorded from the send path's `afterSent`
hook synchronously and again from `message.sent` as the at-least-once backstop; both write once.

### 4. Creation is idempotent across a crash, and the chat's attachment is the moment the effects run

`MatchCreatedListener` subscribes to `dating.swiped {mutual}` and re-asks every precondition through the
owners' ports (`DATING_LIKES.isMutualLike`, both people's Date Mode) — TASK-061's rule, because an envelope
can arrive late — then inserts under the pair advisory lock (the lock a like takes, so a like and a match
cannot interleave) and opens the chat after commit. `attachConversation` is an `UPDATE … WHERE
conversation_id IS NULL RETURNING`, and **the call that attaches it runs the creation's effects**: the expiry
job, `match.created`, `dating.new_match` **one trigger per recipient** with the recipient in the key (the
sentence differs by seat; P60). A crash between the row and the chat is finished by the redelivered event and
never doubles a notification; a failed chat rethrows so the envelope is redelivered.

### 5. Every value is a config row; two have no default; Date Mode off is enacted here

`match.default_expiry_hours` (24), `match.extend_hours` (72), `match.extend_limit` (no default — extends refuse
503 `unconfigured`, the P66 posture, q7), `match.first_move_rules` (empty), `match.expiring_notice_hours`
(no default — no notice until set, q383). `dating.extend` and `dating.rematch` are the two quota-kind keys the
routes carry `@Requires` for; the guard spends the unit and hands it back on a refusal. `user.mode_changed`
pauses every running window of the person (`paused_at`) when `pauseMatchTimers` holds and resumes by exactly
the pause — only when the other person is on too (q385). `chatsReadable = false` is **not** enacted (q385).

### 6. The three seams, bound

`MatchRelationContributor` registers `isMatch` (an **active** match only) into `ViewerRelationRegistry` and
`DateEventMatchRegistry`, which closes q346: Date Events now admit matched pairs and refuse the rest.
`MatchExclusionContributor` registers `'matches'`. A `dating-match` worker (`DatingMatchJobsModule`, imported by
`api-worker` alone) drains the queue and fails a job name it does not know; the chart claims the queue on
`api-worker`'s KEDA trigger.

## Consequences

- **Every match ships with "either may move first"** until an administrator writes the gender keys and one
  rule row — the console explains the rule and names the editor (`GET /admin/dating/match-rules`).
- **A chat with no gate is a chat that refuses**: a deployment without `DatingModule` cannot write into a
  `match` conversation, by construction rather than by remembering.
- **An unanswered opener never expires** (q384) and an unmatched pair never returns to a feed (q382); both are
  recorded as questions, not defaults chosen silently.
- **Extends and the expiring notice are off** in every environment until the two undefaulted rows exist; the
  staging seed reports both `deferred`.
- **A migration touching another module's table is its own file** (`DatingMatchNotificationCopy` beside
  `CreateMatches`), so a dating-only integration suite applies the table alone — the first run against the
  P66 suites found the combined migration reaching for `notification_templates`.

## Rejected

- **A `reply` timer after the first move** (Bumble's 24h-to-reply): no document states it; recorded as q384.
- **A second row per rematch** (a history of matches): the unique pair is the invariant every registry asks
  about, and a history belongs in an append-only log if one is ever wanted.
- **The gate as a branch in `MessageService`** reading `matches`: the module rule forbids it, and a registry
  keeps a composition root without the dating module resolvable while still refusing the kind.
- **Storing `chatsReadable` as a hidden thread**: a leave the resume could not undo without a second column.
