/**
 * Groups — browse, join, and take part (P56 · `GRP-1`..`GRP-4`; feature map
 * §10 Consumer column).
 *
 * Routes read off `modules/group/{groups,group-members}.controller.ts`,
 * `modules/group/discussions/discussions.controller.ts` and
 * `modules/event/group-events.controller.ts`.
 *
 * ## There is no `GET /groups`, and the directory is search
 *
 * Browsing is `GET /search?types=group`, which `src/lib/api/discovery.ts`
 * already speaks. `apps/web`'s `/groups` page says why: search already knows
 * which groups belong in a directory — a private or unapproved group is absent
 * from `group_index`, so the one filter the directory needs is the one the
 * index applies. A second listing endpoint would be a second answer to "which
 * groups exist", and the two would drift.
 *
 * ## Every read is `@Public()`, and a token still goes with it
 *
 * The API decides what a viewer sees *by who they are*: a member of a private
 * group is shown the member list an outsider is refused, and an organizer is
 * shown their own pending group. `client.ts` attaches the session when there is
 * one, so that happens without this module doing anything.
 *
 * ## 404 is an answer, not an error
 *
 * A group, a member list or a discussion this viewer may not see is a 404 by
 * design — the API never says 403 about a community's existence. Each read
 * turns that into `null`, and the screen decides between "not found" and a
 * notice that the organizers keep this to members (`hiddenForViewer`).
 */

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
import { z } from 'zod';

import { ApiError, api, apiVoid, query } from './client';
import { countedListOf } from './shapes';

/** How many rows one page of a directory or board holds. */
export const GROUP_PAGE_SIZE = 25;

const groupPath = (groupId: string): string => `/groups/${encodeURIComponent(groupId)}`;

const DiscussionBoardSchema = z
  .object({
    items: z.array(DiscussionSchema.loose()),
    total: z.number().int().nonnegative(),
    sort: DiscussionSortSchema,
  })
  .loose();
export type DiscussionBoard = z.infer<typeof DiscussionBoardSchema>;

async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/* ------------------------------------------------------------------ reads */

/** `GET /groups/:idOrSlug` — the group as this viewer may see it. */
export async function group(idOrSlug: string): Promise<Group | null> {
  return optional(async () => api({ path: groupPath(idOrSlug) }, GroupSchema.loose()));
}

/**
 * `GET /groups/:groupId/members/me` — how the signed-in viewer stands.
 *
 * `null` for a visitor (there is nobody to ask about) and for a 404. The
 * membership row matters as much as the relation: `joinStateOf` needs both to
 * tell "asked and waiting" from "never asked", which `relation` folds together.
 */
export async function groupViewer(groupId: string): Promise<GroupViewer | null> {
  return optional(async () =>
    api({ path: `${groupPath(groupId)}/members/me` }, GroupViewerSchema.loose()),
  );
}

/** `GET /groups/:idOrSlug/questions` — what a joiner answers. Carries no answers. */
export async function groupQuestions(
  idOrSlug: string,
): Promise<readonly GroupMembershipQuestion[]> {
  return (
    (await optional(async () =>
      api({ path: `${groupPath(idOrSlug)}/questions` }, GroupQuestionListSchema),
    )) ?? []
  );
}

/**
 * `GET /groups/:groupId/members` — one page of the active directory.
 *
 * Needs a session whatever the group's privacy, so a visitor is told to sign in
 * rather than shown an empty list.
 */
export async function groupMembers(
  groupId: string,
  offset = 0,
): Promise<GroupMemberList | null> {
  return optional(async () =>
    api(
      {
        path: `${groupPath(groupId)}/members${query({ status: 'active', limit: GROUP_PAGE_SIZE, offset })}`,
      },
      GroupMemberListSchema.loose(),
    ),
  );
}

/** `GET /groups/:groupId/events` — upcoming or past on a group page. */
export async function groupEvents(
  groupId: string,
  when: GroupEventWindow,
): Promise<GroupEventPage | null> {
  return optional(async () =>
    api(
      { path: `${groupPath(groupId)}/events${query({ when, limit: GROUP_PAGE_SIZE })}` },
      GroupEventPageSchema.loose(),
    ),
  );
}

/** `GET /groups/:groupId/discussions` — the board. No `sort` means the group's default. */
export async function discussionBoard(
  groupId: string,
  options: { readonly sort?: DiscussionSort | undefined; readonly offset?: number } = {},
): Promise<DiscussionBoard | null> {
  return optional(async () =>
    api(
      {
        path: `${groupPath(groupId)}/discussions${query({
          limit: GROUP_PAGE_SIZE,
          offset: options.offset ?? 0,
          sort: options.sort,
        })}`,
      },
      DiscussionBoardSchema,
    ),
  );
}

/** `GET /groups/:groupId/discussions/:discussionId`. */
export async function discussion(
  groupId: string,
  discussionId: string,
): Promise<Discussion | null> {
  return optional(async () =>
    api(
      { path: `${groupPath(groupId)}/discussions/${encodeURIComponent(discussionId)}` },
      DiscussionSchema.loose(),
    ),
  );
}

/** `GET …/discussions/:discussionId/replies` — oldest first, the order a thread is read in. */
export async function discussionReplies(
  groupId: string,
  discussionId: string,
): Promise<readonly DiscussionReply[]> {
  const page = await optional(async () =>
    api(
      {
        path: `${groupPath(groupId)}/discussions/${encodeURIComponent(discussionId)}/replies${query({ limit: 100 })}`,
      },
      countedListOf(DiscussionReplySchema.loose()),
    ),
  );
  return page?.items ?? [];
}

/* ----------------------------------------------------------------- writes */

/**
 * `POST /groups/:groupId/members` — join, or ask to (`GRP-2`).
 *
 * `answers` is keyed by question id. A blank answer is left out rather than
 * sent as `""`, so a required question left empty comes back as the API's own
 * field error instead of passing a check it should not.
 */
export async function joinGroup(
  groupId: string,
  answers: Readonly<Record<string, string>> = {},
): Promise<void> {
  await apiVoid({
    method: 'POST',
    path: `${groupPath(groupId)}/members`,
    body: { answers },
  });
}

/** `DELETE /groups/:groupId/members/me` — leave, or withdraw a request. */
export async function leaveGroup(groupId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `${groupPath(groupId)}/members/me` });
}

/** `POST /groups/:groupId/discussions` — start a thread (`GRP-4`). */
export async function startDiscussion(
  groupId: string,
  input: { readonly title: string; readonly body: string },
): Promise<Discussion> {
  return api(
    { method: 'POST', path: `${groupPath(groupId)}/discussions`, body: input },
    DiscussionSchema.loose(),
  );
}

/** `POST …/discussions/:discussionId/replies` — reply to a thread. */
export async function replyToDiscussion(
  groupId: string,
  discussionId: string,
  body: string,
): Promise<DiscussionReply> {
  return api(
    {
      method: 'POST',
      path: `${groupPath(groupId)}/discussions/${encodeURIComponent(discussionId)}/replies`,
      body: { body },
    },
    DiscussionReplySchema.loose(),
  );
}

/** `PUT` / `DELETE …/discussions/:discussionId/like`. */
export async function setDiscussionLiked(
  groupId: string,
  discussionId: string,
  liked: boolean,
): Promise<void> {
  await apiVoid({
    method: liked ? 'PUT' : 'DELETE',
    path: `${groupPath(groupId)}/discussions/${encodeURIComponent(discussionId)}/like`,
  });
}

/** `PUT` / `DELETE …/discussions/:discussionId/follow`. */
export async function setDiscussionFollowed(
  groupId: string,
  discussionId: string,
  followed: boolean,
): Promise<void> {
  await apiVoid({
    method: followed ? 'PUT' : 'DELETE',
    path: `${groupPath(groupId)}/discussions/${encodeURIComponent(discussionId)}/follow`,
  });
}
