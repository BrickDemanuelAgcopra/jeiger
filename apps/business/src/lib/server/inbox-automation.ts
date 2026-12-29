import 'server-only';

/**
 * Inbox automation reads (TASK-332 · `INB-2`).
 */

import { InboxAutomationViewSchema, SavedReplyListSchema } from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

const ViewSchema = InboxAutomationViewSchema.loose();
const RepliesSchema = SavedReplyListSchema.loose();

export type { InboxAutomationView, SavedReply } from '@jeiger/contracts';

export function inboxAutomation(
  businessId: string,
): Promise<ReadResult<ReturnType<typeof ViewSchema.parse>>> {
  return readApi(`/businesses/${encodeURIComponent(businessId)}/inbox-automation`, ViewSchema);
}

export function savedReplies(
  businessId: string,
): Promise<ReadResult<ReturnType<typeof RepliesSchema.parse>>> {
  return readApi(`/businesses/${encodeURIComponent(businessId)}/saved-replies`, RepliesSchema);
}
