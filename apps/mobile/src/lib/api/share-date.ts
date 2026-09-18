/**
 * Share Date — `DATE-6` (P69 · TASK-069; P73 on the phone).
 *
 * A dater of a confirmed Date Event sends its time and place to somebody they
 * trust. `POST` is **the one time the link is returned** (only its hash is
 * stored), so the screen hands it to the OS share sheet at once and never
 * keeps it; `GET` answers the live share *without* the link. `DELETE` turns it
 * off at once and is idempotent. The API re-checks eligibility and the
 * `share_date` flag on the write.
 */

import {
  DateShareCreatedSchema,
  DateShareSchema,
  DateShareWriteSchema,
  type DateShare,
  type DateShareCreated,
  type DateShareWrite,
} from '@jeiger/contracts';

import { ApiError, api, apiVoid } from './client';

const sharePath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}/share-date`;

/** The live share, or `null` when there is none or the viewer may not see it. */
export async function dateShare(eventId: string): Promise<DateShare | null> {
  try {
    return await api({ path: sharePath(eventId) }, DateShareSchema);
  } catch (caught) {
    if (caught instanceof ApiError && [400, 403, 404, 409].includes(caught.status)) return null;
    throw caught;
  }
}

export async function shareDate(eventId: string, input: DateShareWrite): Promise<DateShareCreated> {
  const body = DateShareWriteSchema.parse(input);
  return api({ method: 'POST', path: sharePath(eventId), body }, DateShareCreatedSchema);
}

export async function revokeDateShare(eventId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: sharePath(eventId) });
}
