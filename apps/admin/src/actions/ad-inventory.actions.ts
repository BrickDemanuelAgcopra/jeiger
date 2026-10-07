'use server';

/**
 * Advertising ▸ Placements ▸ Syndication and ▸ Email — the writes (TASK-106n ·
 * `MON-3`; ADR-166). The API audits each in the transaction that makes it.
 *
 * Every write asks `permission.ad.manage`, Advertising's decision key, as
 * the routes do. The `ads_syndication` and `email_ads` flags and the
 * `ads.email.frequency_cap` row are edited where every flag and row is.
 *
 * The boxes are parsed with the **contracts' own write schemas** before a
 * request is made; the service still judges under its row lock
 * (`network_key_taken`, `slot_taken`, `no_adapter`, `invalid_transition`)
 * and its refusal is shown as it words it. Every write `redirect()`s with a
 * closed-list outcome (`?done=`): each changes which controls the page draws.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  AdNetworkPatchSchema,
  AdNetworkWriteSchema,
  EmailAdDecisionSchema,
  EmailAdRejectionSchema,
  EmailAdSlotPatchSchema,
  EmailAdSlotWriteSchema,
  IdSchema,
  type FieldError,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  EMAIL_ADS_PATH,
  OUTCOME_OF_DECISION,
  OUTCOME_OF_NETWORK_MOVE,
  OUTCOME_OF_SLOT_MOVE,
  SLOT_MOVE_TARGET,
  SYNDICATION_PATH,
  type AdInventoryOutcome,
  type BookingDecision,
  type NetworkMove,
  type SlotMove,
} from '@/lib/ad-inventory-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.ad.manage';

type Previous = ActionResult<null> | undefined;
type Result = Promise<ActionResult<null>>;

/** Add a network as a draft: its key, name and the adapter it will run through. */
export async function createNetworkAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;
  const parsed = AdNetworkWriteSchema.safeParse({
    key: text(form, 'key') ?? '',
    name: text(form, 'name') ?? '',
    adapter: text(form, 'adapter') ?? '',
  });
  if (!parsed.success) return refused(parsed.error, 'That network could not be added.');
  try {
    await send(guard.auth.token, 'POST', '/admin/ads/networks', parsed.data);
  } catch (error) {
    return apiFailure(error, 'That network could not be added.');
  }
  land(SYNDICATION_PATH, 'network_added');
}

/** Rename a network, or change a draft's adapter — only the boxes the form drew are sent. */
export async function updateNetworkAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;
  const id = IdSchema.safeParse(form.get('networkId'));
  if (!id.success) return failure('That network could not be identified.');
  const adapter = form.has('adapter') ? (text(form, 'adapter') ?? '') : undefined;
  const parsed = AdNetworkPatchSchema.safeParse({
    name: text(form, 'name') ?? '',
    ...(adapter === undefined ? {} : { adapter }),
  });
  if (!parsed.success) return refused(parsed.error, 'Those changes could not be saved.');
  try {
    await send(
      guard.auth.token,
      'PUT',
      `/admin/ads/networks/${encodeURIComponent(id.data)}`,
      parsed.data,
    );
  } catch (error) {
    return apiFailure(error, 'Those changes could not be saved.');
  }
  land(SYNDICATION_PATH, 'network_saved');
}

/** Activate or retire a network — the pressed button is the move. */
export async function moveNetworkAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;
  const id = IdSchema.safeParse(form.get('networkId'));
  const move = form.get('move');
  if (!id.success || (move !== 'activate' && move !== 'retire')) {
    return failure('That is not a change this page can make.');
  }
  try {
    await send(
      guard.auth.token,
      'POST',
      `/admin/ads/networks/${encodeURIComponent(id.data)}/${move}`,
      undefined,
    );
  } catch (error) {
    return apiFailure(error, 'The network could not be changed.');
  }
  land(SYNDICATION_PATH, OUTCOME_OF_NETWORK_MOVE[move satisfies NetworkMove]);
}

/** Add a slot to an email template, as a draft. */
export async function createSlotAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;
  const parsed = EmailAdSlotWriteSchema.safeParse({
    templateKey: form.get('templateKey'),
    position: form.get('position'),
    name: text(form, 'name') ?? '',
  });
  if (!parsed.success) return refused(parsed.error, 'That slot could not be added.');
  try {
    await send(guard.auth.token, 'POST', '/admin/ads/email/slots', parsed.data);
  } catch (error) {
    return apiFailure(error, 'That slot could not be added.');
  }
  land(EMAIL_ADS_PATH, 'slot_added');
}

/** Rename a slot. */
export async function renameSlotAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;
  const id = IdSchema.safeParse(form.get('slotId'));
  if (!id.success) return failure('That slot could not be identified.');
  const parsed = EmailAdSlotPatchSchema.safeParse({ name: text(form, 'name') ?? '' });
  if (!parsed.success) return refused(parsed.error, 'That name could not be saved.');
  try {
    await send(
      guard.auth.token,
      'PUT',
      `/admin/ads/email/slots/${encodeURIComponent(id.data)}`,
      parsed.data,
    );
  } catch (error) {
    return apiFailure(error, 'That name could not be saved.');
  }
  land(EMAIL_ADS_PATH, 'slot_saved');
}

/** Open, close or reopen a slot — the pressed button is the move. */
export async function moveSlotAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;
  const id = IdSchema.safeParse(form.get('slotId'));
  const move = form.get('move');
  if (!id.success || (move !== 'open' && move !== 'close' && move !== 'reopen')) {
    return failure('That is not a change this page can make.');
  }
  const slotMove: SlotMove = move;
  try {
    await send(
      guard.auth.token,
      'PUT',
      `/admin/ads/email/slots/${encodeURIComponent(id.data)}`,
      EmailAdSlotPatchSchema.parse({ status: SLOT_MOVE_TARGET[slotMove] }),
    );
  } catch (error) {
    return apiFailure(error, 'The slot could not be changed.');
  }
  land(EMAIL_ADS_PATH, OUTCOME_OF_SLOT_MOVE[slotMove]);
}

/** Approve (an optional note) or reject (a note the business reads) a booking. */
export async function decideBookingAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;
  const id = IdSchema.safeParse(form.get('bookingId'));
  const decision = form.get('decision');
  if (!id.success || (decision !== 'approve' && decision !== 'reject')) {
    return failure('That is not a decision this page can make.');
  }
  const note = text(form, 'note');
  const parsed =
    decision === 'reject'
      ? EmailAdRejectionSchema.safeParse({ note: note ?? '' })
      : EmailAdDecisionSchema.safeParse(note === undefined ? {} : { note });
  if (!parsed.success) {
    return failure(
      decision === 'reject'
        ? 'To reject a booking, write the note the business reads.'
        : 'That note could not be sent.',
      {
        fieldErrors: [
          {
            path: 'note',
            code: 'invalid',
            message:
              decision === 'reject' ? 'Required: 1 to 500 characters.' : 'At most 500 characters.',
          },
        ],
        code: 'validation_failed',
      },
    );
  }
  try {
    await send(
      guard.auth.token,
      'POST',
      `/admin/ads/email/bookings/${encodeURIComponent(id.data)}/${decision}`,
      parsed.data,
    );
  } catch (error) {
    return apiFailure(error, 'That decision could not be made.');
  }
  land(EMAIL_ADS_PATH, OUTCOME_OF_DECISION[decision satisfies BookingDecision]);
}

/* ------------------------------------------------------------------ helpers */

async function send(
  token: string,
  method: 'POST' | 'PUT',
  path: string,
  body: unknown,
): Promise<void> {
  await apiFetch<unknown>({
    method,
    path,
    ...(body === undefined ? {} : { body }),
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

function land(path: string, outcome: AdInventoryOutcome): never {
  revalidatePath(path);
  redirect(`${path}?done=${outcome}` as Route);
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** One sentence per box, so a form never shows zod's own words (P106g). */
const BOX_SENTENCES: Readonly<Record<string, string>> = {
  key: 'Lower-case letters, digits and _, 2 to 40, a letter first.',
  adapter: 'The adapter’s key: lower-case letters, digits and _, a letter first.',
  name: 'A name of 1 to 80 characters.',
  templateKey: 'Choose the email the slot sits in.',
  position: 'Choose the top or the bottom of the email.',
};

function refused(error: z.ZodError, message: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => {
      const path = String(issue.path[0] ?? '');
      return { path, code: issue.code, message: BOX_SENTENCES[path] ?? issue.message };
    }),
    code: 'validation_failed',
  });
}

/**
 * An API refusal. The ads module's 4xx carries its sentence (`no_adapter`,
 * `slot_taken`…); a 5xx reaches this console reasonless (q680) and is worded
 * by its status.
 */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  if (error.status >= 500) {
    return failure(
      `${fallback} The API could not do it just now (${error.status}); nothing was stored.`,
      { fieldErrors: [], code: error.code },
    );
  }
  const listed = error.envelope.details?.['fieldErrors'];
  const detailed: FieldError[] = Array.isArray(listed)
    ? listed.flatMap((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null) return [];
        const { path, field, code, message } = entry as Record<string, unknown>;
        const where = typeof path === 'string' ? path : typeof field === 'string' ? field : null;
        if (where === null || typeof message !== 'string') return [];
        return [{ path: where, code: typeof code === 'string' ? code : 'invalid', message }];
      })
    : [];
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailed],
    code: error.code,
  });
}
