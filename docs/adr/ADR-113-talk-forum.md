# ADR-113 — The Talk forum: a city's board over the existing taxonomy, reported to Trust & Safety alone

- **Status:** Accepted
- **Date:** 2026-09-25
- **Task:** P88b · TASK-088b
- **Refs:** PRD `SOC-4` · PDD §4 (`social`) · feature map §19 ("Talk forum
  (categories/cities, threads, replies, report)"), §31 ("Talk post"), §40
  (`Content ├ … ├ Talk`) · ADR-058 (P50's community content) · ADR-091 (P83a's
  Q&A) · PRD §12 questions 543, 680, 696–699

## Context

Feature map §19 gives the forum one row:

> Talk forum (categories/cities, threads, replies, report) | Post | — | Forum
> admin, taxonomy, moderation | Y

The `talk_forum` flag had been catalogued since P08 with `gates: []`, and
`CASE_ENTITY_TYPES` has held `talk_post` since P25. Nothing else existed.
TASK-088 was split four ways under the overflow rule (ADR-112); this is 088b,
and its acceptance line is "thread/reply lifecycle tests; report reaches trust;
flag off refuses new posts only".

Two shipped features are close to it. P50's group discussions are threads and
replies with tombstones, a lock and a report queue for the organizer. P83a's
Q&A is public content with **no** second reader: reports go to Trust & Safety
alone. The forum takes P50's thread shape and Q&A's moderation shape.

## Decision

### 1. One vocabulary: a thread is filed under a geo city and a taxonomy category

"Categories/cities" is not a new list. A thread's `location_id` is a
`locations` row of kind `city` that JEIGER supports (`supported = true`), and
its `category_id` is an active `categories` row of any kind. Both are checked
through `modules/geo`'s `LocationService` and `modules/taxonomy`'s
`CategoryService` when the thread is written. The forum never reads their
tables, and there are no foreign keys across the module boundary.

§19's Super Admin "taxonomy" therefore means the taxonomy console that already
exists. The forum's own contribution is a **read**: which categories and cities
threads are filed under, how many published threads each carries, and a `null`
name where the row no longer resolves (`GET /admin/forum/taxonomy`). A forum
category list maintained beside the platform's would drift from the one every
business, group and event is filed under (q696).

A board filtered by a category shows the category **and its descendants**
(`forumCategoryScope`, a pure contracts function swept against the naive "walk
the parents" definition), so a reader on _Food_ sees the thread filed under
_Italian_. The walk is over `CategoryService.list()`; a failed read narrows the
board to the category itself rather than failing the page.

### 2. The flag stops new posts, and nothing else

`talk_forum` gates no feature key, so no `@Requires()` could ask it (P82b).
`ForumService` asks it at the two acts that begin something, a thread and a
reply. It is asked for the caller and **the thread's city's country**, so a
country-targeted rollout follows the board rather than the writer. It is never
asked at reading, editing or withdrawing one's own post, or at reporting.
Turning the forum off must stop it growing without stranding what people wrote
or silencing a complaint (P86a; `report.service.ts`: "reporting is never
gated").

The refusal is **403 `{ reason: 'flag' }`**, not Q&A's 503. Q&A's flag closes
the whole feature, reads included. This one closes one act, and a 5xx reaches
a client with its message stripped (q680).

`GET /forum/rules?cityId=` answers `open` (the flag for this caller and city),
`canPost` (`open` and signed in) and the `forum.limits` lengths. A composer
reads these rather than copying them (P83d).

### 3. Threads and replies: P50's shape, flattened

- **Statuses** are `COMMUNITY_POST_STATUSES`. A tombstone has no title and no
  body; a published thread has both (property 2 of the migration). Both halves
  are required, so the equivalence is safe here, unlike a post whose title is
  optional (P82b).
- **Withdrawing a thread** with replies leaves a tombstone that stays on the
  board while published replies hang off it (`forumThreadListed`). One nobody
  answered is deleted and its rows cascade.
- **Replies are flat.** §19 names no reply-to-a-reply (q698), so nothing hangs
  off a reply, and withdrawing one deletes it. A moderator's removal is always
  a tombstone with its reason, left in place so the conversation keeps its
  shape.
- **`reply_count` is recomputed under the thread's row lock** in every write
  that moves it. The integration suite shows why the lock is not optional: with
  it removed, ten concurrent replies left `reply_count = 2`. The recount is a
  subquery, and each transaction counted before the others' rows were visible.
- **The city and category are not editable** (q697). A thread moved between
  boards takes its replies somewhere their authors did not write them.
- **Blocks hide in both directions** through `SOCIAL_GRAPH`, in the board query
  and as a 404 on a direct read, reply or report. This is the group module's
  rule.
- **The daily allowance** (`forum.limits.threadsPerDay`, `repliesPerDay`) is
  counted from the rows, not a Redis counter, so a restart hands nobody a
  fresh allowance. It is soft (two racing posts can both pass), as `qa.limits`
  is. The refusal is `403 { reason: 'quota', resetsAt }`, and `resetsAt` is
  the oldest in-window post plus a day.

### 4. Reports go to Trust & Safety alone, as `talk_post`

§19 gives the Business/Organizer column "—": no one below the platform
moderates the forum, so there is no second reader to keep a queue for, and no
`forum_reports` table. Both kinds are filed through `TRUST_REPORTS` as
`talk_post`, the name feature map §31 already gave a Talk post, in the thread's
region. A `remove_content` decision comes back through
`ForumEnforcementListener`. It tries the id as a thread and then as a reply,
is idempotent, and never rethrows. This is Q&A's listener.

### 5. The Super Admin console: moderation, the taxonomy read, and rules explained

`/admin/forum` asks `permission.content.moderate` on every route. `/admin/qa`,
`/admin/reviews` and `/admin/business-posts` ask the same, §40 files Talk under
Content, and both the Content Moderator and the Community Manager hold it, so
no new permission is needed.

- **Moderation:** every thread and reply in any status, remove (audited, and
  unaudited when nothing changed) and lock (the same).
- **Taxonomy:** the read in §1.
- **Forum admin:** `forum.limits`, `forum.default_sort` and `talk_forum`,
  resolved and **explained, not edited**. Each already has an audited editor
  (P74).

A lock binds everybody, the author included. The forum has no organizer to
exempt, unlike P50's q291.

### 6. Two config rows, working defaults

`forum.limits` (region) is five threads and fifty replies a day, a 200-character
title, a 10,000-character opening post and 5,000-character replies. These are
the group discussion numbers, because it is the same shape of writing.
`forum.default_sort` (brand) is `activity`. §19 names no number (q699). What
keeps a fresh install closed is the flag, which is seeded off.

## Consequences

- No other module asks the forum anything, so nothing is exported. The forum
  is a provider set inside `SocialModule`, which `api-core` and `api-worker`
  both import. The worker is what makes `ForumDataRightsContributor` part of an
  erasure.
- Erasure tombstones a person's threads and replies (`author_id` null, words
  gone, threads recounted) and forgets them as a moderator (`removed_by` and
  `locked_by` null) while the decisions stay.
- Likes, follows and notifications are absent (q698). Adding them later means
  new tables and a notification template, with no change to these rows.
- TASK-088d builds the surfaces: the consumer board, thread and composer, and
  the admin console's Content ▸ Talk node over these routes.

## Amendment — P88f (TASK-088f): the console, and one more read

Content ▸ Talk is `apps/admin` `/content/talk`: the queue in every status
(narrowed by status, city and category, the last two from the taxonomy read, so
the filters only offer places that hold threads), and `/content/talk/:threadId`
with every reply. That screen needed **`GET /admin/forum/threads/:threadId`**,
added on the owner: the public thread read answers `published` threads only, and
the thread a moderator most needs to read is the removed one an appeal is about.
Same permission (`permission.content.moderate`), no second list route. Every
decision redirects with a closed-list outcome (`?done=`), because a removed
thread's form unmounts with it. The rules are explained through their editors'
panels, which say "you do not hold the permission" to a Community Manager, who
holds neither `permission.config.read` nor `permission.flag.read` (q708).

## References

`packages/contracts/src/forum.ts` · `apps/api/src/modules/social/forum/*` ·
`apps/api/src/migrations/1789007800000-CreateTalkForum.ts` ·
`apps/api/test/modules/social/forum.test.ts` ·
`apps/api/test/integration/forum.integration.test.ts` ·
`packages/contracts/test/forum.test.ts`
