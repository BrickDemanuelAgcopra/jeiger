'use server';

/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338): "will you pay for the date?"
 * after a Rock-Paper-Scissors match.
 *
 * | answer | API route | who |
 * |---|---|---|
 * | `yes` / `no` | `POST /events/:eventId/rps/confirm` | the person asked (the loser, the winner on a split, both on the 50/50) |
 * | `split` | `POST /events/:eventId/rps/split` | the loser, after a No |
 * | `cancel` | `POST /events/:eventId/rps/cancel` | the loser: Cancel the date |
 *
 * The API decides who may answer from the rows it wrote when it decided the
 * game; this action only carries the press. A 409 means nothing waits on this
 * person any more (already answered, or the other person moved first), which
 * the page shows by re-rendering — so a 409 lands back on the page too.
 *
 * ## One key per page render, one suffix per answer
 *
 * Every route requires `Idempotency-Key`, because a Yes is what lets
 * settlement charge a card. The page mints the key when it renders and each
 * button adds its answer, so a double press of Yes replays the first Yes while
 * Yes and Cancel on the same render are still two different requests.
 *
 * ## Success navigates
 *
 * The answer changes what the page shows (the next question, or nothing), so
 * a successful write `redirect()`s back to the page it came from — the event
 * page or the play page, nothing else.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { IdSchema, RPS_MIN_LOSER_PERCENT, rpsPaymentViewSchema } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { failure, type ActionResult } from '@/actions/action-result';

const RPS_PAYMENT_ANSWERS = ['yes', 'no', 'split', 'cancel'] as const;

const InputSchema = z
  .object({
    eventId: IdSchema,
    answer: z.enum(RPS_PAYMENT_ANSWERS),
    loserPct: z.coerce.number().int().min(RPS_MIN_LOSER_PERCENT).max(100).optional(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,200}$/u),
    returnTo: z.string(),
  })
  .strict();

/** Only the two pages the dialog is mounted on; never an address from elsewhere. */
function safeReturn(eventId: string, returnTo: string): string {
  const event = `/events/${encodeURIComponent(eventId)}`;
  return /^\/play\/[0-9a-f-]{36}$/u.test(returnTo) ? returnTo : event;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export async function answerRpsPayment(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });

  const parsed = InputSchema.safeParse({
    eventId: field(form, 'eventId'),
    answer: field(form, 'answer'),
    loserPct: field(form, 'loserPct'),
    idempotencyKey: field(form, 'idempotencyKey'),
    returnTo: field(form, 'returnTo') ?? '',
  });
  if (!parsed.success) return failure('That answer could not be read.', { code: 'invalid' });
  const { eventId, answer, loserPct, idempotencyKey } = parsed.data;
  if (answer === 'split' && loserPct === undefined) {
    return failure('Choose a split first.', { code: 'invalid' });
  }

  const base = `/events/${encodeURIComponent(eventId)}/rps`;
  const request =
    answer === 'split'
      ? { path: `${base}/split`, body: { loserPct } }
      : answer === 'cancel'
        ? { path: `${base}/cancel`, body: {} }
        : { path: `${base}/confirm`, body: { pay: answer === 'yes' } };

  const back = safeReturn(eventId, parsed.data.returnTo);
  try {
    rpsPaymentViewSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: request.path,
        body: request.body,
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: `${idempotencyKey}:${answer}${answer === 'split' ? `:${String(loserPct)}` : ''}`,
      }),
    );
  } catch (error) {
    if (!(error instanceof ApiError)) return failure('Your answer could not be sent.');
    // Somebody already answered, or the date moved on: the page says what is true now.
    if (error.status !== 409) {
      return failure(error.envelope.message || 'Your answer could not be sent.', {
        code: error.code,
      });
    }
  }
  revalidatePath(`/events/${encodeURIComponent(eventId)}`);
  revalidatePath(back);
  redirect(back);
}
