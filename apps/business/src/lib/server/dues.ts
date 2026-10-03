import 'server-only';

/**
 * A group's membership dues, as its Primary Organizer reads them (`RSVP-5`;
 * feature map §14 row 7, §28 row 4; TASK-103d; ADR-150).
 *
 * - `GET /groups/:groupId/dues/manage` — the summary: the plan, collected,
 *   fee, refunded, unpaid, paid out and awaiting payout, members by status,
 *   every member and every billed period with its payout. Each figure is the
 *   API's (`DuesStore.totalsFor`); this console adds nothing up.
 * - `GET …/dues/manage/rules` — what the plan write accepts **for this
 *   organizer**, resolved as the write resolves it (intervals, longest trial,
 *   amount bounds, and whether payouts are set up).
 * - `GET /me/payouts/account` — the organizer's own payout account, because
 *   dues are paid into **one person's** account (q1027) and the plan write
 *   refuses without it.
 *
 * Every read is parsed with its contracts schema: a `.strict()` shape nobody
 * parses with has already drifted (P51).
 */

import {
  DuesPlanRulesSchema,
  GroupDuesSummarySchema,
  type DuesPlanRules,
  type GroupDuesSummary,
} from '@jeiger/contracts';
import { z } from 'zod';

import { readApi, type ReadResult } from '@/lib/server/read';

const managePath = (groupId: string): string =>
  `/groups/${encodeURIComponent(groupId)}/dues/manage`;

export async function duesSummaryOf(groupId: string): Promise<ReadResult<GroupDuesSummary>> {
  return readApi(managePath(groupId), GroupDuesSummarySchema);
}

export async function duesRulesOf(groupId: string): Promise<ReadResult<DuesPlanRules>> {
  return readApi(`${managePath(groupId)}/rules`, DuesPlanRulesSchema);
}

/**
 * The fields of `PayoutAccountResponse` this console draws. Not `.strict()`:
 * it is commerce's admin-shaped answer, of which a sentence needs three
 * fields, and the route answers an empty body when there is no account.
 */
const MyPayoutAccountSchema = z.object({
  status: z.string(),
  payoutsEnabled: z.boolean(),
  currentlyDue: z.array(z.string()),
});
export type MyPayoutAccount = z.infer<typeof MyPayoutAccountSchema>;

/** `null`: no account has been opened (the route answers an empty 200, q632). */
export async function myPayoutAccount(): Promise<ReadResult<MyPayoutAccount | null>> {
  const result = await readApi<unknown>('/me/payouts/account');
  if (!result.ok) return result;
  if (result.data === null || result.data === undefined) return { ok: true, data: null };
  const checked = MyPayoutAccountSchema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}
