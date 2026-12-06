'use server';

/**
 * Adding a business and claiming one (`BIZ-2`, feature map §8).
 *
 * ## Neither is guarded by a membership, and cannot be
 *
 * `authorise` needs a listing the caller already works at. These are the two
 * actions that run *before* there is one — a first-time business owner holds no
 * grant anywhere — so they use `authoriseAccount`, which checks the origin, the
 * CSRF token and the session and stops there.
 *
 * That is not a gap. `POST /businesses/submissions` carries no `@Requires()`
 * and no permission by design: adding a business and claiming one are how an
 * account *acquires* a business relationship, and gating them on having one
 * would be a door that only opens from inside. Every submission is reviewed by
 * an operator before it changes anything.
 *
 * ## The payload is validated against the **shared union**
 *
 * `BusinessSubmissionPayloadSchema` is the same discriminated union the API
 * parses with, so a payload this accepts is one the API accepts. Writing a
 * local schema instead would be a second copy of seven payload shapes, and the
 * one that drifts — which is exactly how `apps/web` shipped an
 * add-a-business form that sent `city` where the contract says `locality` and
 * refused every submission. Found by this task; fixed there.
 *
 * ## `Idempotency-Key` per attempt
 *
 * Required by the route. A retried request on a flaky connection must not file
 * the same claim twice — two claims on one listing is two decisions for one
 * request, and the second is a duplicate an operator has to work out is a
 * duplicate.
 *
 * ## The email verification link is not returned
 *
 * `SubmissionService` drops the plaintext token deliberately: it exists in the
 * email and nowhere else, which is what makes proving control of the address
 * mean something. The screen says "check your email" rather than offering a
 * link.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  BusinessSubmissionPayloadSchema,
  type BusinessSubmission,
  type GeocodeResponse,
} from '@jeiger/contracts';

import { fromZod, success, type ActionResult } from '@/actions/action-result';
import { authoriseAccount } from '@/actions/guard';
import {
  addressQuery,
  normalisePhone,
  normaliseWebsite,
  parsePin,
  primaryFirst,
  type Pin,
} from '@/lib/add-business-form';
import { apiFailure } from '@/lib/server/api-failure';
import { ONBOARDING_PATH } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

export async function addBusinessAction(
  _previous: ActionResult<BusinessSubmission> | undefined,
  form: FormData,
): Promise<ActionResult<BusinessSubmission>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  /*
   * TASK-195b. What people type, made into what the schema takes
   * (`lib/add-business-form.ts`): a local phone for the chosen country, a site
   * without `https://`, a pin pasted as numbers or as a maps link.
   */
  const country = field(form, 'country')?.toUpperCase();
  const phone = field(form, 'phone');
  const website = field(form, 'website');
  const address = {
    line1: field(form, 'line1'),
    line2: field(form, 'line2'),
    locality: field(form, 'locality'),
    region: field(form, 'region'),
    postalCode: field(form, 'postalCode'),
    country,
  };

  /*
   * Both or nothing. `validateBusinessCoordinates` refuses `(0, 0)` at the
   * API because it is what a form submits when the map never loaded, and
   * sending a half-parsed pair would turn a missing pin into a shop in the
   * Gulf of Guinea. With no pin, the address is geocoded when the deployment
   * has a provider (`geo.geocoder_provider`); without one, the form asks.
   */
  const pin =
    parsePin(field(form, 'pin')) ?? (await geocoded(addressQuery(address), allowed.token));

  const result = await submit(
    {
      kind: 'add',
      name: field(form, 'name'),
      categoryIds: primaryFirst(list(form, 'categoryIds'), field(form, 'primaryCategoryId')),
      address: {
        line1: address.line1 ?? null,
        line2: address.line2 ?? null,
        locality: address.locality ?? null,
        region: address.region ?? null,
        postalCode: address.postalCode ?? null,
        country: country ?? null,
      },
      ...(pin === undefined ? {} : { coordinates: pin }),
      ...(phone === undefined ? {} : { phone: normalisePhone(phone, country) }),
      ...(website === undefined ? {} : { website: normaliseWebsite(website) }),
      contactEmail: field(form, 'contactEmail'),
    },
    allowed.token,
    'Some details need fixing before this can be sent. They are marked below.',
  );

  /*
   * TASK-266 (PRD §12 q1482): the listing exists now, `pending` and owned by
   * this account, so the owner goes straight to its dashboard — where the
   * overview says what happens next — instead of staying on a sent form.
   */
  const businessId = result.ok ? result.data.businessId : null;
  if (typeof businessId === 'string' && /^[0-9a-f-]{36}$/iu.test(businessId)) {
    redirect(`/b/${businessId}?added=1` as never);
  }
  return result;
}

/**
 * Send a submission's contact-address link again
 * (`POST /businesses/submissions/:id/resend`, the API's own recovery path).
 *
 * Nothing called that route until 2026-11-22: a link that expired or never
 * arrived left the listing unapprovable for good. A plain form posted from
 * "My submissions", so it lands back there with a closed-list outcome the
 * page words (`?resent=1`, `?resent=0`).
 */
export async function resendSubmissionLinkAction(form: FormData): Promise<void> {
  // TASK-266: pressed on a pending listing's overview, it lands back there.
  const from = field(form, 'businessId');
  const back =
    from !== undefined && /^[0-9a-f-]{36}$/iu.test(from)
      ? `/b/${from}`
      : field(form, 'from') === 'home'
        ? '/'
        : ONBOARDING_PATH;
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) redirect(`${back}?resent=0` as never);
  const id = field(form, 'submissionId');
  let sent = false;
  if (id !== undefined && /^[0-9a-f-]{36}$/iu.test(id)) {
    try {
      await apiFetch({
        method: 'POST',
        path: `/businesses/submissions/${id}/resend`,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      });
      sent = true;
    } catch {
      sent = false;
    }
  }
  redirect(`${back}?resent=${sent ? '1' : '0'}` as never);
}

/**
 * Withdraw a submission nobody has decided yet (`DELETE
 * /businesses/submissions/:id`, the API's own route since BIZ-2).
 *
 * Nothing pressed it until 2026-12-06, when a browser's autofill filed
 * "Captain's Bar" as "Web Development" and its owner had no way to take the
 * wrong one back. A withdrawn add also hides the pending listing it made
 * (TASK-266). Lands back where it was pressed with `?withdrawn=1|0`.
 */
export async function withdrawSubmissionAction(form: FormData): Promise<void> {
  const back = field(form, 'from') === 'home' ? '/' : ONBOARDING_PATH;
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) redirect(`${back}?withdrawn=0` as never);
  const id = field(form, 'submissionId');
  let done = false;
  if (id !== undefined && /^[0-9a-f-]{36}$/iu.test(id)) {
    try {
      await apiFetch({
        method: 'DELETE',
        path: `/businesses/submissions/${id}`,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      });
      done = true;
    } catch {
      done = false;
    }
  }
  revalidatePath('/', 'layout');
  redirect(`${back}?withdrawn=${done ? '1' : '0'}` as never);
}

/**
 * The first geocoder answer for `query`, or `undefined`.
 *
 * Every failure is `undefined`: no provider (503, the shipped `none`), a
 * provider that is down, a throttle. The form then asks for the pin, which is
 * the same thing it would have asked for with no geocoder at all — so a
 * missing provider costs the owner one field, never the submission.
 */
async function geocoded(query: string | undefined, token: string): Promise<Pin | undefined> {
  if (query === undefined) return undefined;
  try {
    const answer = await apiFetch<GeocodeResponse>({
      path: `/geo/geocode?${new URLSearchParams({ q: query, limit: '1' }).toString()}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return answer.results[0]?.coordinates;
  } catch {
    return undefined;
  }
}

export async function claimBusinessAction(
  _previous: ActionResult<BusinessSubmission> | undefined,
  form: FormData,
): Promise<ActionResult<BusinessSubmission>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  return submit(
    {
      kind: 'claim',
      businessId: field(form, 'businessId'),
      contactEmail: field(form, 'contactEmail'),
      /*
       * Uploaded through `/api/media` before this runs. A claim with no
       * evidence is allowed by the schema and is simply a weaker claim, which
       * is an administrator's judgement rather than this form's.
       */
      evidenceMediaIds: list(form, 'evidenceMediaIds'),
      statement: field(form, 'statement'),
    },
    allowed.token,
    'That claim could not be submitted.',
  );
}

/**
 * Feature map §8's five listing-change flows — a name change, a rebrand, a
 * relocation, a transfer, or giving the listing up.
 *
 * One action because all five are *submit → an administrator decides →
 * something happens to a listing*, and the union is what says which. The
 * caller must hold `permission.business.edit` at the listing, which is checked
 * by the page that renders the form and again by the API.
 */
export async function requestListingChangeAction(
  _previous: ActionResult<BusinessSubmission> | undefined,
  form: FormData,
): Promise<ActionResult<BusinessSubmission>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const kind = field(form, 'kind') ?? '';
  const businessId = field(form, 'businessId');
  const statement = field(form, 'statement');
  const latitude = numberField(form, 'latitude');
  const longitude = numberField(form, 'longitude');

  const payload: Record<string, unknown> =
    kind === 'name_change'
      ? { kind, businessId, name: field(form, 'name'), statement: statement ?? null }
      : kind === 'rebrand'
        ? {
            kind,
            businessId,
            name: field(form, 'name'),
            preferredOutcome: field(form, 'preferredOutcome'),
            statement,
          }
        : kind === 'relocation'
          ? {
              kind,
              businessId,
              address: {
                line1: field(form, 'line1') ?? null,
                line2: field(form, 'line2') ?? null,
                locality: field(form, 'locality') ?? null,
                region: field(form, 'region') ?? null,
                postalCode: field(form, 'postalCode') ?? null,
                country: field(form, 'country')?.toUpperCase() ?? null,
              },
              ...(latitude === undefined || longitude === undefined
                ? {}
                : { coordinates: { latitude, longitude } }),
              preferredOutcome: field(form, 'preferredOutcome'),
              statement,
            }
          : kind === 'transfer'
            ? { kind, businessId, toUserId: field(form, 'toUserId'), statement }
            : { kind, businessId, statement };

  const result = await submit(payload, allowed.token, 'That request could not be submitted.');
  if (result.ok && businessId !== undefined) {
    revalidatePath(`/b/${businessId}/listing`);
  }
  return result;
}

/** Validate against the shared union and post it with a fresh idempotency key. */
async function submit(
  payload: Record<string, unknown>,
  token: string,
  fallback: string,
): Promise<ActionResult<BusinessSubmission>> {
  const parsed = BusinessSubmissionPayloadSchema.safeParse(payload);
  if (!parsed.success) return fromZod(parsed.error, fallback);

  // The API takes `{ kind, payload }` and merges them back, so the discriminant
  // travels once rather than twice.
  const { kind, ...rest } = parsed.data;

  try {
    const created = await apiFetch<BusinessSubmission>({
      method: 'POST',
      path: '/businesses/submissions',
      body: { kind, payload: rest },
      accessToken: token,
      forward: await forwardedFromHeaders(),
      idempotencyKey: crypto.randomUUID(),
    });

    revalidatePath(ONBOARDING_PATH);
    return success(created);
  } catch (error) {
    return apiFailure(error);
  }
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function numberField(form: FormData, name: string): number | undefined {
  const raw = field(form, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function list(form: FormData, name: string): string[] {
  return form
    .getAll(name)
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
}
