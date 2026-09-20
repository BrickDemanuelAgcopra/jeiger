'use server';

/**
 * The Business Posts and Sponsors decisions (P82b · `PAGE-1`).
 *
 * | Action | Route | Permission |
 * | --- | --- | --- |
 * | `reviewPostAction` | `POST /admin/business-posts/:postId/review` | `permission.content.moderate` |
 * | `removePostAction` | `POST /admin/business-posts/:postId/remove` | `permission.content.moderate` |
 * | `decideSponsorAction` | `POST /admin/sponsors/:sponsorId/decision` | `permission.community.manage` |
 *
 * **Three permissions on two consoles, and the split is the API's.** Posts ask
 * one key for both the queue and the decisions; sponsors split
 * `permission.community.read` from `permission.community.manage`, which is what
 * lets the Read-only Auditor — derived as every non-mutating internal
 * permission — see the sponsor queue and decide nothing on it. A console that
 * flattened them would have taken that away.
 *
 * ## One action per decision, and no `decision` field that picks the route
 *
 * `reviewPostAction` carries the API's own `approved | rejected`, because that
 * is one route's body; taking a post down is a **different route** and a
 * different act, so it is a different exported function. A moderator's
 * "Reject" cannot become a removal by editing the page.
 *
 * ## A decision redirects, and the outcome comes back in the query
 *
 * Deciding moves the row out of the queue that rendered the form, so the
 * result this action returned would be unmounted with it — the P52 rule. The
 * page says what happened from a value checked against a closed contracts list,
 * never echoed back raw.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { SPONSOR_STATUSES, sponsorTransitionAllowed } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const POSTS_PATH = '/content/business-posts';
const SPONSORS_PATH = '/enterprise-networks/sponsors';
const IdSchema = z.uuid();

const ReviewSchema = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    note: z.union([z.string().trim().max(500), z.null()]),
  })
  .strict();

const RemoveSchema = z
  .object({ reason: z.union([z.string().trim().max(500), z.null()]) })
  .strict();

const DecisionSchema = z
  .object({
    status: z.enum(SPONSOR_STATUSES),
    note: z.union([z.string().trim().max(500), z.null()]),
  })
  .strict();

export interface QueueOutcome {
  readonly outcome: string;
}

function text(form: FormData, name: string): string | null {
  const value = String(form.get(name) ?? '').trim();
  return value.length === 0 ? null : value;
}

async function call(token: string, path: string, body: unknown): Promise<void> {
  await apiFetch<unknown>({
    method: 'POST',
    path,
    body,
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

export async function reviewPostAction(
  _previous: ActionResult<QueueOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<QueueOutcome>> {
  const guard = await authorise(form, 'permission.content.moderate');
  if (!guard.ok) return guard;

  const postId = IdSchema.safeParse(form.get('postId'));
  if (!postId.success) return failure('That post could not be identified.');

  const parsed = ReviewSchema.safeParse({
    decision: String(form.get('decision') ?? ''),
    note: text(form, 'note'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  try {
    await call(guard.auth.token, `/admin/business-posts/${postId.data}/review`, parsed.data);
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }

  revalidatePath(POSTS_PATH);
  // `redirect` throws, so it stays outside the `try`.
  redirect(`${POSTS_PATH}?decided=${parsed.data.decision}`);
}

export async function removePostAction(
  _previous: ActionResult<QueueOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<QueueOutcome>> {
  const guard = await authorise(form, 'permission.content.moderate');
  if (!guard.ok) return guard;

  const postId = IdSchema.safeParse(form.get('postId'));
  if (!postId.success) return failure('That post could not be identified.');

  const parsed = RemoveSchema.safeParse({ reason: text(form, 'reason') });
  if (!parsed.success) return fromZod(parsed.error, 'That removal could not be recorded.');

  try {
    await call(guard.auth.token, `/admin/business-posts/${postId.data}/remove`, parsed.data);
  } catch (error) {
    return apiFailure(error, 'That removal could not be recorded.');
  }

  revalidatePath(POSTS_PATH);
  redirect(`${POSTS_PATH}?decided=removed`);
}

/**
 * Approve, reject or remove a sponsor.
 *
 * The transition is checked **here as well as at the API** — not to authorise
 * it, which is the service's job under its row lock, but so a stale page whose
 * row has moved on says "that is no longer possible" instead of sending a write
 * that will 409. The table is the same shipped one either way.
 */
export async function decideSponsorAction(
  _previous: ActionResult<QueueOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<QueueOutcome>> {
  const guard = await authorise(form, 'permission.community.manage');
  if (!guard.ok) return guard;

  const sponsorId = IdSchema.safeParse(form.get('sponsorId'));
  if (!sponsorId.success) return failure('That sponsor could not be identified.');

  const parsed = DecisionSchema.safeParse({
    status: String(form.get('status') ?? ''),
    note: text(form, 'note'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  const from = SPONSOR_STATUSES.find((status) => status === String(form.get('from') ?? ''));
  if (from !== undefined && !sponsorTransitionAllowed(from, parsed.data.status)) {
    return failure('That sponsor has already moved on. Reload the queue and look again.');
  }

  try {
    await call(guard.auth.token, `/admin/sponsors/${sponsorId.data}/decision`, parsed.data);
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }

  revalidatePath(SPONSORS_PATH);
  redirect(`${SPONSORS_PATH}?decided=${parsed.data.status}`);
}

/**
 * The API's own message and field errors, or a sentence for a transport failure.
 *
 * The local copy every actions file in this console keeps: a `'use server'`
 * module may export only async functions, so a shared synchronous helper
 * cannot live in one of them.
 */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
