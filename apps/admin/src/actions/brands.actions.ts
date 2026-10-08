'use server';

/**
 * Monetization ▸ White-label Brands' writes (TASK-107e · `MON-4`; ADR-011,
 * ADR-171). The API audits each in the transaction that makes it.
 *
 * A brand is a commercial agreement that puts a storefront on sale, so every
 * write asks `permission.finance.manage` (PRD §12 q1174), the partner
 * registry's write.
 *
 * The boxes are parsed with the **contracts' own write schemas** — a theme
 * box with its key's catalogue schema (`themeValueOf`) — before a request is
 * made, so most refusals land on their box in a sentence (P106g); the API
 * still judges the state (`invalid_transition`, `partner_not_active`,
 * `hostname_taken`, `not_verified`, the `white_label` flag), and its refusal
 * is shown as it words it.
 *
 * Every write changes what the brand page draws, so each `redirect()`s with a
 * closed-list outcome (`?done=`) — a refresh after a returned success left a
 * list stale (the admin e2e rule).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  BrandDomainInputSchema,
  BrandFeatureSetWriteSchema,
  BrandInputSchema,
  BrandPayoutSchema,
  BrandSchema,
  BrandTransitionSchema,
  BrandUpdateSchema,
  IdSchema,
  brandActionNeedsReason,
  type FieldError,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  BRAND_ACTION_LABELS,
  BRAND_PAYOUTS_PATH,
  BRANDS_PATH,
  OUTCOME_OF_BRAND_ACTION,
  brandPath,
  brandPayoutPath,
  isThemeSetting,
  themeValueOf,
  type BrandOutcome,
} from '@/lib/brand-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const FINANCE = 'permission.finance.manage';

export interface BrandSaved {
  readonly id: string;
}

type Result = Promise<ActionResult<BrandSaved>>;

/** Register a brand (`draft`) for a `brand` partner, then open its page. */
export async function createBrandAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const parsed = BrandInputSchema.safeParse({
    slug: text(form, 'slug') ?? '',
    name: text(form, 'name') ?? '',
    operatorPartnerId: text(form, 'operatorPartnerId') ?? '',
    defaultCountry: (text(form, 'defaultCountry') ?? '').toUpperCase(),
  });
  if (!parsed.success) return refused(parsed.error, 'That brand could not be registered.');

  let created: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/brands',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const brand = BrandSchema.safeParse(answer);
    if (!brand.success) {
      revalidatePath(BRANDS_PATH);
      return failure(
        'The brand was registered, but its answer could not be read. Reload the list.',
      );
    }
    created = brand.data.id;
  } catch (error) {
    return apiFailure(error, 'That brand could not be registered.');
  }
  revalidatePath(BRANDS_PATH);
  redirect(href(brandPath(created), 'registered'));
}

/** Replace the name and default country; the slug never changes. */
export async function updateBrandAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('brandId'));
  if (!id.success) return failure('That brand could not be identified.');
  const parsed = BrandUpdateSchema.safeParse({
    name: text(form, 'name') ?? '',
    defaultCountry: (text(form, 'defaultCountry') ?? '').toUpperCase(),
  });
  if (!parsed.success) return refused(parsed.error, 'Those changes could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/brands/${encodeURIComponent(id.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those changes could not be saved.');
  }
  revalidatePath(BRANDS_PATH);
  redirect(href(brandPath(id.data), 'saved'));
}

/**
 * Activate, suspend, reinstate or retire — the pressed button is the action.
 * Suspend and retire need a reason (`brandActionNeedsReason`, the list the
 * service refuses on), asked here before any request.
 */
export async function transitionBrandAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('brandId'));
  if (!id.success) return failure('That brand could not be identified.');
  const parsed = BrandTransitionSchema.safeParse({
    action: form.get('action'),
    reason: text(form, 'reason') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That is not a change this page can make.');
  if (brandActionNeedsReason(parsed.data.action) && parsed.data.reason === null) {
    const verb = BRAND_ACTION_LABELS[parsed.data.action].label.toLowerCase();
    return failure(`To ${verb} a brand, give a reason.`, {
      fieldErrors: [
        {
          path: 'reason',
          code: 'required',
          message: 'Say why — it is kept on the brand and in the audit log.',
        },
      ],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/brands/${encodeURIComponent(id.data)}/status`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The brand could not be changed.');
  }
  revalidatePath(BRANDS_PATH);
  redirect(href(brandPath(id.data), OUTCOME_OF_BRAND_ACTION[parsed.data.action]));
}

/** Claim a hostname: `pending` until its TXT challenge is published and verified. */
export async function addBrandDomainAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('brandId'));
  if (!id.success) return failure('That brand could not be identified.');
  const parsed = BrandDomainInputSchema.safeParse({ hostname: text(form, 'hostname') ?? '' });
  if (!parsed.success) return refused(parsed.error, 'That domain could not be claimed.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/brands/${encodeURIComponent(id.data)}/domains`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That domain could not be claimed.');
  }
  redirect(href(brandPath(id.data), 'domain_claimed'));
}

/** Look the domain's TXT challenge up; verified when it is published. */
export async function verifyBrandDomainAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const ids = brandAndDomain(form);
  if (ids === null) return failure('That domain could not be identified.');
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/brands/${encodeURIComponent(ids.brandId)}/domains/${encodeURIComponent(ids.domainId)}/verify`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The domain could not be verified.');
  }
  redirect(href(brandPath(ids.brandId), 'domain_verified'));
}

/** Give a hostname up; it stops answering as the brand at once. */
export async function removeBrandDomainAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const ids = brandAndDomain(form);
  if (ids === null) return failure('That domain could not be identified.');
  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/brands/${encodeURIComponent(ids.brandId)}/domains/${encodeURIComponent(ids.domainId)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The domain could not be removed.');
  }
  redirect(href(brandPath(ids.brandId), 'domain_removed'));
}

/**
 * Set one theme setting for the brand, or put it back to JEIGER's value
 * (`intent=reset`). The box is read into the value its key's catalogue schema
 * accepts before any request (`themeValueOf`).
 */
export async function saveBrandSettingAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('brandId'));
  if (!id.success) return failure('That brand could not be identified.');
  const key = form.get('key');
  if (!isThemeSetting(key)) return failure('That is not a setting a brand’s theme has.');
  const path = `/admin/brands/${encodeURIComponent(id.data)}/settings/${encodeURIComponent(key)}`;

  if (form.get('intent') === 'reset') {
    try {
      await apiFetch<unknown>({
        method: 'DELETE',
        path,
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
      });
    } catch (error) {
      return apiFailure(error, 'The setting could not be put back.');
    }
    redirect(href(brandPath(id.data), 'setting_reset'));
  }

  const read = themeValueOf(key, String(form.get('value') ?? ''));
  if (!read.ok) {
    return failure('That setting could not be saved.', {
      fieldErrors: [{ path: 'value', code: 'invalid', message: read.message }],
      code: 'validation_failed',
    });
  }
  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path,
      body: { value: read.value },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That setting could not be saved.', 'value');
  }
  redirect(href(brandPath(id.data), 'setting_saved'));
}

/** Replace the flags switched off on the brand's storefront — the ticked boxes. */
export async function saveBrandFeaturesAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('brandId'));
  if (!id.success) return failure('That brand could not be identified.');
  const parsed = BrandFeatureSetWriteSchema.safeParse({
    disabled: form.getAll('disabled').map(String),
  });
  if (!parsed.success) return refused(parsed.error, 'That feature set could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/brands/${encodeURIComponent(id.data)}/features`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That feature set could not be saved.');
  }
  redirect(href(brandPath(id.data), 'features_saved'));
}

/**
 * Try a failed operator payout again (`POST /admin/brand-payouts/:id/retry`).
 * The same ledger row and Stripe idempotency key are reused, so it can never
 * pay twice; the API audits the attempt.
 */
export async function retryBrandPayoutAction(
  _previous: ActionResult<BrandSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const payoutId = IdSchema.safeParse(form.get('payoutId'));
  if (!payoutId.success) return failure('That payout could not be identified.');
  try {
    BrandPayoutSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/admin/brand-payouts/${encodeURIComponent(payoutId.data)}/retry`,
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return apiFailure(error, 'The payout could not be retried.');
  }
  revalidatePath(BRAND_PAYOUTS_PATH);
  redirect(href(brandPayoutPath(payoutId.data), 'retried'));
}

/* ------------------------------------------------------------------ helpers */

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function brandAndDomain(
  form: FormData,
): { readonly brandId: string; readonly domainId: string } | null {
  const brandId = IdSchema.safeParse(form.get('brandId'));
  const domainId = IdSchema.safeParse(form.get('domainId'));
  return brandId.success && domainId.success
    ? { brandId: brandId.data, domainId: domainId.data }
    : null;
}

function href(path: string, outcome: BrandOutcome): Route {
  return `${path}?done=${outcome}` as Route;
}

/** One sentence per box, so a form never shows zod's "Too small: expected string…" (P106g). */
const BOX_SENTENCES: Readonly<Record<string, string>> = {
  slug: 'Lower-case letters, digits and hyphens, starting with a letter or digit; at most 64.',
  name: 'A name of 1 to 120 characters.',
  operatorPartnerId: 'Choose the brand partner that operates it.',
  defaultCountry: 'A two-letter country code, e.g. GB.',
  action: 'Choose a change this page offers.',
  reason: 'At most 1 000 characters.',
  hostname: 'A hostname such as shop.example.com — no scheme, port or path.',
  disabled: 'Each flag once, from the list.',
};

function refused(error: z.ZodError, message: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => {
      const path = issue.path[0] === undefined ? '' : String(issue.path[0]);
      return { path, code: issue.code, message: BOX_SENTENCES[path] ?? issue.message };
    }),
    code: 'validation_failed',
  });
}

/**
 * An API refusal. The brand routes put their `{ path, message }` list in
 * `details.fieldErrors`, Nest's pipe puts `{ field, … }` there — both are read
 * (the P101h rule). A setting's refusal names the key's schema path, so it is
 * put on the one box the form has (`onto`).
 */
function apiFailure(error: unknown, fallback: string, onto?: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  const listed = error.envelope.details?.['fieldErrors'];
  const detailed: FieldError[] = Array.isArray(listed)
    ? listed.flatMap((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null) return [];
        const { path, field, code, message } = entry as Record<string, unknown>;
        const where = typeof path === 'string' ? path : typeof field === 'string' ? field : null;
        if (where === null || typeof message !== 'string') return [];
        return [
          {
            path: onto ?? where,
            code: typeof code === 'string' ? code : 'invalid',
            message,
          },
        ];
      })
    : [];
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailed],
    code: error.code,
  });
}
