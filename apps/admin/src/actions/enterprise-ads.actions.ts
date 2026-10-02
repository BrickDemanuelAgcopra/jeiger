'use server';

/**
 * §40 Advertising ▸ Enterprise Ads and ▸ Audiences' writes (P101j · `ADS-3`;
 * ADR-143 §1, ADR-145 §3): offering an organization a contract, changing an
 * offer, ending a contract, and deciding a creative variant. Every one asks
 * `permission.ad.manage` and is audited by the API inside its own
 * transaction. A move the page no longer offers (somebody acted first) is
 * refused here before the API is asked, and success redirects to the page
 * that shows the result with a closed-list `?done=`.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AD_CONTRACT_STATUSES,
  AD_CREATIVE_VARIANT_STATUSES,
  AdContractEndSchema,
  AdContractSchema,
  AdContractWriteSchema,
  AdCreativeDecisionSchema,
  type FieldError,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  AD_MANAGE,
  AUDIENCES_PATH,
  ENTERPRISE_ADS_PATH,
  contractEditable,
  contractEndable,
  contractPath,
  creativeDecisionsFrom,
  creativePath,
  minorUnitsOf,
  monthEnd,
  monthStart,
  pricingMetered,
} from '@/lib/enterprise-ads-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid();

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The module's message, its field errors, and `parseOrRefuse`'s `details.issues`. */
function refused(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  const issues = error.envelope.details?.['issues'];
  const fromIssues: FieldError[] = Array.isArray(issues)
    ? issues.flatMap((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null) return [];
        const { path, message } = entry as Record<string, unknown>;
        return typeof path === 'string' && typeof message === 'string'
          ? [{ path, code: 'invalid', message }]
          : [];
      })
    : [];
  const reason = error.envelope.details?.['reason'];
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...fromIssues],
    code: typeof reason === 'string' ? reason : error.code,
  });
}

/* ------------------------------------------------------------ contracts */

/** One line as the editor posts it: the boxes as typed. */
const LineDraftSchema = z
  .object({
    product: z.string(),
    pricing: z.string(),
    price: z.string(),
    cap: z.string(),
    locationIds: z.array(z.string()).max(500),
  })
  .strict();
const LinesDraftSchema = z.array(LineDraftSchema).max(20);

export async function saveContractAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, AD_MANAGE);
  if (!guard.ok) return guard;

  const raw = text(form, 'contractId');
  const contractId = raw.length === 0 ? null : IdSchema.safeParse(raw);
  if (contractId !== null && !contractId.success) {
    return failure('That contract could not be identified.');
  }
  const from = AD_CONTRACT_STATUSES.find((status) => status === text(form, 'from'));
  if (contractId !== null && from !== undefined && !contractEditable(from)) {
    return failure('That contract has already been accepted or ended. Reload the page.');
  }

  let lines: z.infer<typeof LinesDraftSchema>;
  try {
    lines = LinesDraftSchema.parse(JSON.parse(text(form, 'lines')));
  } catch {
    return failure('Reload the page and try again.');
  }

  const currency = text(form, 'currency').toUpperCase();
  const problems: FieldError[] = [];
  const built = lines.map((line, index) => {
    const priceMinor = minorUnitsOf(line.price, currency);
    if (priceMinor === null) {
      problems.push({
        path: `lines.${String(index)}.priceMinor`,
        code: 'invalid',
        message: `Not an amount in ${currency || 'the currency'}.`,
      });
    }
    const metered = pricingMetered(line.pricing as Parameters<typeof pricingMetered>[0]);
    const capMinor = metered && line.cap.length > 0 ? minorUnitsOf(line.cap, currency) : null;
    if (metered && line.cap.length > 0 && capMinor === null) {
      problems.push({
        path: `lines.${String(index)}.dailyCapMinor`,
        code: 'invalid',
        message: `Not an amount in ${currency || 'the currency'}.`,
      });
    }
    return {
      product: line.product,
      pricing: line.pricing,
      priceMinor: priceMinor ?? 0,
      dailyCapMinor: metered ? capMinor : null,
      locationIds: line.locationIds,
    };
  });
  if (problems.length > 0) {
    return failure('Check the highlighted lines.', {
      fieldErrors: problems,
      code: 'validation_failed',
    });
  }

  const note = text(form, 'note');
  const endsMonth = text(form, 'endsOn');
  const parsed = AdContractWriteSchema.safeParse({
    organizationId: text(form, 'organizationId'),
    currency,
    timezone: text(form, 'timezone'),
    invoicePeriod: text(form, 'invoicePeriod'),
    netDays: Number(text(form, 'netDays')),
    startsOn: monthStart(text(form, 'startsOn')) ?? text(form, 'startsOn'),
    endsOn: endsMonth.length === 0 ? null : (monthEnd(endsMonth) ?? endsMonth),
    note: note.length === 0 ? null : note,
    lines: built,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  let savedId: string;
  try {
    const saved = AdContractSchema.parse(
      await apiFetch<unknown>({
        method: contractId === null ? 'POST' : 'PUT',
        path:
          contractId === null
            ? '/admin/ads/contracts'
            : `/admin/ads/contracts/${encodeURIComponent(contractId.data)}`,
        body: parsed.data,
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    savedId = saved.id;
  } catch (error) {
    return refused(error, 'That contract could not be saved.');
  }

  revalidatePath(ENTERPRISE_ADS_PATH);
  revalidatePath(contractPath(savedId));
  // `redirect` throws, so it stays outside the `try`.
  redirect(`${contractPath(savedId)}?done=${contractId === null ? 'offered' : 'saved'}`);
}

/** Withdraw an offer or end an active contract, with a note for the organization. */
export async function endContractAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, AD_MANAGE);
  if (!guard.ok) return guard;

  const contractId = IdSchema.safeParse(text(form, 'contractId'));
  if (!contractId.success) return failure('That contract could not be identified.');
  const from = AD_CONTRACT_STATUSES.find((status) => status === text(form, 'from'));
  if (from !== undefined && !contractEndable(from)) {
    return failure('That contract has already ended. Reload the page.');
  }
  const parsed = AdContractEndSchema.safeParse({ note: text(form, 'note') });
  if (!parsed.success) return fromZod(parsed.error, 'Say why, for the organization.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/ads/contracts/${encodeURIComponent(contractId.data)}/end`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error, 'That contract could not be ended.');
  }

  revalidatePath(ENTERPRISE_ADS_PATH);
  revalidatePath(contractPath(contractId.data));
  redirect(`${contractPath(contractId.data)}?done=ended`);
}

/* ------------------------------------------------------------ creatives */

/** Approve, reject or retire a variant; a note is required for the last two. */
export async function decideCreativeAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, AD_MANAGE);
  if (!guard.ok) return guard;

  const variantId = IdSchema.safeParse(text(form, 'variantId'));
  if (!variantId.success) return failure('That variant could not be identified.');

  const note = text(form, 'note');
  const parsed = AdCreativeDecisionSchema.safeParse({
    decision: text(form, 'decision'),
    note: note.length === 0 ? null : note,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  const from = AD_CREATIVE_VARIANT_STATUSES.find((status) => status === text(form, 'from'));
  if (from !== undefined && !creativeDecisionsFrom(from).includes(parsed.data.decision)) {
    return failure('That variant has already moved on. Reload the page and look again.');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/ads/creatives/${encodeURIComponent(variantId.data)}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error, 'That decision could not be recorded.');
  }

  revalidatePath(AUDIENCES_PATH);
  revalidatePath(creativePath(variantId.data));
  redirect(`${creativePath(variantId.data)}?done=decided`);
}
