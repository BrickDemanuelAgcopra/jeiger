'use server';

/**
 * Discovery's writes over `/admin/search/*` (`SRCH-1`, `SRCH-5`; feature map
 * §5, §40 Discovery; P95 · TASK-095).
 *
 * Two families, both `permission.search.edit`, both audited by the API:
 *
 * - **Reindex and rebuild** — queued jobs, not row edits. A reindex refreshes
 *   documents in place; a **rebuild** creates a new index and swaps the alias,
 *   which is what a synonym or `search.vector` change needs (P83b). A reason is
 *   required, because a cluster-wide operation with no reason is one nobody can
 *   review.
 * - **Featured slots** — `SRCH-5`'s editorial pins: create, save, retire.
 *
 * The config rows go through the config editor, not through here — see
 * `lib/discovery-consoles.ts` for why.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  SearchReindexAcceptedSchema,
  SearchReindexRequestSchema,
  SEARCH_ENTITY_TYPES,
  type SearchReindexAccepted,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { featuredSlotInputOf } from '@/lib/discovery-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const FEATURED_PATH = '/discovery/featured';
const IdSchema = z.uuid();

/** `POST /admin/search/reindex` or `…/rebuild`, chosen by the pressed button. */
export async function reindexAction(
  _previous: ActionResult<SearchReindexAccepted> | undefined,
  form: FormData,
): Promise<ActionResult<SearchReindexAccepted>> {
  const guard = await authorise(form, 'permission.search.edit');
  if (!guard.ok) return guard;

  const mode = form.get('mode') === 'rebuild' ? 'rebuild' : 'reindex';
  const picked = form
    .getAll('indexes')
    .map(String)
    .filter((value) => (SEARCH_ENTITY_TYPES as readonly string[]).includes(value));
  const parsed = SearchReindexRequestSchema.safeParse({
    ...(picked.length === 0 ? {} : { indexes: picked }),
    reason: String(form.get('reason') ?? ''),
  });
  if (!parsed.success) return fromZod(parsed.error, `That ${mode} could not be queued.`);

  try {
    const accepted = await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/search/${mode}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const answer = SearchReindexAcceptedSchema.safeParse(accepted);
    return answer.success
      ? success(answer.data)
      : failure(`The ${mode} was queued, but its answer could not be read.`);
  } catch (error) {
    return apiFailure(error, `That ${mode} could not be queued.`);
  }
}

/** `POST /admin/search/featured-slots`, or `PUT …/:slotId` when the form names one. */
export async function saveFeaturedSlotAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.search.edit');
  if (!guard.ok) return guard;

  const rawId = String(form.get('slotId') ?? '').trim();
  const slotId = rawId.length === 0 ? null : IdSchema.safeParse(rawId);
  if (slotId !== null && !slotId.success) return failure('That slot could not be identified.');

  const input = featuredSlotInputOf(form);
  if (!input.ok) {
    return failure('That slot could not be saved.', {
      fieldErrors: input.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: slotId === null ? 'POST' : 'PUT',
      path:
        slotId === null
          ? '/admin/search/featured-slots'
          : `/admin/search/featured-slots/${slotId.data}`,
      body: input.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That slot could not be saved.');
  }

  revalidatePath(FEATURED_PATH);
  redirect(`${FEATURED_PATH}?done=${slotId === null ? 'created' : 'saved'}`);
}

/** `DELETE /admin/search/featured-slots/:slotId` — retiring a pin. */
export async function retireFeaturedSlotAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.search.edit');
  if (!guard.ok) return guard;

  const slotId = IdSchema.safeParse(form.get('slotId'));
  if (!slotId.success) return failure('That slot could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/search/featured-slots/${slotId.data}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That slot could not be retired.');
  }

  revalidatePath(FEATURED_PATH);
  redirect(`${FEATURED_PATH}?done=retired`);
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
