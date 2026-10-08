'use server';

/**
 * Monetization ▸ Partnerships/Affiliates' writes (TASK-106l · `MON-4`;
 * ADR-164). The API audits each in the transaction that makes it.
 *
 * Every write commits JEIGER to paying somebody, so every one asks
 * `permission.finance.manage` (PRD §12 q1114), the fee schedule's write.
 *
 * The boxes are parsed with the **contracts' own write schemas** before a
 * request is made, so most refusals land on their box, worded per box rather
 * than in zod's words (P106g); the API still judges the state under its row
 * lock (`invalid_transition`, `not_active`, `already_partner`, the
 * `affiliates` flag), and its refusal is shown as it words it.
 *
 * A registration, a transition, a contract and a link each change which
 * controls the page should draw, so they `redirect()` with a closed-list
 * outcome (`?done=`); an edit of the partner's own fields stays on the page
 * (`revalidatePath` + `refresh()`, the P85e rule) and keeps its boxes (P88e).
 *
 * TASK-106u adds retrying a failed payout and recording an ordering
 * provider's statement — both money, both `permission.finance.manage`, both
 * audited by the API. A retry reuses the payout's ledger row and transfer key,
 * so it can never pay twice; a statement decides each claim once.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  AffiliateLinkInputSchema,
  AffiliateLinkSchema,
  AffiliatePayoutSchema,
  IdSchema,
  OrderingStatementInputSchema,
  OrderingStatementSchema,
  PartnerContractInputSchema,
  PartnerContractTransitionSchema,
  PartnerInputSchema,
  PartnerSchema,
  PartnerTransitionSchema,
  PartnerUpdateSchema,
  partnerActionNeedsReason,
  type FieldError,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { utcInputToIso } from '@/lib/cms-editing';
import {
  AFFILIATES_PATH,
  CONVERSIONS_PATH,
  OUTCOME_OF_CONTRACT_ACTION,
  OUTCOME_OF_PARTNER_ACTION,
  ORDERING_STATEMENTS_PATH,
  PARTNER_ACTION_LABELS,
  PAYOUTS_PATH,
  orderingStatementPath,
  partnerPath,
  payoutPath,
  statementLinesOf,
  type PartnerOutcome,
} from '@/lib/partner-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const FINANCE = 'permission.finance.manage';

export interface PartnerSaved {
  readonly id: string;
}

type Result = Promise<ActionResult<PartnerSaved>>;

/** Register a partner (`pending`), then open its page. */
export async function createPartnerAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const parsed = PartnerInputSchema.safeParse({
    kind: form.get('kind'),
    name: text(form, 'name') ?? '',
    country: (text(form, 'country') ?? '').toUpperCase(),
    businessId: text(form, 'businessId') ?? null,
    userId: text(form, 'userId') ?? null,
    website: text(form, 'website') ?? null,
    notes: text(form, 'notes') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That partner could not be registered.');

  let created: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/partners',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const partner = PartnerSchema.safeParse(answer);
    if (!partner.success) {
      revalidatePath(AFFILIATES_PATH);
      return failure(
        'The partner was registered, but its answer could not be read. Reload the list.',
      );
    }
    created = partner.data.id;
  } catch (error) {
    return apiFailure(error, 'That partner could not be registered.');
  }
  revalidatePath(AFFILIATES_PATH);
  redirect(href(partnerPath(created), 'registered'));
}

/** Replace the name, site and notes; the page stays where it is. */
export async function updatePartnerAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('partnerId'));
  if (!id.success) return failure('That partner could not be identified.');
  const parsed = PartnerUpdateSchema.safeParse({
    name: text(form, 'name') ?? '',
    website: text(form, 'website') ?? null,
    notes: text(form, 'notes') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'Those changes could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/partners/${encodeURIComponent(id.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those changes could not be saved.');
  }
  revalidatePath(partnerPath(id.data));
  revalidatePath(AFFILIATES_PATH);
  refresh();
  return success({ id: id.data });
}

/**
 * Activate, suspend, reinstate or terminate — the pressed button is the
 * action. Suspend and terminate need a reason (`partnerActionNeedsReason`,
 * the list the service refuses on), asked here before any request.
 */
export async function transitionPartnerAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('partnerId'));
  if (!id.success) return failure('That partner could not be identified.');
  const parsed = PartnerTransitionSchema.safeParse({
    action: form.get('action'),
    reason: text(form, 'reason') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That is not a change this page can make.');
  if (partnerActionNeedsReason(parsed.data.action) && parsed.data.reason === null) {
    const verb = PARTNER_ACTION_LABELS[parsed.data.action].label.toLowerCase();
    return failure(`To ${verb} a partner, give a reason.`, {
      fieldErrors: [
        { path: 'reason', code: 'required', message: `Say why — the partner is told.` },
      ],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/partners/${encodeURIComponent(id.data)}/status`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The partner could not be changed.');
  }
  revalidatePath(AFFILIATES_PATH);
  revalidatePath(CONVERSIONS_PATH);
  redirect(href(partnerPath(id.data), OUTCOME_OF_PARTNER_ACTION[parsed.data.action]));
}

/** Draft a contract: its dates (typed in UTC), cookie window and terms. */
export async function createContractAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('partnerId'));
  if (!id.success) return failure('That partner could not be identified.');

  const startsText = text(form, 'startsAt') ?? '';
  const endsText = text(form, 'endsAt');
  const startsAt = utcInputToIso(startsText);
  const endsAt = endsText === undefined ? null : utcInputToIso(endsText);
  const dateErrors: FieldError[] = [
    ...(startsAt === null
      ? [{ path: 'startsAt', code: 'invalid', message: 'A date and time in UTC.' }]
      : []),
    ...(endsText !== undefined && endsAt === null
      ? [{ path: 'endsAt', code: 'invalid', message: 'A date and time in UTC, or empty.' }]
      : []),
  ];
  if (dateErrors.length > 0) {
    return failure('That contract could not be drafted.', {
      fieldErrors: dateErrors,
      code: 'validation_failed',
    });
  }

  const windowText = text(form, 'cookieWindowDays') ?? '';
  const parsed = PartnerContractInputSchema.safeParse({
    startsAt,
    endsAt,
    cookieWindowDays: /^\d{1,3}$/u.test(windowText) ? Number(windowText) : Number.NaN,
    attributionModel: form.get('attributionModel'),
    terms: text(form, 'terms') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That contract could not be drafted.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/partners/${encodeURIComponent(id.data)}/contracts`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That contract could not be drafted.');
  }
  redirect(href(partnerPath(id.data), 'drafted'));
}

/** Activate a draft (ending the active one) or end a contract. */
export async function transitionContractAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const partnerId = IdSchema.safeParse(form.get('partnerId'));
  const contractId = IdSchema.safeParse(form.get('contractId'));
  if (!partnerId.success || !contractId.success) {
    return failure('That contract could not be identified.');
  }
  const parsed = PartnerContractTransitionSchema.safeParse({ action: form.get('action') });
  if (!parsed.success) return failure('That is not a change this page can make.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/partners/${encodeURIComponent(partnerId.data)}/contracts/${encodeURIComponent(contractId.data)}/status`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The contract could not be changed.');
  }
  revalidatePath(AFFILIATES_PATH);
  redirect(href(partnerPath(partnerId.data), OUTCOME_OF_CONTRACT_ACTION[parsed.data.action]));
}

/** Make a link on the partner's behalf to a product or a listing, by id. */
export async function createLinkAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('partnerId'));
  if (!id.success) return failure('That partner could not be identified.');
  const parsed = AffiliateLinkInputSchema.safeParse({
    targetKind: form.get('targetKind'),
    targetId: text(form, 'targetId') ?? '',
    label: text(form, 'label') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That link could not be made.');

  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/partners/${encodeURIComponent(id.data)}/links`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    if (!AffiliateLinkSchema.safeParse(answer).success) {
      return failure('The link was made, but its answer could not be read. Reload the page.');
    }
  } catch (error) {
    return apiFailure(error, 'That link could not be made.');
  }
  redirect(href(partnerPath(id.data), 'linked'));
}

/** Disable a link: no more clicks; windows already given stand. */
export async function disableLinkAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const partnerId = IdSchema.safeParse(form.get('partnerId'));
  const linkId = IdSchema.safeParse(form.get('linkId'));
  if (!partnerId.success || !linkId.success) {
    return failure('That link could not be identified.');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/partners/${encodeURIComponent(partnerId.data)}/links/${encodeURIComponent(linkId.data)}/disable`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The link could not be disabled.');
  }
  redirect(href(partnerPath(partnerId.data), 'disabled'));
}

/* ---------------------------------------------------------- payouts (106u) */

/** Try a failed payout again: the same ledger row and transfer key, so never twice. */
export async function retryPayoutAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const payoutId = IdSchema.safeParse(form.get('payoutId'));
  if (!payoutId.success) return failure('That payout could not be identified.');

  try {
    AffiliatePayoutSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/admin/affiliate-payouts/${encodeURIComponent(payoutId.data)}/retry`,
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return apiFailure(error, 'The payout could not be retried.');
  }
  revalidatePath(PAYOUTS_PATH);
  redirect(href(payoutPath(payoutId.data), 'retried'));
}

/* ---------------------------------------------- ordering statements (106u) */

/**
 * Record a provider's statement as finance received it. The lines box is read
 * line by line in each line's own currency (`statementLinesOf`), then the
 * whole is parsed with the contracts' input schema before any request.
 */
export async function recordOrderingStatementAction(
  _previous: ActionResult<PartnerSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const lines = statementLinesOf(String(form.get('lines') ?? ''));
  if (!lines.ok) {
    return failure('Some lines could not be read.', {
      fieldErrors: lines.problems.map((message) => ({ path: 'lines', code: 'invalid', message })),
      code: 'validation_failed',
    });
  }
  const parsed = OrderingStatementInputSchema.safeParse({
    provider: text(form, 'provider') ?? '',
    reference: text(form, 'reference') ?? '',
    periodStart: text(form, 'periodStart') ?? '',
    periodEnd: text(form, 'periodEnd') ?? '',
    lines: lines.lines,
  });
  if (!parsed.success) return refused(parsed.error, 'That statement could not be recorded.');

  let recorded: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/ordering-statements',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const statement = OrderingStatementSchema.safeParse(answer);
    if (!statement.success) {
      revalidatePath(ORDERING_STATEMENTS_PATH);
      return failure(
        'The statement was recorded, but its answer could not be read. Open it from the list.',
      );
    }
    recorded = statement.data.id;
  } catch (error) {
    return apiFailure(error, 'That statement could not be recorded.');
  }
  revalidatePath(ORDERING_STATEMENTS_PATH);
  redirect(href(orderingStatementPath(recorded), 'recorded'));
}

/* ------------------------------------------------------------------ helpers */

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function href(path: string, outcome: PartnerOutcome): Route {
  return `${path}?done=${outcome}` as Route;
}

/** One sentence per box, so a form never shows zod's "Too small: expected string…" (P106g). */
const BOX_SENTENCES: Readonly<Record<string, string>> = {
  kind: 'Choose affiliate, brand or integration.',
  name: 'A name of 1 to 120 characters.',
  country: 'A two-letter country code, e.g. CA.',
  businessId: 'A business id (a uuid), or empty.',
  userId: 'An account id (a uuid), or empty.',
  website: 'An https:// address, or empty.',
  notes: 'At most 2 000 characters.',
  reason: 'At most 1 000 characters.',
  startsAt: 'A date and time in UTC.',
  endsAt: 'After the start, or empty for open-ended.',
  cookieWindowDays: 'A whole number of days from 1 to 90.',
  attributionModel: 'Last click is the only model.',
  terms: 'At most 4 000 characters.',
  targetKind: 'Choose a product or a listing.',
  targetId: 'The product’s or the listing’s id (a uuid).',
  label: 'At most 80 characters, or empty.',
  provider: 'The provider’s key, e.g. ubereats: lower-case letters, digits and _.',
  reference: 'The provider’s own statement reference, 1 to 100 characters.',
  periodStart: 'The first day the statement covers.',
  periodEnd: 'The last day the statement covers, on or after the first.',
  lines: 'An order appears on a statement once.',
};

function refused(error: z.ZodError, message: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => {
      const path = issue.path.join('.');
      return { path, code: issue.code, message: BOX_SENTENCES[path] ?? issue.message };
    }),
    code: 'validation_failed',
  });
}

/**
 * An API refusal. The affiliate routes put their `{ path, message }` list in
 * `details.fieldErrors`, Nest's pipe puts `{ field, … }` there — both are read
 * (the P101h rule).
 */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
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
