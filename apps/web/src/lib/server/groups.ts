import 'server-only';

/**
 * Groups, their members, events and discussions, as the consumer pages read
 * them (`GRP-1`..`GRP-4`, feature map §10 Consumer column: "Join, browse",
 * "See", "Participate").
 *
 * ## Every read is `@Public()` on the API, and a token is still sent
 *
 * The API decides what a viewer sees *by who they are*: a member of a private
 * group is shown the member list an outsider is refused, and an organizer is
 * shown their own pending group. So the token goes with every read when there
 * is one. An **expired** token must not turn a public page into an error, which
 * is why a 401 is retried once as a visitor — the page then renders what a
 * stranger would see, and `SessionRefresher` repairs the session behind it.
 *
 * ## Parsed, never cast
 *
 * `GroupSchema` described the database row rather than the response until P51,
 * and nothing noticed because nothing parsed with it. Every response here goes
 * through a contracts schema, so the next drift fails in this file instead of
 * as a blank section.
 *
 * ## 404 is an answer, not an error
 *
 * A group, a member list or a discussion this viewer may not see is a 404 by
 * design — the API never says 403 about a community's existence. Each read
 * turns that into `null` (or `'hidden'` where the group has told us why) and
 * lets the page decide between `notFound()` and a notice.
 */

import { cache } from 'react';
import { z } from 'zod';
import {
  DiscussionReplySchema,
  DiscussionSchema,
  DiscussionSortSchema,
  GroupEventPageSchema,
  GroupMemberListSchema,
  GroupQuestionListSchema,
  GroupSchema,
  GroupViewerSchema,
  type Discussion,
  type DiscussionReply,
  type DiscussionSort,
  type Group,
  type GroupEventPage,
  type GroupEventWindow,
  type GroupMemberList,
  type GroupMembershipQuestion,
  type GroupViewer,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** How many rows one page of a directory or board holds. */
export const GROUP_PAGE_SIZE = 25;

const DiscussionBoardSchema = z
  .object({
    items: z.array(DiscussionSchema),
    total: z.int().min(0),
    sort: DiscussionSortSchema,
  })
  .strict();
export type DiscussionBoard = z.infer<typeof DiscussionBoardSchema>;

const ReplyPageSchema = z
  .object({ items: z.array(DiscussionReplySchema), total: z.int().min(0) })
  .strict();

/**
 * One API read, as this viewer if they have a session and as a visitor if that
 * session has expired. `null` for a 404; anything else that is not a 2xx throws
 * to the page's error boundary.
 */
async function read<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();
  const forward = await forwardedFromHeaders();

  const attempt = async (withToken: string | undefined): Promise<T | null> => {
    const payload = await apiFetch<unknown>({ path, accessToken: withToken, forward });
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`The API answered ${path} with a shape this app does not recognise.`);
    }
    return parsed.data;
  };

  try {
    return await attempt(token);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404) return null;
    if (error.status === 401 && token !== undefined) {
      try {
        return await attempt(undefined);
      } catch (retry) {
        if (retry instanceof ApiError && retry.status === 404) return null;
        throw retry;
      }
    }
    throw error;
  }
}

/** The group at this slug, as this viewer may see it. Cached per request. */
export const groupBySlug = cache(async (slug: string): Promise<Group | null> =>
  read(`/groups/${encodeURIComponent(slug)}`, GroupSchema),
);

/**
 * How the signed-in viewer stands with a group. `null` for a visitor — there is
 * nobody to ask about — and for a session the API no longer accepts.
 */
export const groupViewer = cache(async (groupId: string): Promise<GroupViewer | null> => {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    const payload = await apiFetch<unknown>({
      path: `/groups/${encodeURIComponent(groupId)}/members/me`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = GroupViewerSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 404)) return null;
    throw error;
  }
});

/** The membership questions a joiner answers. Public: they carry no answers. */
export async function groupQuestions(groupId: string): Promise<readonly GroupMembershipQuestion[]> {
  return (
    (await read(`/groups/${encodeURIComponent(groupId)}/questions`, GroupQuestionListSchema)) ?? []
  );
}

/**
 * One page of the active member directory.
 *
 * `null` when this viewer may not see it; `'sign_in'` for a visitor, because
 * `GET /groups/:groupId/members` needs a session whatever the group's privacy —
 * the directory is shown to people with accounts, and a visitor is told to sign
 * in rather than shown an error or an empty list.
 */
export async function groupMembers(
  groupId: string,
  offset = 0,
): Promise<GroupMemberList | 'sign_in' | null> {
  if ((await accessToken()) === undefined) return 'sign_in';
  const params = new URLSearchParams({
    status: 'active',
    limit: String(GROUP_PAGE_SIZE),
    offset: String(offset),
  });
  return read(`/groups/${encodeURIComponent(groupId)}/members?${params}`, GroupMemberListSchema);
}

/** Upcoming or past events on a group page. */
export async function groupEvents(
  groupId: string,
  when: GroupEventWindow,
): Promise<GroupEventPage | null> {
  const params = new URLSearchParams({ when, limit: String(GROUP_PAGE_SIZE) });
  return read(`/groups/${encodeURIComponent(groupId)}/events?${params}`, GroupEventPageSchema);
}

/** The discussion board. `sort` absent means `group.discussion_default_sort`. */
export async function discussionBoard(
  groupId: string,
  options: { readonly sort?: DiscussionSort; readonly offset?: number } = {},
): Promise<DiscussionBoard | null> {
  const params = new URLSearchParams({
    limit: String(GROUP_PAGE_SIZE),
    offset: String(options.offset ?? 0),
  });
  if (options.sort !== undefined) params.set('sort', options.sort);
  return read(
    `/groups/${encodeURIComponent(groupId)}/discussions?${params}`,
    DiscussionBoardSchema,
  );
}

export async function discussion(
  groupId: string,
  discussionId: string,
): Promise<Discussion | null> {
  return read(
    `/groups/${encodeURIComponent(groupId)}/discussions/${encodeURIComponent(discussionId)}`,
    DiscussionSchema,
  );
}

/** A discussion's replies, oldest first — the order a conversation is read in. */
export async function discussionReplies(
  groupId: string,
  discussionId: string,
): Promise<readonly DiscussionReply[]> {
  const page = await read(
    `/groups/${encodeURIComponent(groupId)}/discussions/${encodeURIComponent(discussionId)}/replies?limit=100`,
    ReplyPageSchema,
  );
  return page?.items ?? [];
}

/**
 * The group page's frame: the group and how this viewer stands with it.
 *
 * `cache`d, so the layout and the tab under it share one pair of calls.
 */
export const loadGroupPage = cache(
  async (
    slug: string,
  ): Promise<{ readonly group: Group; readonly viewer: GroupViewer | null } | null> => {
    const group = await groupBySlug(slug);
    if (group === null) return null;
    return { group, viewer: await groupViewer(group.id) };
  },
);
