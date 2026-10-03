# `social` module

**PRD areas:** `SOC-*`, `INB-1` · **Implemented by:** P24 · TASK-024 ·
**Source of truth:** PDD §4 `social`, §5.1, §14 · Feature map §19, §24 ·
**Decisions:** [ADR-031](../../../../../docs/adr/ADR-031-social-graph-and-messaging.md)

Friends, followers, blocks and reports; one-to-one and group conversations with
read state, archive, mute, leave, spam limits and retention; the business inbox;
and the two WebSocket namespaces PDD §14 names.

## What is here, and what is named elsewhere

| Slice                                                                  | Where                                             | Prompt |
| ---------------------------------------------------------------------- | ------------------------------------------------- | ------ |
| Friends, followers, blocks, reports                                    | `friends/`, `follows/`, `blocks/`                 | P24    |
| Conversations, messages, attachments, retention                        | `messaging/`                                      | P24    |
| Business inbox: status taxonomy, search, anti-spam                     | `inbox/`                                          | P24    |
| `/ws/chat`, `/ws/notifications`                                        | `gateways/`                                       | P24    |
| `SOC-2` chat extras, Review-Before-You-Send                            | `messaging/extras/`, `messaging/review/`          | P71    |
| `SOC-4` event comments, group discussions                              | `modules/event`, `modules/group`                  | P50    |
| `SOC-4` the Talk forum — threads, replies, report, Content ▸ Talk      | `forum/`                                          | P88b   |
| `SOC-4` event chat — the `event` conversation                          | `messaging/event-chats.*` + `modules/event/chat`  | P50    |
| `INB-1` venue and theme-product routing into this inbox                | `inbox/business-threads.*` + `modules/restaurant` | P44    |
| `INB-1` filtering the inbox by what a thread is about (`subjectType`)  | `inbox/`, `messaging/conversation.store.ts`       | P54    |
| `INB-1` AI lead summary (`conversations.ai_summary`, already a column) | `modules/ai`                                      | P84    |
| `SOC-3` voice and video calls — API, signalling, relay credentials     | `calls/`, `gateways/chat.gateway.ts`              | 104a   |

## The seams this module exports (P71: nine)

`@Global()`, so a consumer injects one of these and imports nothing.

| Export                      | Asked by                                                                         | Answers                                                                                                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BUSINESS_THREADS`          | `restaurant` (P44), `services` (P84b)                                            | open a venue-request or theme-notice thread once; write system lines; name the inbox team; set a thread's AI lead summary (P84b — the caller decides whether there should be one, and this module does not re-ask) |
| `EVENT_CHATS`               | `event` (P50)                                                                    | join or leave the event's one `event` conversation; delete it for retention — who belongs is the event module's decision                                                                                           |
| `MATCH_CHATS`               | `dating` (P67)                                                                   | open the match's one `match` conversation with both people; hide it (an unmatch) or reopen it (a rematch) — that there is a match is the dating module's decision                                                  |
| `ConversationRulesRegistry` | the module governing a `GATED_CONVERSATION_KINDS` kind (`dating` for `match`)    | `maySend` on every send and typing event, `afterSent` once a message landed; a gated kind nobody governs **refuses**, and so does a contributor that throws (ADR-075 §3)                                           |
| `SOCIAL_GRAPH`              | `dating` (P65–67), `group` (P42), `event` (P43), `search`'s `people_index` (P65) | is this pair blocked, who is blocked, are they friends                                                                                                                                                             |
| `FollowTargetRegistry`      | the module owning a followable entity                                            | claims `collection` (P22's) and `business` (P19's)                                                                                                                                                                 |
| `FriendActivityRegistry`    | the module with friend-visible activity                                          | P43's events, feature map §19's "friends' event activity"                                                                                                                                                          |
| `MESSAGE_REVIEW`            | `dating` (P71, the Note hook)                                                    | Review Before You Send: one verdict (`allow`/`warn`/`require_edit`/`block`) for a sender's own words, the same decision the chat send path makes                                                                   |

Nothing else leaves. A module that wants to _send_ a message or _place_ a block
does it over HTTP.

**`collection` and `business` are unclaimed today**, so following either is
refused with a log line naming the module that has to register — the
`MediaOwnerRegistry` posture. `FriendActivityRegistry` has no contributors, so
`GET /friends/activity` answers `[]` and reports `sources: []`, which is how a
client tells "nothing to show" from "nothing can contribute".

## The four registrations this module makes into other modules

| Into                                         | Class                               | Effect                                                                                                      |
| -------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ViewerRelationRegistry` (`modules/profile`) | `SocialViewerRelationContributor`   | every profile read now honours a block, in both directions — P18 built the seam and named P24 in its header |
| `MediaOwnerRegistry` (`modules/content`)     | `ConversationMediaOwnerContributor` | claims the `conversation` owner type, so §19's chat media and §24's attachments have somewhere to hang      |
| `DataRightsRegistry` (`infra`)               | `SocialDataRightsContributor`       | `AUTH-6` erasure and export across six tables and four Cassandra tables                                     |
| its own `FollowTargetRegistry`               | `UserFollowTargetContributor`       | claims `user`                                                                                               |

## What it reaches for, and how

`MESSAGING_POLICY` and `PEOPLE_DISCOVERY` (both `modules/profile`),
`MEDIA_LOOKUP` (`modules/content`), `EntitlementResolver` and `FlagsService`,
`RbacService` (`modules/config`), `NotificationsService`, `ConfigStore`,
`QueueService` and `EventBusPublisher`. All are exported interfaces, ports or
`@Global()` services — this module imports none of their modules and reads none
of their tables.

## P71 · `SOC-2` — chat extras and Review Before You Send (ADR-079)

```
messaging/extras/gif-provider.ts        GIPHY behind a port with a `none` answer; the key is `GIPHY_API_KEY`
messaging/extras/chat-extras.service.ts an `extra` → kind + payload the server built (GIF by id, voice by audio media id, question)
messaging/extras/chat-extras.controller.ts   GET /chat-extras/gifs and /chat-extras/questions (reads; flags inside)
messaging/review/message-review.service.ts   flag → thresholds → AI_ENGINE prompt (bounded) → reviewOutcome; never logs text
messaging/review/message-review.port.ts      MESSAGE_REVIEW, for the dating Note
```

- **A message kind is its payload's `type`** (`gif`, `voice`, `question`, `verification_request`), stored as JSON in
  `messages.payload` (`0003-messages-payload`) and cleared by a deletion's tombstone. A client names ids and keys;
  the server resolves every URL and wording. Each extra is behind its own flag, seeded off.
- **Review runs before persist**: after the shape and the dedupe, before any allowance is consumed. `warn` needs
  `reviewAcknowledged`; `require_edit`/`block` are 422 `review_*`. No threshold set (the shipped state) or the flag
  off means the model is never asked; an unanswering model is `messaging.review_rules.onUnavailable`.
- **A line on somebody's behalf** (`appendOnBehalf`) is not a move: no gate, no allowance, no chat notice, and
  `message.sent` names the message kind (and, since P71, the author) so the first-move listener skips it.

## P88b · `SOC-4` — the Talk forum (ADR-113)

`forum/` is a provider set inside this module, and it exports nothing: no other
module asks the forum anything. Four facts decide its shape.

- **No vocabulary of its own.** A thread is filed under a supported geo `city`
  and an active taxonomy category, both asked of `LocationService` and
  `CategoryService` when written (q696). A category's board includes its
  descendants (`forumCategoryScope`).
- **The flag stops new posts only.** `talk_forum` gates no key, so
  `ForumService` asks it for the caller and the thread's city at a new thread
  and a new reply, and nowhere else. Reading, editing, withdrawing and
  reporting carry on while it is off (403 `flag`, never a 503).
- **`reply_count` is recomputed under the thread's row lock.** Without the lock,
  ten concurrent replies counted two: the recount is a subquery and each
  transaction counted before the others were visible. The integration suite is
  mutation-checked on exactly that.
- **No second reader.** Reports go to Trust & Safety alone as `talk_post`, and a
  `remove_content` decision comes back through `ForumEnforcementListener`.
  Moderation otherwise is `/admin/forum`, which asks `permission.content.moderate`.

## The rules, in one place

- **No `@Requires()` on any route, and each controller's header says why.**
  `FEATURE_KEYS` has one social key, `dm.unlimited`, and it is a _boolean that
  lifts a cap_ rather than a gate that refuses — see ADR-031 §5. Friends,
  follows and blocks have no key at all, because feature map §29 sells none.
- **Friends are behind the `friends_enabled` flag**, on every entry point
  including the reads. Followers and blocks are **not**: turning friends off
  must not stop somebody following a business or blocking an account.
- **A block is never disclosed.** Every refusal that involves one is the same
  404 an id that was never real would give.
- **Product rules are config.** `social.*` and `messaging.*`; nothing here holds
  a number except the two that are operational rather than product
  (`MAX_MESSAGE_BUCKET_SCAN` and the counter-TTL ceiling, both in
  `social.constants.ts` with their arguments).
- **`messaging.retention_days` has no default**, so the sweep deletes nothing
  until an administrator sets one. PRD §12 question 85.

## Storage

PDD §5.1's split, exactly:

| Store                       | Tables                                                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL                  | `friendships`, `follows`, `user_blocks`, `user_reports`, `conversations`, `conversation_participants`, `forum_threads`, `forum_replies` |
| Cassandra (`jeiger_social`) | `messages`, `messages_by_user`, `message_client_tokens`, `conversation_timeline`, `conversation_timeline_position`                      |
| Redis                       | three rate-limit counters plus §24's business-thread counter (`social.constants.ts`)                                                    |

Two of the Cassandra tables are not in PDD §5.1 and each has a reason its
migration header states at length: `messages_by_user` is what makes `AUTH-6`
erasure possible at all, and `conversation_timeline_position` is what stops an
inbox showing one conversation once per message ever sent to it.

## Known limits, recorded rather than hidden

- **A consumer DM and a friend request produce no notification.** Feature map
  §32 has no template family for either. PRD §12 question 84.
- **Retention is per conversation, and reads its period at global scope.**
  PRD §12 questions 85 and 86.
- **This module cannot check that an account exists** — `identity` exports one
  `authenticate()` and nothing else. PRD §12 question 88.
- **`ConfigContext.planId` is not resolved** when reading
  `messaging.free_dm_daily_limit`, so the plan-scoped ceiling resolves at region
  and global scope today. `social-context.ts` explains why: the plan is already
  inside `EntitlementResolver`, and a second lookup here would be a divergent
  copy of the pipeline's own plan resolution.
- **The four stores are thinly unit-covered and heavily integration-covered.**
  Every branch in them is a database semantic — a `GREATEST` deciding a race, a
  `NULLS NOT DISTINCT` index, a Cassandra partition walk — and a fake would
  raise a coverage number without raising assurance. This is the position P10
  recorded for `session.service.ts`.

## TASK-104a · `SOC-3` — voice and video calls (ADR-155)

```
calls/call.service.ts           start / accept / decline / end / report / quality; the flag for each party's country; one live call per person
calls/call.store.ts             `calls`, `call_quality_reports`; advisory locks per person; figures; erasure
calls/rtc-provider.ts           `calls.rtc_provider` → TURN REST secret, Cloudflare Realtime TURN, Twilio Network Traversal
calls/call-signalling.ts        `call:join` (a Redis seat per party), `call:signal` (relay-only, sanitised, capped), `call:leave`
calls/call-socket.relay.ts      `call.updated` → `ChatGateway.emitCall` — the one path from a move to a socket (gateways only)
calls/call-timer.processor.ts   the `calls` queue: ring timeout (`missed`), duration cap (`limit`) (worker only)
calls/admin-calls.controller.ts /admin/calls/{rules,stats,:callId} — counts that name nobody, one call for a case
```

- **No feature key**: `calls` (`gates: []`) is asked in the service for the request's country at start and
  the callee's at accept; the routes are waived `universal`. Ending, declining, reporting and measuring
  are never gated.
- **No address exchange**: `calls.relay_only` makes clients relay-only and the gateway drops every
  non-relay candidate before it reaches the other side (`sanitizeCallSignal` in contracts).
- **A fifth registration**: `CallDataRightsContributor` → `DataRightsRegistry` (`calls`): a live call is
  ended, the person's side forgotten, their measurements deleted.
