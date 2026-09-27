/**
 * A member's own support requests (TASK-094i over TASK-092g's
 * `/me/support-requests`; feature map §39 "support-tier routing", §38; the
 * web's `/settings/support`, TASK-092i).
 *
 * The body is words only: which queue a request joins is the plan's
 * `support.priority`, decided by the server when it is filed. Both answers are
 * parsed with the contracts wire schemas (P56: parsed, never cast).
 */

import {
  CreateSupportRequestSchema,
  SupportRequestListSchema,
  SupportRequestSchema,
  type SupportRequest,
} from '@jeiger/contracts';

import { api } from './client';

export async function mySupportRequests(): Promise<readonly SupportRequest[]> {
  return (await api({ path: '/me/support-requests' }, SupportRequestListSchema)).items;
}

/**
 * `POST /me/support-requests`. The words are checked against the schema the
 * API applies first, so a subject that is too short is a field error on the
 * phone rather than a round trip.
 */
export async function fileSupportRequest(input: {
  readonly subject: string;
  readonly body: string;
}): Promise<SupportRequest> {
  const body = CreateSupportRequestSchema.parse(input);
  return api({ method: 'POST', path: '/me/support-requests', body }, SupportRequestSchema);
}
