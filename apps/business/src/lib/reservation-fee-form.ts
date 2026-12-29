/**
 * The fee decision form as the request the API takes (TASK-330 · `RST-8`).
 *
 * Pure, so the unit test reads it directly. The amount box is in the fee's own
 * currency and is read with its decimals; an empty box is "the whole fee".
 */

import {
  RESERVATION_FEE_REASON_MAX,
  RESERVATION_FEE_REASON_MIN,
  type FieldError,
  type ReservationFeeDecisionWrite,
  type ReservationFeeRefundWrite,
} from '@jeiger/contracts';

/** How many decimals a currency writes. Unknown codes are read as two. */
export function currencyDecimals(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** A typed amount as minor units, or `null` when it is not a plain positive amount. */
export function minorFromBox(text: string, currency: string): number | null {
  const decimals = currencyDecimals(currency);
  const match = /^(\d{1,9})(?:[.,](\d+))?$/u.exec(text.trim());
  if (match === null) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) return null;
  const minor = Number(match[1]) * 10 ** decimals + Number(fraction.padEnd(decimals, '0') || '0');
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

/**
 * `decision` is the **action's**, never a field: each answer is its own Server
 * Action (the section's rule), so a Charge button cannot be re-pointed at a
 * waiver, or the reverse, by editing the page.
 */
export function readFeeDecisionForm(
  form: FormData,
  decision: 'charge' | 'waive',
  fee: { readonly dueMinor: number; readonly currency: string },
):
  | { readonly ok: true; readonly input: ReservationFeeDecisionWrite }
  | { readonly ok: false; readonly fieldErrors: FieldError[] } {
  const reason = String(form.get('reason') ?? '').trim();
  const amountText = String(form.get('amount') ?? '').trim();
  const fieldErrors: FieldError[] = [];

  if (reason.length < RESERVATION_FEE_REASON_MIN) {
    fieldErrors.push({ path: 'reason', code: 'required', message: 'Say why, in a few words.' });
  } else if (reason.length > RESERVATION_FEE_REASON_MAX) {
    fieldErrors.push({
      path: 'reason',
      code: 'too_long',
      message: `Keep it to ${String(RESERVATION_FEE_REASON_MAX)} characters.`,
    });
  }

  let amountMinor: number | undefined;
  if (decision === 'charge' && amountText.length > 0) {
    const minor = minorFromBox(amountText, fee.currency);
    if (minor === null) {
      fieldErrors.push({
        path: 'amount',
        code: 'invalid',
        message: 'Enter an amount, like 12.50.',
      });
    } else if (minor > fee.dueMinor) {
      fieldErrors.push({
        path: 'amount',
        code: 'too_much',
        message: 'That is more than the policy allows.',
      });
    } else {
      amountMinor = minor;
    }
  }

  if (fieldErrors.length > 0) return { ok: false, fieldErrors };
  return {
    ok: true,
    input: {
      decision,
      reason,
      ...(decision === 'charge' && amountMinor !== undefined ? { amountMinor } : {}),
    },
  };
}

/**
 * The refund form as the request the API takes: a reason and nothing else. A
 * refund is always the whole charge, so no amount is read — whatever a
 * hand-edited form sends.
 */
export function readFeeRefundForm(
  form: FormData,
):
  | { readonly ok: true; readonly input: ReservationFeeRefundWrite }
  | { readonly ok: false; readonly fieldErrors: FieldError[] } {
  const reason = String(form.get('reason') ?? '').trim();
  if (reason.length < RESERVATION_FEE_REASON_MIN) {
    return {
      ok: false,
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Say why, in a few words.' }],
    };
  }
  if (reason.length > RESERVATION_FEE_REASON_MAX) {
    return {
      ok: false,
      fieldErrors: [
        {
          path: 'reason',
          code: 'too_long',
          message: `Keep it to ${String(RESERVATION_FEE_REASON_MAX)} characters.`,
        },
      ],
    };
  }
  return { ok: true, input: { reason } };
}

/** The query parameters the book reads a fee from: which booking, and what a decision landed on. */
export const FEE_PARAM = 'fee';
export const FEE_DONE_PARAM = 'feeDone';

/**
 * One reservation's fee, as a state of the Reservations book. Not a route of
 * its own: the section's tabs are a catalogue its routes are held to.
 */
export function reservationFeePath(
  businessId: string,
  reservationId: string,
  done?: FeeOutcome,
): string {
  const query = new URLSearchParams({ [FEE_PARAM]: reservationId });
  if (done !== undefined) query.set(FEE_DONE_PARAM, done);
  return `/b/${encodeURIComponent(businessId)}/reservations?${query.toString()}`;
}

/** What a decision's landing may say; anything else in the address says nothing. */
export const FEE_OUTCOMES = [
  'charged',
  'declined',
  'pending',
  'waived',
  'refunded',
  'refund_failed',
  'refund_pending',
] as const;
export type FeeOutcome = (typeof FEE_OUTCOMES)[number];

export function feeOutcomeOf(raw: unknown): FeeOutcome | undefined {
  return FEE_OUTCOMES.find((value) => value === raw);
}
