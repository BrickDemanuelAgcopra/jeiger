'use server';

/**
 * Monetization ▸ Data Licensing's writes (TASK-106m · `MON-3`; ADR-165). The
 * API audits each in the transaction that makes it.
 *
 * Every write commits JEIGER to delivering data about people on terms
 * somebody pays for, so every one asks `permission.finance.manage` (PRD §12
 * q1121). The anonymisation and consent rules are `config` rows, edited
 * through the config editor on the same page (`permission.config.edit`).
 *
 * The boxes are parsed with the **contracts' own write schemas** before a
 * request is made, so most refusals land on their box, worded per box; the
 * API still judges the state under its row lock (`not_published`,
 * `invalid_transition`, `duplicate_key`, a column its source lacks), and its
 * refusal is shown as it words it — a reasonless 503 is worded by status.
 *
 * A create, a transition and a licence decision each change which controls
 * the page should draw, so they `redirect()` with a closed-list outcome
 * (`?done=`); a draft's edit stays on the page (`revalidatePath` +
 * `refresh()`, the P85e rule) and keeps its boxes (P88e).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  AdminDataLicenceSchema,
  AdminDatasetSchema,
  DataLicenceDecisionSchema,
  DataLicenceOfferSchema,
  DatasetTransitionSchema,
  DatasetWriteSchema,
  IdSchema,
  type FieldError,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { utcInputToIso } from '@/lib/cms-editing';
import {
  DATA_LICENSING_PATH,
  LICENCES_PATH,
  OUTCOME_OF_DATASET_ACTION,
  OUTCOME_OF_LICENCE_MOVE,
  datasetPath,
  licencePath,
  type DataLicensingOutcome,
} from '@/lib/data-licensing-consoles';
import { minorUnitsOf } from '@/lib/enterprise-ads-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const FINANCE = 'permission.finance.manage';

export interface DataLicensingSaved {
  readonly id: string;
}

type Previous = ActionResult<DataLicensingSaved> | undefined;
type Result = Promise<ActionResult<DataLicensingSaved>>;

/** Define a dataset over a registered source (`draft`), then open it. */
export async function createDatasetAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const parsed = DatasetWriteSchema.safeParse(datasetBoxes(form));
  if (!parsed.success) return refused(parsed.error, 'That dataset could not be created.');

  let created: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/datasets',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const dataset = AdminDatasetSchema.safeParse(answer);
    if (!dataset.success) {
      revalidatePath(DATA_LICENSING_PATH);
      return failure('The dataset was created, but its answer could not be read. Reload the list.');
    }
    created = dataset.data.id;
  } catch (error) {
    return apiFailure(error, 'That dataset could not be created.');
  }
  revalidatePath(DATA_LICENSING_PATH);
  redirect(href(datasetPath(created), 'created'));
}

/** Rewrite a draft (a full replace); the page stays where it is. */
export async function updateDatasetAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('datasetId'));
  if (!id.success) return failure('That dataset could not be identified.');
  const parsed = DatasetWriteSchema.safeParse(datasetBoxes(form));
  if (!parsed.success) return refused(parsed.error, 'Those changes could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/datasets/${encodeURIComponent(id.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those changes could not be saved.');
  }
  revalidatePath(datasetPath(id.data));
  revalidatePath(DATA_LICENSING_PATH);
  refresh();
  return success({ id: id.data });
}

/** Publish or retire — the pressed button is the action. */
export async function transitionDatasetAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('datasetId'));
  if (!id.success) return failure('That dataset could not be identified.');
  const parsed = DatasetTransitionSchema.safeParse({ action: form.get('action') });
  if (!parsed.success) return failure('That is not a change this page can make.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/datasets/${encodeURIComponent(id.data)}/transition`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The dataset could not be changed.');
  }
  revalidatePath(DATA_LICENSING_PATH);
  redirect(href(datasetPath(id.data), OUTCOME_OF_DATASET_ACTION[parsed.data.action]));
}

/**
 * Offer terms on a request, or replace an offer not yet accepted. The price
 * is typed in the offer's own currency (`minorUnitsOf`), the dates in UTC.
 */
export async function offerLicenceAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('licenceId'));
  if (!id.success) return failure('That licence could not be identified.');

  const currency = (text(form, 'currency') ?? '').toUpperCase();
  const startsText = text(form, 'startsAt') ?? '';
  const endsText = text(form, 'endsAt') ?? '';
  const startsAt = utcInputToIso(startsText);
  const endsAt = utcInputToIso(endsText);
  const priceMinor = /^[A-Z]{3}$/u.test(currency)
    ? minorUnitsOf(text(form, 'price') ?? '', currency)
    : null;
  const boxErrors: FieldError[] = [
    ...(startsAt === null
      ? [{ path: 'startsAt', code: 'invalid', message: 'A date and time in UTC.' }]
      : []),
    ...(endsAt === null
      ? [{ path: 'endsAt', code: 'invalid', message: 'A date and time in UTC.' }]
      : []),
    ...(/^[A-Z]{3}$/u.test(currency)
      ? []
      : [
          { path: 'currency', code: 'invalid', message: 'A three-letter currency code, e.g. CAD.' },
        ]),
    ...(/^[A-Z]{3}$/u.test(currency) && priceMinor === null
      ? [
          {
            path: 'priceMinor',
            code: 'invalid',
            message: `A plain amount in ${currency}, e.g. 1200.00 — 0 licenses it free.`,
          },
        ]
      : []),
  ];
  if (boxErrors.length > 0) {
    return failure('Those terms could not be offered.', {
      fieldErrors: boxErrors,
      code: 'validation_failed',
    });
  }

  const delivery = form.get('delivery');
  const parsed = DataLicenceOfferSchema.safeParse({
    delivery,
    cadence: delivery === 'feed' ? (text(form, 'cadence') ?? null) : null,
    startsAt,
    endsAt,
    priceMinor,
    currency,
    terms: text(form, 'terms') ?? '',
  });
  if (!parsed.success) return refused(parsed.error, 'Those terms could not be offered.');

  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/data-licences/${encodeURIComponent(id.data)}/offer`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    if (!AdminDataLicenceSchema.safeParse(answer).success) {
      return failure('The offer was made, but its answer could not be read. Reload the page.');
    }
  } catch (error) {
    return apiFailure(error, 'Those terms could not be offered.');
  }
  revalidatePath(LICENCES_PATH);
  redirect(href(licencePath(id.data), OUTCOME_OF_LICENCE_MOVE.offer));
}

/** Decline a request or withdraw an offer, or terminate an active licence — with a note. */
export async function endLicenceAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('licenceId'));
  if (!id.success) return failure('That licence could not be identified.');
  const move = form.get('move');
  if (move !== 'decline' && move !== 'terminate') {
    return failure('That is not a change this page can make.');
  }
  const parsed = DataLicenceDecisionSchema.safeParse({ note: text(form, 'note') ?? '' });
  if (!parsed.success) {
    return failure(`To ${move} a licence, write the note the business reads.`, {
      fieldErrors: [
        { path: 'note', code: 'required', message: 'Required: 1 to 2 000 characters.' },
      ],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/data-licences/${encodeURIComponent(id.data)}/${move}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The licence could not be changed.');
  }
  revalidatePath(LICENCES_PATH);
  redirect(href(licencePath(id.data), OUTCOME_OF_LICENCE_MOVE[move]));
}

/* ------------------------------------------------------------------ helpers */

/** The dataset form's boxes: the columns are ticked boxes named after their role. */
function datasetBoxes(form: FormData): Record<string, unknown> {
  const kText = text(form, 'k') ?? '';
  return {
    key: text(form, 'key') ?? '',
    title: text(form, 'title') ?? '',
    description: text(form, 'description') ?? '',
    source: text(form, 'source') ?? '',
    dimensions: form.getAll('dimensions').filter((v): v is string => typeof v === 'string'),
    measures: form.getAll('measures').filter((v): v is string => typeof v === 'string'),
    k: /^\d{1,4}$/u.test(kText) ? Number(kText) : Number.NaN,
  };
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function href(path: string, outcome: DataLicensingOutcome): Route {
  return `${path}?done=${outcome}` as Route;
}

/** One sentence per box, so a form never shows zod's own words (P106g). */
const BOX_SENTENCES: Readonly<Record<string, string>> = {
  key: 'Lower-case letters, digits and dashes, 3 to 64, a letter first — e.g. review-ratings.',
  title: 'A title of 1 to 120 characters.',
  description: 'A description of 1 to 2 000 characters.',
  source: 'Choose a registered source.',
  dimensions: 'Tick at least one dimension of the source.',
  measures: 'Tick only the source’s measures.',
  k: 'A whole number from 2 to 1 000.',
  delivery: 'Choose an export or a feed.',
  cadence: 'A feed is weekly or monthly; an export has no cadence.',
  endsAt: 'After the start, and at most three years after it.',
  terms: 'The permitted use, 10 to 10 000 characters.',
  priceMinor: 'A price of 0 or more.',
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
 * An API refusal. A 5xx reaches this console with its message and reason
 * stripped (q680), so it is worded by its status: nothing was stored.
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
