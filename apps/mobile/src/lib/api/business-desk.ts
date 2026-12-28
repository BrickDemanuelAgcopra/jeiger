/**
 * A member's business work from the phone (TASK-310 · `BIZ-14`; PDD §8.16).
 *
 * The dashboard's own routes, asked with the member's own session: the API
 * checks `permission.inbox.manage` at the listing on every one of them. The
 * messages themselves are `lib/api/social.ts`'s, because a message is a message
 * whichever side reads it.
 */

import {
  ConversationSchema,
  MyBusinessSchema,
  type ASSIGNABLE_BUSINESS_THREAD_STATUSES,
  type BusinessThreadStatus,
  type Conversation,
  type MyBusiness,
} from '@jeiger/contracts';

import { api, query } from './client';
import { countedListOf, listOf } from './shapes';

/** How many threads one read asks for. */
export const INBOX_PAGE = 30;

export type AssignableThreadStatus = (typeof ASSIGNABLE_BUSINESS_THREAD_STATUSES)[number];

/** `GET /me/businesses` — every listing this account works at, and what it may do there. */
export async function myBusinesses(): Promise<readonly MyBusiness[]> {
  const { items } = await api({ path: '/me/businesses' }, listOf(MyBusinessSchema.loose()));
  return items;
}

/** `GET /businesses/:id/inbox`. With no status the API leaves spam out. */
export async function businessInbox(
  businessId: string,
  filter: { readonly status?: BusinessThreadStatus; readonly offset?: number } = {},
): Promise<{ items: readonly Conversation[]; total: number }> {
  return api(
    { path: `/businesses/${businessId}/inbox${query({ ...filter, limit: INBOX_PAGE })}` },
    countedListOf(ConversationSchema.loose()),
  );
}

/**
 * `GET /businesses/:id/inbox/:conversationId` — one thread's header.
 *
 * Read it **before** the messages: it adds the business's current team to the
 * thread, and the messages answer participants only.
 */
export async function businessThread(
  businessId: string,
  conversationId: string,
): Promise<Conversation> {
  return api(
    { path: `/businesses/${businessId}/inbox/${conversationId}` },
    ConversationSchema.loose(),
  );
}

/** `PATCH …/status`. `replied` is the platform's to set, so it is not offered. */
export async function setThreadStatus(
  businessId: string,
  conversationId: string,
  status: AssignableThreadStatus,
): Promise<Conversation> {
  return api(
    {
      method: 'PATCH',
      path: `/businesses/${businessId}/inbox/${conversationId}/status`,
      body: { status },
    },
    ConversationSchema.loose(),
  );
}
