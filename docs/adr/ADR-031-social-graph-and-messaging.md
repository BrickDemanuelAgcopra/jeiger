# ADR-031 — The social graph, messaging, and the two WebSocket namespaces

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P24 · TASK-024
**Requirements:** `SOC-1`, `INB-1` · **Design:** PDD §4 `social`, §5.1, §14 · Feature map §19, §24, §32

## Context

`modules/social` was an empty scaffold. `SOC-1` asks for friends, followers,
block/report and one-to-one and group DMs with read state, archive, mute, rate
limits and retention; `INB-1` asks for a unified business inbox. PDD §5.1 splits
the data across two stores by name — `conversations` in PostgreSQL, `messages`
and `conversation_timeline` in Cassandra — and PDD §14 names two WebSocket
namespaces and nothing else about them.

Three seams built by earlier prompts were waiting for this one, and each is
evidence the shape was agreed in advance rather than invented here:
`ViewerRelationRegistry.isBlocked` (P18, which names P24 in its own header),
`ProfilePrivacy.dmControl` (P18, documented as _"enforced in `modules/social`"_),
and the catalogued-but-unfired `business.message` template (P09).

## Decision

### 1. A friendship is one row per pair; a follow is one row per direction

`friendships` is keyed `(user_low_id, user_high_id)` with
`CHECK (user_low_id < user_high_id)`, normalised by `friendshipPair()` in
`@jeiger/contracts`. Three things follow: "are we friends" is one lookup rather
than two, two people cannot each hold a pending request to the other (the second
insert collides on the primary key), and unfriending and re-requesting reuse the
row so a cool-off has something to measure from.

`follows` is `(follower_id, target_type, target_id)`. Following is something one
party does and the other is not asked about, so there is no state and no
negotiation, and unfollowing is a delete.

**Consequence.** A friendship row is not oriented: which side of it an account
is on is a property of the ids. Every list query projects "the other person"
with a `CASE`, and two indexes exist where one would do.

### 2. A block is stored directionally and applied symmetrically

`user_blocks` records who blocked whom, because unblocking has to be
unambiguous. Every _read_ asks whether a row exists in either direction, which
is the only reading that satisfies feature map §19's "hides both directions
everywhere".

Placing a block **deletes** the friendship and both follows in the same
transaction. The friendship is deleted rather than moved to `removed`, and that
is the decision worth arguing: `removed` is a state a later request may reopen
after the cool-off, and a blocked pair must not keep a row with a path back to a
friendship neither of them asked for again. Unblocking gives you a stranger, not
your friend back.

**A block is never disclosed.** A blocked account's profile, conversation or
follow attempt answers exactly like an id that was never real — a 404, never a 403. `SOCIAL_GRAPH` has no method that could tell the two directions apart, and
`social.blocked` carries a sorted pair and no reason.

### 3. `SOCIAL_GRAPH` is the whole exported read surface

Feature map §19 requires a block to hide both directions in search, dating,
groups and events — four modules that may not read `user_blocks`. The port
answers three questions (`isBlockedEitherWay`, `blockedIdsFor`, `areFriends`)
and explains nothing.

The `social.blocked` domain event exists **as well as** the port, and the
distinction is the reason both are needed: a module that asks at query time uses
the port, while a module holding a _derived_ copy of the graph — P65's
`people_index` documents, a cached candidate list — cannot, because a block has
to take effect on an index built yesterday.

### 4. `dmControl` is split across two modules because neither can answer it

`PROF-5` stores `anyone | matches | friends | none` on the profile. Of the four,
`modules/social` can answer only `friends`; `matches` is P65's table, which
`modules/profile` already reaches through `ViewerRelationRegistry`. So
`MESSAGING_POLICY` is a port `profile` exports: `social` supplies the one fact it
owns and asks for a decision.

It **fails closed on an error** and **falls back to the shipped default on an
absence**, and the difference between those two is not pedantry.
`ProfileStore.ensure` writes the row lazily, so a brand-new account has none;
reading that as "expressed no preference, deny" made every fresh account
unmessageable, which is exactly the outcome
`DEFAULT_PROFILE_PRIVACY.dmControl = 'anyone'` exists to prevent. A store that
*threw*, on the other hand, cannot say what the setting is, and delivering a
message the recipient forbade cannot be taken back. Sending a first message by
hand against a running API is what found this.

`dmControl` governs _opening_ a direct conversation and nothing else. A group
somebody adds you to is governed by who may add you.

### 5. `dm.unlimited` lifts a cap; it does not gate a route

`FEATURE_KEYS` has one messaging key and feature map §29 sells it as
_unlimited_ DMs — so gating `POST /conversations/:id/messages` with
`@Requires('dm.unlimited')` would refuse every free account's first message.
Instead `MessageService` calls `EntitlementResolver.can(..., { consume: false })`
— the full PDD §6 pipeline, all six steps — and its answer decides whether
`messaging.free_dm_daily_limit` applies. A refusal for _any_ of the six reasons
means the cap applies, which is right in every case: none of them is a reason to
grant an unlimited allowance.

The refusal is therefore a **429** with `retryAfterSeconds` in the envelope's
`details`, not a 403 with an upgrade path. A client that wants to render an
upsell asks `GET /me/can?feature=dm.unlimited` like every other capability.

### 6. Three Redis buckets, and they fail in two different directions

`messaging.new_conversation_rate` (first contact — the bucket that actually
costs a spammer), `messaging.message_rate` (a compromised account flooding
people it already talks to) and `messaging.free_dm_daily_limit` (the commercial
ceiling above).

`INCR` first and refuse on the result, then `DECR` — so being refused does not
itself consume allowance, which would otherwise let a retrying client push its
own reset away.

The two **safety** buckets fail **closed**: a control that opens when its store
is unreachable is a control an attacker can arrange to be absent. The
**commercial** ceiling fails **open**, because an outage that refused every free
account's messages would look like a billing failure. Getting either backwards
is invisible until the day it matters, which is why both are asserted.

### 7. The message store is four Cassandra tables, and only two are PDD's

`messages` is the thread, partitioned `(conversation_id, YYYY-MM)`: a month
rather than a day because a thread is read in pages of tens and a day-bucketed
quiet conversation would need a query per day to fill one page, and bucketed at
all because a partition per conversation grows without bound.

`messages_by_user` is the same facts keyed by the sender. Cassandra deletes only
by primary key and the thread's key is the _conversation_, so without it an
`AUTH-6` erasure could not find a person's messages — the failure CLAUDE.md
names as happening _silently_. It carries no body: an index into the thread, not
a second copy of private text.

`message_client_tokens` makes a retried send idempotent, with a 24-hour TTL
because a dedupe window is a window.

`conversation_timeline` is the inbox, plus **`conversation_timeline_position`**,
which is not optional: `last_message_at` is a _clustering_ column and cannot be
updated in place, so bumping a conversation is delete-then-insert and the delete
needs the old value. Without the position table an inbox shows one conversation
once per message ever sent to it.

### 8. The inbox is two stores, with a relational fallback

The **ordering** comes from Cassandra (one partition read) and the **rows** from
PostgreSQL, which is also the truth about membership — so a conversation the
person has left is dropped after hydration rather than before. When the timeline
is unavailable the inbox falls back to the relational join and sort: slower and
correct, which is the right trade for a read, because a person whose inbox will
not open cannot use the product.

### 9. The socket delivers; it does not write

`/ws/chat`'s entire client vocabulary is join, leave and typing. **Sending a
message is a `POST`**, so it goes through the same validation pipe, entitlement
check, rate limiter and idempotency handling as every other mutation; a socket
that could write would be a second, thinner write path to the same table.

Authentication is `IdentityService.authenticate()` — the same call the HTTP
guard makes, which `jwt-auth.guard.ts` anticipated by name. Every failure is the
same disconnect, before the socket can join anything. Joining is re-authorized
every time, because a room name is a conversation id and therefore guessable.

Typing is broadcast and forgotten: no table, no log line, no Cassandra row.
"Was typing at 03:14" is behavioural data nobody asked to produce.

`JeigerIoAdapter` sets CORS from `CORS_ALLOWED_ORIGINS` (a decorator cannot read
an environment value) and attaches `@socket.io/redis-streams-adapter` on a
_duplicated_ connection — the streams adapter rather than the pub/sub one
because pub/sub needs a dedicated subscriber connection, and duplicated because
its `XREAD` blocks and would otherwise sit in front of the event bus's own
`XREADGROUP`. A missing Redis logs and runs single-node rather than failing
boot.

### 10. A business inbox thread's status is partly the system's

Feature map §24's taxonomy is `new → open → replied → archived | spam`.
`replied` is set by the platform when somebody on the business side answers and
is **refused** as a manual assignment: a team that could set it by hand would be
a team whose "unanswered leads" number means nothing. A customer writing again
re-opens an `archived` or `replied` thread; a `spam` thread does not move on a
reply, because filing something as spam is a decision a person should undo
deliberately.

The team is `permission.inbox.manage` at the business's scope — P13 catalogued
that permission for exactly this row — resolved through `RbacService` and never
by reading a business table. Participant rows are a **snapshot**: a new
colleague is added when the inbox is opened, and one who has left keeps their
rows, because a thread is a record of who was in a conversation.

The anti-spam heuristic **files rather than refuses**, and ships **off**. §24
asks for "anti-spam" and states no thresholds; a heuristic that shipped on would
decide, on day one, that some real customer enquiries are spam — with the
business never seeing them. Filing is recoverable; refusing is not.

### 11. Retention is per conversation, and does nothing until configured

`messaging.retention_days` has **no catalogued default**, because no design
document states a period. `ConfigStore` refuses the key until an administrator
sets one, and the sweep reads that refusal as "keep everything".

When a period _is_ set, the unit of deletion is a conversation whose last
message has aged out — every month-partition of it, then the relational row.
Cassandra deletes cheaply only by partition, and a sweep writing a tombstone per
message would turn a retention run into a compaction problem. The consequence,
stated rather than hidden: an active thread keeps its whole history and a
dormant one loses all of it.

### 12. Attachments hang off the conversation, not the message

A client uploads before it sends, so at upload time the message does not exist
and cannot be the owner. `MEDIA_OWNER_TYPES` gains `conversation`, and both of
`MediaOwnerRegistry`'s questions — may this principal attach, may this viewer
look — become "is a participant". `MessageService` then requires every
attachment id to be one the conversation already owns, which is what makes
attaching somebody else's photo by id impossible.

## Consequences

- **Four modules can honour a block before they exist.** `SOCIAL_GRAPH` and
  `social.blocked` are the two shapes a consumer needs, and both ship now.
- **Every profile read in the platform now considers a block**, in both
  directions, which was not true of any read before this prompt.
- **No consumer DM or friend request produces a notification.** Feature map
  §32's six trigger families contain no template for either, and inventing copy
  for an uncatalogued key is what CLAUDE.md forbids. The `/ws/chat` push and the
  unread count carry the feature; PRD §12 question 84 records the gap.
- **`api-worker` holds no gateway**, so the two broadcaster tokens bind to
  explicit no-ops there. `MessageService` depends on three methods rather than
  on whether it happens to be running somewhere with a socket server.
- **The four stores are thinly unit-covered and heavily integration-covered**,
  the `session.service.ts` position P10 recorded: every branch in them is a
  database semantic, and a fake ORM would raise a number without raising
  assurance.

## References

- PRD `SOC-1`, `INB-1`; PRD §12 questions 84–88
- PDD §4 `social`, §5.1, §14
- Feature map §19, §24, §29, §32, §38
- ADR-002 (Cassandra keyspaces), ADR-014 (central settings), ADR-016
  (notification engine), ADR-019 (data rights), ADR-025 (profile privacy),
  ADR-027 (`product_action_log`, the two-table argument), ADR-029 (collections
  and reviews, the 404-not-403 argument)
