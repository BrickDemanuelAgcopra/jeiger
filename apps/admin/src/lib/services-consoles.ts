/**
 * Services Marketplace — the rows each screen edits and the pure vocabulary its
 * pages share (`SVC-1`; feature map §21, §40 Services Marketplace; P95 ·
 * TASK-095).
 *
 * ## Six screens over one module, and one of them has no route of its own
 *
 * P80's `/admin/services/*` answers projects, leads (each carrying its quote),
 * appointments, the rules view and one business's metrics. **Quotes have no
 * route**: a quote lives on its lead, so Services ▸ Quotes is the leads list
 * narrowed to the statuses a quote is given in ({@link QUOTE_LEAD_STATUSES}) and
 * drawn by its quote — one route, one preset table, the P55 rule for screens
 * that differ only by a filter.
 *
 * ## Read-only, except the one thing §21 gives the Super Admin to build
 *
 * A project, a lead, a quote and an appointment each belong to a consumer or a
 * business and move under their owner's lock; no document names an operator
 * decision over any of them, so none is drawn. The **questionnaire** — §21's
 * "dynamic form builder" — is the Super Admin's, and is the one write.
 *
 * Pure: no `server-only`, so the test imports it directly.
 */

import {
  fieldErrorsFromZod,
  ServiceQuestionnaireWriteSchema,
  type ConfigKey,
  type FieldError,
  type LeadCreditReason,
  type LeadCreditStatus,
  type ServiceGuaranteeStatus,
  type ServiceGuaranteeUnmet,
  type ServiceLeadStatus,
  type ServiceQuestionnaireWrite,
  type ServiceQuote,
} from '@jeiger/contracts';

import type { FormRead } from '@/lib/monetization-consoles';

export const SERVICES_CONSOLES = {
  projects: { keys: ['services.suggest_prompt_key', 'services.suggest_timeout_ms'] },
  matching: {
    // TASK-323 · the window a sponsored lead's credit may be asked in; unset, nobody can ask.
    keys: ['services.lead_rules', 'services.lead_credit_rules', 'quote.expiry_days'],
  },
  appointments: { keys: ['services.appointment_rules'] },
  guarantees: { keys: ['services.metrics_rules', 'services.guarantee_rules'] },
} as const satisfies Record<string, { readonly keys: readonly ConfigKey[] }>;

/**
 * The lead statuses a quote is given in: `quoted` while it waits, then `won`
 * or `lost` once the consumer chose. A `lost` lead may carry no quote (it lost
 * without quoting), which the table shows as a dash rather than hiding the row
 * — hiding rows from a page breaks its total.
 */
export const QUOTE_LEAD_STATUSES = [
  'quoted',
  'won',
  'lost',
] as const satisfies readonly ServiceLeadStatus[];

/** A quote's price in words, by its type. `formatMoney` is the caller's. */
export function quotePriceText(
  quote: Pick<ServiceQuote, 'priceType' | 'amountMinor' | 'maxAmountMinor' | 'currency'>,
  formatMoney: (minor: number, currency: string) => string,
): string {
  // A quote priced on site carries no currency; any other amount is money in it.
  const money = (minor: number | null): string | null =>
    minor === null
      ? null
      : quote.currency === null
        ? String(minor)
        : formatMoney(minor, quote.currency);
  const low = money(quote.amountMinor);
  const high = money(quote.maxAmountMinor);
  switch (quote.priceType) {
    case 'fixed':
      return low ?? '—';
    case 'range':
      return `${low ?? '…'} – ${high ?? '…'}`;
    case 'hourly':
      return low === null ? 'hourly' : `${low} an hour`;
    case 'on_site':
      return 'priced on site';
  }
}

export const GUARANTEE_STATUS_TEXT: Readonly<Record<ServiceGuaranteeStatus, string>> = {
  unconfigured: 'No guarantee rules are set, so nobody is Guaranteed.',
  qualified: 'Meets every guarantee rule.',
  not_qualified: 'Misses at least one guarantee rule.',
};

export const GUARANTEE_UNMET_TEXT: Readonly<Record<ServiceGuaranteeUnmet, string>> = {
  too_few_leads: 'too few counted leads',
  response_rate: 'response rate below the minimum',
  response_time: 'median response slower than the maximum',
};

/** A rate in 0..1 as a percentage, or a dash — an unmeasured rate is never zero. */
export function rateText(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 1000) / 10}%`;
}

/**
 * The questionnaire editor's form: `questions` as JSON and `active`.
 *
 * JSON rather than a widget per question type, for the config editor's reason:
 * the question schema is a union of seven types with per-type fields, and one
 * textarea validated by the **API's own schema** refuses exactly what the API
 * would, with the path (`questions.2.options`) intact.
 */
export function questionnaireInputOf(form: FormData): FormRead<ServiceQuestionnaireWrite> {
  const raw = form.get('questions');
  let questions: unknown;
  try {
    questions = JSON.parse(typeof raw === 'string' && raw.trim().length > 0 ? raw : '[]');
  } catch {
    const error: FieldError = {
      path: 'questions',
      code: 'invalid_json',
      message: 'That is not valid JSON.',
    };
    return { ok: false, fieldErrors: [error] };
  }
  const parsed = ServiceQuestionnaireWriteSchema.safeParse({
    questions,
    active: form.get('active') === 'on',
  });
  return parsed.success
    ? { ok: true, input: parsed.data }
    : { ok: false, fieldErrors: fieldErrorsFromZod(parsed.error) };
}

/*
 * ---------------------------------------------------------------------------
 * Credits asked for invalid sponsored leads (TASK-323 · `SVC-2`) — a page
 * under Leads, which §40 gives no node of its own.
 * ---------------------------------------------------------------------------
 */

export const LEAD_CREDITS_PATH = '/services-marketplace/leads/credit-requests';

/** What a business may say was wrong with a lead, in words. */
export const LEAD_CREDIT_REASON_LABELS: Readonly<Record<LeadCreditReason, string>> = {
  invalid_contact: 'The contact details do not work',
  duplicate: 'The same customer already sent this request',
  outside_service_area: 'The work is outside the area the business serves',
  wrong_service: 'A service the business does not offer',
};

export const LEAD_CREDIT_STATUS_LABELS: Readonly<Record<LeadCreditStatus, string>> = {
  pending: 'Waiting for review',
  approved: 'Approved — credit granted',
  rejected: 'Rejected',
};

/** The landing sentence after a decision, read back through a closed list. */
export const LEAD_CREDIT_DECIDED = {
  approved: 'Approved. The amount was granted to the business as ad credit.',
  rejected: 'Rejected. Nothing was granted, and the business can read the note.',
} as const;

export function leadCreditDecidedOf(raw: string | undefined): string | undefined {
  return raw !== undefined && Object.hasOwn(LEAD_CREDIT_DECIDED, raw)
    ? LEAD_CREDIT_DECIDED[raw as keyof typeof LEAD_CREDIT_DECIDED]
    : undefined;
}
