'use server';

/**
 * Paying membership dues and giving to a fundraising campaign — feature map
 * §14 rows 6 and 7, the Consumer column (TASK-103c; `RSVP-5`; ADR-150,
 * ADR-151).
 *
 * | Action | API route | Gate on the API |
 * |---|---|---|
 * | `subscribeDues` | `POST /groups/:id/dues/subscribe` | none (waived `universal`); `member_dues` in the service; **`Idempotency-Key`** |
 * | `payDues` | `POST /groups/:id/dues/pay` | none; **`Idempotency-Key`** |
 * | `cancelDues` | `DELETE /groups/:id/dues` | none; your own dues |
 * | `donate` | `POST /events/:id/fundraising/donations` | none; `fundraising` in the service; **`Idempotency-Key`** |
 * | `pledge` / `withdrawPledge` | `POST`/`DELETE …/fundraising/pledge` | none |
 *
 * ## The member's and donor's routes carry no capability
 *
 * §29 sells the *organizer's* capability to charge dues or take gifts; paying
 * them is not a tier of anything (ADR-104 §9's ticket reason), so every route
 * here is waived `universal` and the service asks the flag in the caller's own
 * context.
 *
 * ## One key per decision
 *
 * The key is minted by the form **when the person commits** and reused on a
 * retry of the same decision (P56). Saving a card and then joining is a new
 * decision — the join after it gets a fresh key — exactly as the plan
 * checkout does it.
 *
 * ## Nothing here computes money
 *
 * The dues price is on the read (`price`, fee included); a donation's fee is
 * on its checkout answer, shown before the card is confirmed. The one piece of
 * arithmetic — a typed gift as minor units — is `parseGiftAmount` in
 * contracts, which the phone uses too.
 */

import { revalidatePath } from 'next/cache';
import {
  DonationCheckoutResultSchema,
  DonationInputSchema,
  DuesPaymentResultSchema,
  IdSchema,
  MemberDuesSchema,
  parseGiftAmount,
  PledgeInputSchema,
  PledgeSchema,
  type DonationCheckoutResult,
  type DuesPaymentResult,
  type MemberDues,
  type Pledge,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { eventHref } from '@/lib/event-form';
import { groupHref, MY_DONATIONS_PATH, MY_DUES_PATH } from '@/lib/giving-view';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/* ----------------------------------------------------------------- helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) return failure('Please sign in first.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : null;
}

/** A slug only ever revalidates a page; one that is not a slug revalidates nothing. */
function slugOf(form: FormData): string | null {
  const slug = field(form, 'slug');
  return slug !== undefined && /^[a-z0-9][a-z0-9-]{0,99}$/u.test(slug) ? slug : null;
}

/**
 * The module's reason whatever the status — `ticket.actions.ts`'s rule — except
 * a 5xx, which carries neither message nor reason (the API's exception filter
 * strips both, PRD §12 q680). A deliberate 503 ("this deployment cannot take
 * payments") is the one case where nothing was charged for certain, so it says
 * so; any other 5xx asks for a refresh rather than promising either way.
 */
function refusalFrom(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  if (error.status === 503) return failure(fallback, { code: 'unavailable' });
  if (error.status >= 500) return failure(fallback, { code: 'server_error' });
  return failure(error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.denyReason ?? error.code,
  });
}

const duesPath = (groupId: string): string => `/groups/${encodeURIComponent(groupId)}/dues`;
const fundraisingPath = (eventId: string): string =>
  `/events/${encodeURIComponent(eventId)}/fundraising`;

function revalidateDues(slug: string | null): void {
  revalidatePath(MY_DUES_PATH);
  if (slug !== null) revalidatePath(groupHref(slug));
}

function revalidateGiving(eventId: string): void {
  revalidatePath(eventHref(eventId));
  revalidatePath(MY_DONATIONS_PATH);
}

/* -------------------------------------------------------------------- dues */

/**
 * Join a group's dues, or resume dues set to cancel.
 *
 * With `afterCard`, the card the person just saved in Elements is first read
 * back **from Stripe** (`payment-methods/sync`) rather than believed from the
 * browser — the plan checkout's arrangement — and then the join is sent.
 */
export async function subscribeDues(
  _previous: ActionResult<DuesPaymentResult> | undefined,
  form: FormData,
): Promise<ActionResult<DuesPaymentResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be found.', { code: 'not_found' });
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');

  if (field(form, 'afterCard') === '1') {
    try {
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/billing/payment-methods/sync',
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
      });
    } catch (error) {
      return refusalFrom(error, 'Your card could not be saved.');
    }
  }

  try {
    const result = DuesPaymentResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${duesPath(groupId)}/subscribe`,
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey,
      }),
    );
    revalidateDues(slugOf(form));
    return success(result);
  } catch (error) {
    return refusalFrom(error, 'Your dues could not be started.');
  }
}

/** Pay the period being retried, or — after a lapse — a fresh one from today (q1030). */
export async function payDues(
  _previous: ActionResult<DuesPaymentResult> | undefined,
  form: FormData,
): Promise<ActionResult<DuesPaymentResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be found.', { code: 'not_found' });
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');

  try {
    const result = DuesPaymentResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${duesPath(groupId)}/pay`,
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey,
      }),
    );
    revalidateDues(slugOf(form));
    return success(result);
  } catch (error) {
    return refusalFrom(error, 'That payment could not be made.');
  }
}

/** Stop paying: paid-up dues end with their period; dues that owe end now. Nothing is refunded. */
export async function cancelDues(
  _previous: ActionResult<MemberDues> | undefined,
  form: FormData,
): Promise<ActionResult<MemberDues>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be found.', { code: 'not_found' });

  try {
    const dues = MemberDuesSchema.parse(
      await apiFetch<unknown>({
        method: 'DELETE',
        path: duesPath(groupId),
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    revalidateDues(slugOf(form));
    return success(dues);
  } catch (error) {
    return refusalFrom(error, 'Your dues could not be cancelled.');
  }
}

/* -------------------------------------------------------------- fundraising */

/**
 * The gift typed on the form, in the campaign's currency. The currency rides
 * the form only to say how many decimals the box takes: the API prices the
 * donation in the campaign's own currency whatever is sent.
 */
function giftOf(form: FormData): number | null {
  const currency = field(form, 'currency');
  const amount = field(form, 'amount');
  if (currency === undefined || amount === undefined) return null;
  try {
    return parseGiftAmount(amount, currency);
  } catch {
    // `Intl` refuses a currency code it does not know.
    return null;
  }
}

const AMOUNT_ERROR = {
  fieldErrors: [{ path: 'amount', code: 'invalid', message: 'Enter an amount, like 25 or 25.50.' }],
  code: 'validation_failed',
} as const;

/**
 * Give, and open the payment: answers the donation (gift, fee on top — q1035 —
 * and total) and the Stripe Elements client secret the card is confirmed with.
 */
export async function donate(
  _previous: ActionResult<DonationCheckoutResult> | undefined,
  form: FormData,
): Promise<ActionResult<DonationCheckoutResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');

  const amountMinor = giftOf(form);
  if (amountMinor === null) return failure('Check the amount.', AMOUNT_ERROR);
  const pledgeId = idOf(form, 'pledgeId');
  const parsed = DonationInputSchema.safeParse({
    amountMinor,
    anonymous: form.get('anonymous') === 'on',
    ...(pledgeId === null ? {} : { pledgeId }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the amount.');

  try {
    const result = DonationCheckoutResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${fundraisingPath(eventId)}/donations`,
        body: parsed.data,
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey,
      }),
    );
    revalidateGiving(eventId);
    return success(result);
  } catch (error) {
    return refusalFrom(error, 'That gift could not be started.');
  }
}

/** Promise to give before the campaign closes. No card, no money (q1037). */
export async function pledge(
  _previous: ActionResult<Pledge> | undefined,
  form: FormData,
): Promise<ActionResult<Pledge>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const amountMinor = giftOf(form);
  if (amountMinor === null) return failure('Check the amount.', AMOUNT_ERROR);
  const parsed = PledgeInputSchema.safeParse({
    amountMinor,
    anonymous: form.get('anonymous') === 'on',
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the amount.');

  try {
    const result = PledgeSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${fundraisingPath(eventId)}/pledge`,
        body: parsed.data,
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    revalidateGiving(eventId);
    return success(result);
  } catch (error) {
    return refusalFrom(error, 'That pledge could not be made.');
  }
}

/** Take back the caller's open pledge. Always allowed while it is open. */
export async function withdrawPledge(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `${fundraisingPath(eventId)}/pledge`,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
    revalidateGiving(eventId);
    return success(null);
  } catch (error) {
    return refusalFrom(error, 'That pledge could not be withdrawn.');
  }
}
