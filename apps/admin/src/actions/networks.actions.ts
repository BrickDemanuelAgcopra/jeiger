'use server';

/**
 * §40 Enterprise & Networks ▸ Pro Networks — the one decision (P100g · `NET-1`).
 *
 * | Action | Route | Permission |
 * |---|---|---|
 * | `decideNetworkAction` | `POST /admin/networks/:networkId/decision` | `permission.enterprise.manage` |
 *
 * Reading the queue is `permission.enterprise.read`, deciding `.manage` — the
 * API's split, which lets the Read-only Auditor open every page here and
 * change nothing.
 *
 * The decision is checked against the contracts' source table **here as well
 * as at the API** — not to authorise it (the service does, under the network's
 * row lock) but so a stale page says "that has moved on" instead of a 409. It
 * redirects to the network's page with the status it landed in, from a closed
 * list (the P52 rule), because the form that sent it no longer applies.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  NETWORK_DECISION_SOURCES,
  NETWORK_STATUSES,
  NetworkDecisionInputSchema,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { decidedHref, networkPath, PRO_NETWORKS_PATH } from '@/lib/network-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid();

export async function decideNetworkAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.enterprise.manage');
  if (!guard.ok) return guard;

  const networkId = IdSchema.safeParse(form.get('networkId'));
  if (!networkId.success) return failure('That network could not be identified.');

  const note = String(form.get('note') ?? '').trim();
  const parsed = NetworkDecisionInputSchema.safeParse({
    decision: String(form.get('decision') ?? ''),
    ...(note.length === 0 ? {} : { note }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  const from = NETWORK_STATUSES.find((status) => status === String(form.get('from') ?? ''));
  if (from !== undefined && !NETWORK_DECISION_SOURCES[parsed.data.decision].includes(from)) {
    return failure('That network has already moved on. Reload the page and look again.');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/networks/${networkId.data}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That decision could not be recorded.');
  }

  revalidatePath(PRO_NETWORKS_PATH);
  revalidatePath(networkPath(networkId.data));
  // `redirect` throws, so it stays outside the `try`.
  redirect(decidedHref(networkId.data, parsed.data.decision));
}
