import 'server-only';

/**
 * The unified business inbox (`INB-1`, feature map §24).
 *
 * ## Two routes, and the split is not arbitrary
 *
 * The **thread list and its status** are business-scoped:
 * `/businesses/:id/inbox`, gated at `permission.inbox.manage` at this listing.
 * The **messages inside a thread** are `/conversations/:id/…`, which is the
 * same route the consumer app uses — because a message is a message, and a
 * second messaging API for the business side would be two Cassandra read paths
 * with one chance of agreeing.
 *
 * The API keeps the two consistent by re-syncing a thread's participant rows
 * with the business's current team when the thread is opened, so somebody who
 * joined yesterday can answer today. A colleague who has left keeps their rows,
 * because their messages have to stay attributable.
 *
 * ## Threads carry what they are *about*
 *
 * `conversations.subject_type` says whether a thread is a venue request, a
 * theme-product notice or a customer's own message, and `?subjectType=` filters
 * on it at the API. Filtering the page here instead would return a page short
 * by however many rows did not match — which is how "no venue requests" gets
 * rendered for a business that has three on page two.
 *
 * ## `replied` is not settable
 *
 * `PATCH /inbox/:id/status` takes `new`, `open`, `archived` or `spam`. The
 * platform sets `replied` when somebody on the business side answers — a team
 * that could set it by hand would be a team whose "unanswered leads" number
 * means nothing. The screen therefore offers four buttons and not five.
 */

import { ConversationSchema, type InboxSubjectFilter, type Message } from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type { Conversation } from '@jeiger/contracts';

/**
 * `.loose()`, because this console reads one narrow half of the wire.
 *
 * `ConversationSchema` is strict where it is defined — that is the wire's
 * definition and a client that smuggled a field should be refused. Here it is a
 * *reader*, and a field the API adds tomorrow must not turn this screen into
 * "unavailable". What the parse is for is the other direction: a field that
 * stops arriving, or arrives as the wrong thing, which is how `aiSummary` went
 * three tasks without anybody noticing it was missing from the type.
 */
const ThreadSchema = ConversationSchema.loose();
const InboxPageSchema = z.object({ items: z.array(ThreadSchema), total: z.int().min(0) }).loose();

export type InboxPage = z.infer<typeof InboxPageSchema>;

export async function inbox(
  businessId: string,
  filter: {
    readonly status?: string | undefined;
    readonly q?: string | undefined;
    /** `venue_booking`, `theme_notice`, or `none` for a thread about nothing. */
    readonly subjectType?: InboxSubjectFilter | undefined;
    readonly limit?: number;
    readonly offset?: number;
  } = {},
): Promise<ReadResult<InboxPage>> {
  const query = queryString({
    status: filter.status,
    q: filter.q,
    subjectType: filter.subjectType,
    limit: filter.limit ?? 30,
    offset: filter.offset ?? 0,
  });
  return readApi(`/businesses/${encodeURIComponent(businessId)}/inbox${query}`, InboxPageSchema);
}

export async function thread(
  businessId: string,
  conversationId: string,
): Promise<ReadResult<z.infer<typeof ThreadSchema>>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/inbox/${encodeURIComponent(conversationId)}`,
    ThreadSchema,
  );
}

/**
 * The messages themselves.
 *
 * Oldest-first is what a thread reads as, and the API pages newest-first from a
 * Cassandra clustering key — so the screen reverses what it gets rather than
 * asking for an ordering the storage does not have.
 */
export async function messages(
  conversationId: string,
  limit = 50,
): Promise<ReadResult<{ items: readonly Message[]; nextCursor: string | null }>> {
  return readApi<{ items: readonly Message[]; nextCursor: string | null }>(
    `/conversations/${encodeURIComponent(conversationId)}/messages${queryString({ limit })}`,
  );
}
