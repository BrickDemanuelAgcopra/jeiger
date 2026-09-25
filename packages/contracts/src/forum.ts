/**
 * The Talk forum — the platform-wide half of `SOC-4` (P88b · TASK-088b;
 * feature map §19 "Talk forum (categories/cities, threads, replies, report)",
 * Consumer "Post", Super Admin "Forum admin, taxonomy, moderation"; ADR-113).
 *
 * ## One vocabulary, not two
 *
 * A thread is filed under **one city** (a `locations` row of kind `city`,
 * `modules/geo`) and **one category** (a `categories` row, `modules/taxonomy`).
 * The forum has no category list of its own: §19's "taxonomy" is the Super
 * Admin's existing taxonomy console, and a second list of topics maintained
 * beside it would drift from the one every business, group and event is filed
 * under (PRD §12 q696).
 *
 * ## What is deliberately absent
 *
 * Likes, follows and notifications. §10's group discussions name all three in
 * their row; §19's forum row names threads, replies and report and nothing
 * else, so none of them is built (q698). The status vocabulary and the author
 * shape are the community ones every other post surface uses
 * (`event-comments.ts`), so a moderator never meets a fourth spelling of
 * "removed".
 */

import { z } from 'zod';

import {
  COMMUNITY_BODY_CEILING,
  COMMUNITY_TITLE_CEILING,
  CommunityAuthorSchema,
  CommunityPostStatusSchema,
  type CommunityPostStatus,
} from './event-comments.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Sorting and limits
 * ---------------------------------------------------------------------------
 */

/**
 * How a board is ordered. `activity` is the newest published reply, or the
 * thread itself. There is no `top`: nothing on a forum post is counted but its
 * replies.
 */
export const FORUM_SORTS = ['activity', 'newest', 'most_replies'] as const;
export const ForumSortSchema = z.enum(FORUM_SORTS);
export type ForumSort = z.infer<typeof ForumSortSchema>;

/**
 * `forum.limits` — the operator's bounds, far inside the wire ceilings.
 *
 * The per-day allowances are anti-spam and counted from the rows, the
 * `qa.limits` arrangement (so a restart hands nobody a fresh allowance).
 */
export const ForumLimitsSchema = z
  .object({
    threadsPerDay: z.int().min(0).max(1_000),
    repliesPerDay: z.int().min(0).max(5_000),
    titleMax: z.int().min(20).max(COMMUNITY_TITLE_CEILING),
    bodyMax: z.int().min(100).max(COMMUNITY_BODY_CEILING),
    replyMax: z.int().min(50).max(COMMUNITY_BODY_CEILING),
  })
  .strict();
export type ForumLimits = z.infer<typeof ForumLimitsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Writes
 * ---------------------------------------------------------------------------
 */

export const ForumThreadWriteSchema = z
  .object({
    cityId: IdSchema,
    categoryId: IdSchema,
    title: z.string().trim().min(1).max(COMMUNITY_TITLE_CEILING),
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING),
  })
  .strict();
export type ForumThreadWrite = z.infer<typeof ForumThreadWriteSchema>;

/**
 * Rewording a thread. The city and the category are not editable: a thread
 * moved between boards takes its replies somewhere their authors did not
 * write them (q697).
 */
export const ForumThreadUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(COMMUNITY_TITLE_CEILING).optional(),
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING).optional(),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.body !== undefined, {
    message: 'Change the title, the body, or both.',
  });
export type ForumThreadUpdate = z.infer<typeof ForumThreadUpdateSchema>;

/** A reply answers the thread. Flat: §19 names no reply-to-a-reply (q698). */
export const ForumReplyWriteSchema = z
  .object({ body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING) })
  .strict();
export type ForumReplyWrite = z.infer<typeof ForumReplyWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Reads
 * ---------------------------------------------------------------------------
 */

/**
 * The city or the category a thread is filed under, as a reader sees it.
 * `null` on the thread when the taxonomy or geo row it names no longer
 * resolves — the thread stands, the label goes.
 */
export const ForumPlaceSchema = z
  .object({ id: IdSchema, name: z.string(), slug: z.string() })
  .strict();
export type ForumPlace = z.infer<typeof ForumPlaceSchema>;

export const ForumThreadSchema = z
  .object({
    id: IdSchema,
    city: ForumPlaceSchema.nullable(),
    category: ForumPlaceSchema.nullable(),
    author: CommunityAuthorSchema.nullable(),
    title: z.string().nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    locked: z.boolean(),
    replyCount: z.int().min(0),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canReply: z.boolean(),
    /** False on your own post: you cannot report what you wrote. */
    canReport: z.boolean(),
    lastActivityAt: IsoDateTimeSchema,
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ForumThread = z.infer<typeof ForumThreadSchema>;

export const ForumReplySchema = z
  .object({
    id: IdSchema,
    threadId: IdSchema,
    author: CommunityAuthorSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canReport: z.boolean(),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ForumReply = z.infer<typeof ForumReplySchema>;

export const ForumThreadPageSchema = z
  .object({
    items: z.array(ForumThreadSchema),
    total: z.int().min(0),
    sort: ForumSortSchema,
  })
  .strict();
export type ForumThreadPage = z.infer<typeof ForumThreadPageSchema>;

export const ForumReplyPageSchema = z
  .object({ items: z.array(ForumReplySchema), total: z.int().min(0) })
  .strict();
export type ForumReplyPage = z.infer<typeof ForumReplyPageSchema>;

/**
 * What a composer may not set — read from the owner rather than copied (P83d).
 *
 * `open` is the `talk_forum` flag for this caller and place; `canPost` adds a
 * session. The lengths are `forum.limits`, which sit far below the ceilings a
 * form would otherwise take its `maxlength` from.
 */
export const ForumRulesSchema = z
  .object({
    open: z.boolean(),
    canPost: z.boolean(),
    titleMax: z.int().min(1),
    bodyMax: z.int().min(1),
    replyMax: z.int().min(1),
  })
  .strict();
export type ForumRules = z.infer<typeof ForumRulesSchema>;

/*
 * ---------------------------------------------------------------------------
 * The Super Admin reads — §19's "forum admin, taxonomy, moderation"
 * ---------------------------------------------------------------------------
 */

/** A thread as a moderator sees it: every status, the author's id and the reason. */
export const AdminForumThreadSchema = z
  .object({
    id: IdSchema,
    cityId: IdSchema,
    categoryId: IdSchema,
    authorId: IdSchema.nullable(),
    title: z.string().nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    locked: z.boolean(),
    replyCount: z.int().min(0),
    removalReason: z.string().nullable(),
    lastActivityAt: IsoDateTimeSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminForumThread = z.infer<typeof AdminForumThreadSchema>;

export const AdminForumReplySchema = z
  .object({
    id: IdSchema,
    threadId: IdSchema,
    authorId: IdSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    removalReason: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminForumReply = z.infer<typeof AdminForumReplySchema>;

/**
 * One row of the taxonomy read: a category or a city and how many published
 * threads are filed under it. `name` is `null` when the row no longer
 * resolves — which is exactly the thing a taxonomy console needs to show.
 */
export const AdminForumTaxonomyEntrySchema = z
  .object({ id: IdSchema, name: z.string().nullable(), threads: z.int().min(0) })
  .strict();
export type AdminForumTaxonomyEntry = z.infer<typeof AdminForumTaxonomyEntrySchema>;

export const AdminForumTaxonomySchema = z
  .object({
    categories: z.array(AdminForumTaxonomyEntrySchema),
    cities: z.array(AdminForumTaxonomyEntrySchema),
  })
  .strict();
export type AdminForumTaxonomy = z.infer<typeof AdminForumTaxonomySchema>;

/*
 * P88f · the envelopes Content ▸ Talk parses. P51's rule: a `.strict()` schema
 * nothing parses with has already drifted, so the console reads every one of
 * P88b's four admin responses through a schema rather than a hand-written type.
 */

/** `GET /admin/forum/threads`. */
export const AdminForumThreadPageSchema = z
  .object({ items: z.array(AdminForumThreadSchema), total: z.int().min(0) })
  .strict();
export type AdminForumThreadPage = z.infer<typeof AdminForumThreadPageSchema>;

/** `GET /admin/forum/threads/:threadId/replies`. */
export const AdminForumReplyPageSchema = z
  .object({ items: z.array(AdminForumReplySchema), total: z.int().min(0) })
  .strict();
export type AdminForumReplyPage = z.infer<typeof AdminForumReplyPageSchema>;

/**
 * `GET /admin/forum/settings` — the rules behind the forum, resolved, and where
 * each is edited. `editors` names **API** routes (`/admin/config`,
 * `/admin/flags`…); a console maps them to its own screens.
 */
export const AdminForumSettingsSchema = z
  .object({
    limits: ForumLimitsSchema,
    defaultSort: ForumSortSchema,
    flagKeys: z.array(z.string()),
    editors: z.record(z.string(), z.string()),
  })
  .strict();
export type AdminForumSettings = z.infer<typeof AdminForumSettingsSchema>;

/** A removal or a lock: `false` when the post was already in that state, and nothing was written. */
export const AdminForumDecisionSchema = z.object({ applied: z.boolean() }).strict();
export type AdminForumDecision = z.infer<typeof AdminForumDecisionSchema>;

/*
 * ---------------------------------------------------------------------------
 * Rules
 * ---------------------------------------------------------------------------
 */

/**
 * Every category a board filtered by `rootId` shows: the category and all of
 * its descendants, so a reader browsing _Restaurants_ also sees the thread
 * filed under _Italian_. The tree is the taxonomy's; this only walks it.
 *
 * `rootId` is always in the answer, even when it is not in `categories` — a
 * category that stopped resolving still names the threads filed under it.
 * A cycle cannot loop (the taxonomy refuses one, and this visits each id once).
 */
export function forumCategoryScope(
  categories: readonly { readonly id: string; readonly parentId: string | null }[],
  rootId: string,
): string[] {
  const children = new Map<string, string[]>();
  for (const category of categories) {
    if (category.parentId === null) continue;
    const siblings = children.get(category.parentId) ?? [];
    siblings.push(category.id);
    children.set(category.parentId, siblings);
  }
  const scope: string[] = [];
  const seen = new Set<string>();
  const queue = [rootId];
  // Breadth first; the queue only grows, so an index walks it without a shift.
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    scope.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return scope;
}

/**
 * Whether a thread appears on a board. A published thread does; a tombstone
 * does only while published replies still hang off it, because those replies
 * are other people's words and the board is the only way to reach them. A
 * tombstone nobody answered is noise with no title.
 */
export function forumThreadListed(thread: {
  readonly status: CommunityPostStatus;
  readonly replyCount: number;
}): boolean {
  return thread.status === 'published' || thread.replyCount > 0;
}

/** May anybody reply? Only to a published, unlocked thread. A lock is the moderator's. */
export function forumThreadOpen(thread: {
  readonly status: CommunityPostStatus;
  readonly locked: boolean;
}): boolean {
  return thread.status === 'published' && !thread.locked;
}

/*
 * ---------------------------------------------------------------------------
 * What a surface says — the rules the web and the phone both apply (P88e)
 * ---------------------------------------------------------------------------
 */

/**
 * Where the forum lives on the web, and the phone's universal link.
 *
 * Nothing emails or pushes a forum link today — the forum sends no
 * notifications (q698) — so this is not yet the copy/route/deep-link contract
 * `businessQaPath` is. It is here because two surfaces draw the link (the web
 * board and the phone's share sheet, TASK-088g) and a second spelling of it is
 * a link that lands nowhere.
 */
export const FORUM_BOARD_PATH = '/talk';

/** One thread's page. */
export function forumThreadPath(threadId: string): string {
  return `${FORUM_BOARD_PATH}/${threadId}`;
}

/**
 * The refusals a forum write can meet, as a surface words them.
 *
 * The API's `ForumRejection`, less the two a reader cannot act on
 * differently from "something went wrong" (`unavailable`, anything else),
 * which fold into `other`. `invalid` carries its field errors separately
 * ({@link detailFieldErrorsOf}); `quota` carries its instant ({@link forumQuotaOf}).
 */
export const FORUM_REFUSALS = [
  'flag',
  'quota',
  'not_author',
  'own_post',
  'locked',
  'gone',
  'not_found',
  'invalid',
  'throttled',
  'other',
] as const;
export type ForumRefusal = (typeof FORUM_REFUSALS)[number];

/**
 * Which refusal an API answer is, from its status and `details.reason`.
 *
 * The status decides first because two of them carry no reason at all (a 404
 * and a 410 arrive as Nest's own exceptions), and a 403 is only a forum
 * refusal when its reason is one of the four the forum raises — a 403 with
 * any other reason is somebody else's (a CSRF refusal, a suspended account)
 * and is `other`, never guessed to be the flag.
 */
export function forumRefusalOf(status: number, reason: string | undefined): ForumRefusal {
  switch (status) {
    case 403: {
      return reason === 'flag' ||
        reason === 'quota' ||
        reason === 'not_author' ||
        reason === 'own_post'
        ? reason
        : 'other';
    }
    case 404: {
      return 'not_found';
    }
    case 409: {
      return reason === 'locked' ? 'locked' : 'other';
    }
    case 410: {
      return 'gone';
    }
    case 422: {
      return 'invalid';
    }
    case 429: {
      return 'throttled';
    }
    default: {
      return 'other';
    }
  }
}

/**
 * A spent daily allowance's `details`: `{ reason: 'quota', max, resetsAt }`.
 * Not `.strict()`, for the reason `BroadcastThrottleDetailsSchema` gives.
 */
export const ForumQuotaDetailsSchema = z.object({
  reason: z.literal('quota'),
  max: z.int().min(0),
  resetsAt: IsoDateTimeSchema,
});
export type ForumQuotaDetails = z.infer<typeof ForumQuotaDetailsSchema>;

/** A 403's details, or `undefined` when they are not the forum's quota. */
export function forumQuotaOf(
  details: Readonly<Record<string, unknown>> | undefined,
): ForumQuotaDetails | undefined {
  const parsed = ForumQuotaDetailsSchema.safeParse(details);
  return parsed.success ? parsed.data : undefined;
}

/** A category as the picker draws it: indented under its parent. */
export interface ForumCategoryOption {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
}

/**
 * One kind's categories in tree order — each parent followed by its children,
 * siblings by name — with a depth to indent by.
 *
 * A category whose parent is not in the list (inactive, or another kind) is
 * treated as a root rather than dropped: it is still somewhere a thread can be
 * filed. A cycle cannot loop, because each id is placed once.
 */
export function forumCategoryOptions(
  categories: readonly {
    readonly id: string;
    readonly name: string;
    readonly parentId: string | null;
  }[],
): ForumCategoryOption[] {
  const ids = new Set(categories.map((category) => category.id));
  const children = new Map<string | null, (typeof categories)[number][]>();
  for (const category of categories) {
    const parent =
      category.parentId !== null && ids.has(category.parentId) ? category.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(category);
    children.set(parent, siblings);
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => a.name.localeCompare(b.name));
  }

  const placed = new Set<string>();
  const options: ForumCategoryOption[] = [];
  const visit = (parent: string | null, depth: number): void => {
    for (const category of children.get(parent) ?? []) {
      if (placed.has(category.id)) continue;
      placed.add(category.id);
      options.push({ id: category.id, name: category.name, depth });
      visit(category.id, depth + 1);
    }
  };
  visit(null, 0);
  // Anything a cycle kept from the roots is still offered, flat.
  for (const category of categories) {
    if (!placed.has(category.id)) {
      placed.add(category.id);
      options.push({ id: category.id, name: category.name, depth: 0 });
    }
  }
  return options;
}

/**
 * A picker row's text for a category: indented with non-breaking spaces, so an
 * `<option>` and a native sheet row both keep the indent (plain spaces collapse).
 */
export function forumCategoryOptionLabel(option: ForumCategoryOption): string {
  return `${'  '.repeat(option.depth)}${option.name}`;
}

/**
 * Whether a report must carry a note (P88g — the web's rule, moved here when
 * the phone became the second report form).
 *
 * `report_reasons` ships empty, and then the report is filed as `other` and
 * the note is the only thing that says what is wrong, so it is required. With
 * a catalogue, the chosen reason's own `requiresNote` decides; a key the list
 * does not hold (a stale choice) requires one, since nothing else explains it.
 */
export function forumReportNoteRequired(
  reasons: readonly { readonly key: string; readonly requiresNote: boolean }[],
  chosen: string,
): boolean {
  if (reasons.length === 0) return true;
  return reasons.find((reason) => reason.key === chosen)?.requiresNote ?? true;
}

/**
 * What a board or a new-thread page offers in place of a composer.
 *
 * - `post` — the form.
 * - `closed` — `talk_forum` is off for this place: say so. Never a sign-in
 *   prompt, which would promise a form that signing in does not produce.
 * - `signIn` — the forum is open here and the reader has no session.
 */
export type ForumComposerState = 'post' | 'closed' | 'signIn';

export function forumComposerState(
  rules: Pick<ForumRules, 'open' | 'canPost'>,
): ForumComposerState {
  if (!rules.open) return 'closed';
  return rules.canPost ? 'post' : 'signIn';
}

/**
 * What a thread's page draws where the reply box would be.
 *
 * The thread's own `canReply` is the API's answer for this viewer and wins
 * whenever it says yes. When it says no, the reason is named in the order a
 * reader could act on it: a withdrawn or removed thread (`gone`) and a locked
 * one (`locked`) are true whoever is reading; then the flag for the thread's
 * city (`closed`); and only then the missing session (`signIn`) — so a
 * signed-out reader is never told to sign in to a thread nobody can answer.
 * Every other disagreement (the flags cache, a rules read from a moment
 * earlier) is `closed`: the API said no, and the page must not draw a form
 * the write would refuse.
 */
export type ForumReplyBox = 'reply' | 'gone' | 'locked' | 'closed' | 'signIn';

export function forumReplyBox(
  thread: Pick<ForumThread, 'canReply' | 'status' | 'locked'>,
  rules: Pick<ForumRules, 'open' | 'canPost'>,
): ForumReplyBox {
  if (thread.canReply) return 'reply';
  if (thread.status !== 'published') return 'gone';
  if (thread.locked) return 'locked';
  if (!rules.open) return 'closed';
  return rules.canPost ? 'closed' : 'signIn';
}
