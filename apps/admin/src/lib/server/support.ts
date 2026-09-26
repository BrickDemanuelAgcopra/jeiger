import 'server-only';

/**
 * The support console's read (feature map §38 "Customer support console").
 *
 * `GET /admin/support/users/:userId` returns a **dossier**: one panel per §38
 * section, each answering either with data or with `available: false` and a
 * reason. The reasons are three different facts and the UI must not merge them:
 *
 * | reason | what it means | what an agent does |
 * | --- | --- | --- |
 * | `unclaimed` | no module registered this panel yet | nothing; a later task adds it |
 * | `forbidden` | this operator may not see it | ask for the permission |
 * | `failed` | the owning module errored | page whoever owns it |
 *
 * A console that rendered all three as "no data" would have a support agent
 * telling a customer their devices are not recorded when in fact the agent is
 * not allowed to see them.
 *
 * ## Conversations are a separate, more privileged read
 *
 * §38 says "match & conversation viewer (**restricted**)", and the API means
 * it: `/admin/support/users/:id/conversations` is gated at
 * `permission.user.impersonate` rather than `permission.user.read`, because
 * reading somebody's private messages is the same order of intrusion as acting
 * as them. So it is not folded into the dossier and the console asks for it
 * only when an agent explicitly opens that panel.
 */

import {
  AdminSupportQueueSchema,
  SUPPORT_SECTIONS,
  type AdminSupportQueue,
  type SupportDossier,
  type SupportRequestStatus,
  type SupportSection,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One account's dossier — every panel the registry could answer. */
export async function supportDossier(userId: string): Promise<ReadResult<SupportDossier>> {
  return readApi<SupportDossier>(`/admin/support/users/${encodeURIComponent(userId)}`);
}

/**
 * The restricted conversation list.
 *
 * Deliberately its own call, made only when an agent opens the panel: a dossier
 * that fetched it eagerly would read every support subject's message threads on
 * every page view, and "was it opened?" is exactly the question an audit of a
 * privacy complaint asks.
 */
export async function supportConversations(userId: string): Promise<ReadResult<unknown[]>> {
  return readApi<unknown[]>(`/admin/support/users/${encodeURIComponent(userId)}/conversations`);
}

/**
 * Headings for the panels, in §38's order.
 *
 * The order is the document's: account status first, then verification and
 * billing, then the histories, then the things an agent escalates. An agent
 * working a ticket reads down it, so alphabetical would be actively worse.
 */
export const SUPPORT_SECTION_LABELS: Readonly<Record<SupportSection, string>> = {
  account: 'Account',
  verification: 'Verification',
  subscription: 'Subscription',
  entitlement: 'Entitlements',
  devices: 'Devices',
  logins: 'Login history',
  locations: 'Location history',
  moderation: 'Moderation history',
  appeals: 'Appeals',
  refunds: 'Refunds',
  data_requests: 'Data requests',
  conversations: 'Conversations (restricted)',
};

/** Copy for each `available: false` reason. See the table in the header. */
export function unavailableReason(reason: 'unclaimed' | 'forbidden' | 'failed' | null): string {
  if (reason === 'forbidden') return 'You do not hold the permission this panel reads with.';
  if (reason === 'failed') return 'The module that owns this panel could not answer.';
  if (reason === 'unclaimed') return 'No module records this yet — a later task adds it.';
  // `available: false` with no reason is a contract violation rather than a
  // state; saying so is more useful than rendering nothing.
  return 'This panel reported no data and no reason.';
}

export { SUPPORT_SECTIONS };
export type { SupportDossier, SupportSection };

/**
 * TASK-092i · the support **queue** (`GET /admin/support/requests`, TASK-092g;
 * feature map §39 "support-tier routing (priority queue SLA)"). In
 * `compareSupportQueue` order — priority first, then the earliest deadline —
 * with `overdue` judged at the server's `now`, which the response carries so
 * the console never judges a deadline by the operator's clock. Parsed with the
 * contracts wire schema (P51). `status` omitted is every request not closed.
 */
export async function supportQueue(
  status?: SupportRequestStatus,
): Promise<ReadResult<AdminSupportQueue>> {
  const result = await readApi<unknown>(`/admin/support/requests${queryString({ status })}`);
  if (!result.ok) return result;
  const parsed = AdminSupportQueueSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
