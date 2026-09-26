import 'server-only';

/**
 * A member's own support requests (TASK-092i over TASK-092g's
 * `GET /me/support-requests`; feature map §39 "support-tier routing", §38).
 *
 * Parsed with the contracts wire schema (P51): a list that stopped parsing is
 * `null` — "could not be read", which the page says — never an empty list that
 * would tell somebody waiting on an answer that they never asked.
 */

import { SupportRequestListSchema, type SupportRequest } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function mySupportRequests(): Promise<SupportRequest[] | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const parsed = SupportRequestListSchema.safeParse(
      await apiFetch<unknown>({
        path: '/me/support-requests',
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
    return parsed.success ? parsed.data.items : null;
  } catch {
    return null;
  }
}
