'use server';

/**
 * Add a business, claim one, report one — `BIZ-2`, `BIZ-7`, feature map §8 —
 * and open a message thread with one, which is `BIZ-5`'s Message button.
 *
 * ## `Idempotency-Key` on the submission, and only there
 *
 * `POST /businesses/submissions` carries `@RequiresIdempotencyKey()` and
 * refuses a request without one. The reason is in its own header: a retried
 * submission — a flaky connection, a double-tapped button — must not become two
 * rows in a moderation queue and two verification emails. So this action mints
 * one per attempt.
 *
 * "Per attempt" and not per form render: a key that lived in the rendered HTML
 * would make a deliberate second submission after a *failure* collapse into the
 * first. `crypto.randomUUID()` at call time is the right granularity — a
 * duplicate arrives only when the same call is retried by the transport, which
 * is exactly what the header is for.
 *
 * ## The address is verified out of band, and the token never comes back here
 *
 * `add` and `claim` are in `EMAIL_VERIFIED_SUBMISSION_KINDS`: the API emails a
 * link and "the plaintext token is deliberately dropped … which is what makes
 * proving control of the address mean something". So the form's success state
 * says to check the inbox; there is nothing else it could honestly say.
 *
 * ## Duplicate detection refuses, it does not warn
 *
 * An `add` that scores as a duplicate is rejected by the API rather than
 * queued, and the refusal names the listing it matched. That reaches the form as
 * an `ApiError` whose message is shown unchanged — rewording it would lose the
 * one thing the submitter needs, which is *which* listing to claim instead.
 */

import {
  BusinessReportPayloadSchema,
  BusinessSubmissionPayloadSchema,
  type BusinessReportKind,
  type BusinessSubmission,
} from '@jeiger/contracts';

import { redirect } from 'next/navigation';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

/* ------------------------------------------------- contact address link */

/** Where the Confirm press lands: a closed list the page reads back, never a token. */
export type BusinessVerifyResult = 'confirmed' | 'expired' | 'retry';

/**
 * Redeem a business submission's contact-address link (`POST
 * /businesses/submissions/verify`, `@Public()`), **only when a person presses
 * Confirm** (TASK-254b, owner 2026-12-03).
 *
 * The page used to redeem on render, so a mail scanner that opens links
 * (Microsoft Safe Links and the like) confirmed addresses nobody clicked: the
 * test merchant's read verified within minutes. Opening the link now spends
 * nothing; the token comes back in this form's body under CSRF and the
 * same-origin check (no session: the browser that opens it may never have
 * seen JEIGER), and success redirects to a page that carries no token.
 */
export async function confirmBusinessContactAction(form: FormData): Promise<void> {
  let result: BusinessVerifyResult;
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
    const raw = form.get('token');
    const token = typeof raw === 'string' ? raw : '';
    if (token.length < 8 || token.length > 200) {
      result = 'expired';
    } else {
      await apiFetch({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/businesses/submissions/verify',
        body: { token },
      });
      result = 'confirmed';
    }
  } catch (error) {
    // Only the API's own refusal of the token (410, or 400/404 for one it cannot
    // read) is "expired". A timeout, a 5xx or a throttled press is not the
    // merchant's link going bad, and telling them to ask for a new one sends
    // them after something they do not need (owner walk, 2026-12-03).
    result =
      error instanceof ApiError && [400, 404, 410].includes(error.status) ? 'expired' : 'retry';
  }
  redirect(`/businesses/verify?result=${result}`);
}

/* ------------------------------------------------------------------ helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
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
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function optionalNumber(form: FormData, name: string): number | undefined {
  const raw = field(form, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/* --------------------------------------------------- BIZ-2: add and claim */

/**
 * `add` — feature map §8's "Add new business, detect existing, map pin,
 * category, email verify".
 *
 * The coordinates are required by `AddBusinessPayloadSchema` and are validated
 * again server-side by `validateBusinessCoordinates`, which rejects Null Island
 * and a pin outside the named location. This app does not repeat those checks;
 * it surfaces the refusal.
 */
export async function addBusiness(
  _previous: ActionResult<BusinessSubmission> | undefined,
  form: FormData,
): Promise<ActionResult<BusinessSubmission>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const latitude = optionalNumber(form, 'latitude');
  const longitude = optionalNumber(form, 'longitude');
  if (latitude === undefined || longitude === undefined) {
    return failure('Place a pin on the map so people can find the business.', {
      fieldErrors: [{ path: 'coordinates', code: 'required', message: 'A map pin is required.' }],
    });
  }

  const payload = {
    kind: 'add' as const,
    name: field(form, 'name'),
    categoryIds: form
      .getAll('categoryIds')
      .filter((value): value is string => typeof value === 'string' && value.length > 0),
    address: {
      line1: field(form, 'line1') ?? null,
      line2: field(form, 'line2') ?? null,
      /*
       * `locality`, not `city`. `BusinessAddressSchema` is `.strict()` and
       * names the field `locality` — every other address in the platform does
       * — so an extra `city` key made `BusinessSubmissionPayloadSchema` refuse
       * **every** add-a-business submission with `Unrecognized key: "city"`.
       * P28 wrote the form, P29 wrote this, and nothing between them parsed a
       * real payload; found by P33, whose claim flow goes through the same
       * union. The input keeps the name a person reads.
       */
      locality: field(form, 'city') ?? null,
      region: field(form, 'region') ?? null,
      postalCode: field(form, 'postalCode') ?? null,
      country: field(form, 'country') ?? null,
    },
    coordinates: { latitude, longitude },
    ...(field(form, 'locationId') === undefined ? {} : { locationId: field(form, 'locationId') }),
    ...(field(form, 'phone') === undefined ? {} : { phone: field(form, 'phone') }),
    ...(field(form, 'website') === undefined ? {} : { website: field(form, 'website') }),
    contactEmail: field(form, 'contactEmail'),
  };

  return submit(payload, guarded.token, 'That business could not be submitted.');
}

/**
 * `claim` — feature map §8's "Claim existing, ownership transfer".
 *
 * `evidenceMediaIds` are uploaded through `/api/media` before this runs, owned
 * by the business being claimed. A claim with no evidence is allowed by the
 * schema (`max(10)`, no minimum) and is a weaker claim, which is an
 * administrator's judgement rather than this form's.
 */
export async function claimBusiness(
  _previous: ActionResult<BusinessSubmission> | undefined,
  form: FormData,
): Promise<ActionResult<BusinessSubmission>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const payload = {
    kind: 'claim' as const,
    businessId: field(form, 'businessId'),
    contactEmail: field(form, 'contactEmail'),
    evidenceMediaIds: form
      .getAll('evidenceMediaIds')
      .filter((value): value is string => typeof value === 'string' && value.length > 0),
    statement: field(form, 'statement'),
  };

  return submit(payload, guarded.token, 'That claim could not be submitted.');
}

/** Validate against the shared union and post it with a fresh idempotency key. */
async function submit(
  payload: Record<string, unknown>,
  token: string,
  fallback: string,
): Promise<ActionResult<BusinessSubmission>> {
  const parsed = BusinessSubmissionPayloadSchema.safeParse(payload);
  if (!parsed.success) return fromZod(parsed.error, fallback);

  const { kind, ...rest } = parsed.data;

  try {
    return success(
      await apiFetch<BusinessSubmission>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/businesses/submissions',
        body: { kind, payload: rest },
        accessToken: token,
        // See the header: per attempt, not per render.
        idempotencyKey: crypto.randomUUID(),
      }),
    );
  } catch (error) {
    return fromApi(error, fallback);
  }
}

/* --------------------------------------- BIZ-7: duplicates, fraud and edits */

/**
 * Report a duplicate, report fraud, or suggest an edit.
 *
 * One endpoint and three payloads, and **the queue is derived from the kind,
 * never chosen** — the API says so and the reason is worth repeating here,
 * because it is the sort of thing a form would helpfully offer: "otherwise a
 * spammer would choose the shorter one".
 */
export async function reportBusiness(
  _previous: ActionResult<{ id: string; kind: BusinessReportKind }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string; kind: BusinessReportKind }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const businessId = field(form, 'businessId');
  if (businessId === undefined) return failure('That listing could not be identified.');

  const kind = field(form, 'kind');
  const note = field(form, 'note');

  const payload =
    kind === 'duplicate'
      ? {
          kind,
          duplicateOfId: field(form, 'duplicateOfId'),
          ...(note === undefined ? {} : { note }),
        }
      : kind === 'fraud'
        ? { kind, reason: field(form, 'reason') }
        : {
            kind: 'suggested_edit' as const,
            changes: suggestedChanges(form),
            ...(note === undefined ? {} : { note }),
          };

  const parsed = BusinessReportPayloadSchema.safeParse(payload);
  if (!parsed.success) return fromZod(parsed.error, 'That report could not be sent.');

  const { kind: reportKind, ...rest } = parsed.data;

  try {
    return success(
      await apiFetch<{ id: string; kind: BusinessReportKind }>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `/businesses/${businessId}/reports`,
        body: { kind: reportKind, payload: rest },
        accessToken: guarded.token,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That report could not be sent.');
  }
}

/**
 * The fields a suggested edit proposes.
 *
 * Only what the form actually offers, and only what was filled in: an empty
 * field means "no opinion", not "set this to nothing". The payload is the same
 * shape a `PATCH` would take, deliberately — an administrator working the
 * edit-review queue applies it rather than retyping it.
 */
function suggestedChanges(form: FormData): Record<string, unknown> {
  const changes: Record<string, unknown> = {};

  for (const name of ['name', 'description', 'phone', 'website'] as const) {
    const value = field(form, name);
    if (value !== undefined) changes[name] = value;
  }

  const line1 = field(form, 'line1');
  const city = field(form, 'city');
  if (line1 !== undefined || city !== undefined) {
    changes['address'] = {
      line1: line1 ?? null,
      line2: field(form, 'line2') ?? null,
      city: city ?? null,
      region: field(form, 'region') ?? null,
      postalCode: field(form, 'postalCode') ?? null,
      country: field(form, 'country') ?? null,
    };
  }

  return changes;
}

/* ---------------------------------------------- BIZ-5: the Message button */

/**
 * Open a `user_business` thread (`BIZ-5`, `INB-1`, feature map §24).
 *
 * `participantIds` is empty and the business is named instead: the API resolves
 * who on the business's team is reachable, which is the part this app must not
 * guess. Opening a thread that already exists returns the existing one and
 * costs no allowance, so the Message button is safe to press twice.
 *
 * The first message travels with the open, because §24's anti-spam heuristic
 * needs its body to decide the thread's initial lead status — sending it
 * separately would classify every thread as though it were empty.
 */
export async function openBusinessThread(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const businessId = field(form, 'businessId');
  if (businessId === undefined) return failure('That listing could not be identified.');

  const body = field(form, 'body');
  if (body === undefined) return failure('Write a message first.');

  try {
    return success(
      await apiFetch<{ id: string }>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/conversations',
        body: { kind: 'user_business', participantIds: [], businessId, body },
        accessToken: guarded.token,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That message could not be sent.');
  }
}
