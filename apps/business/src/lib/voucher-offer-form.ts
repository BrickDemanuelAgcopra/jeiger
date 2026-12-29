/**
 * Reading the voucher offer form (TASK-338 · `PAY-4`).
 *
 * Money is typed in the currency's own units and sent in minor units; the end
 * of a deal's promotional value is typed as a date and means the end of that
 * day in UTC. A gift certificate has one price and no end date, so its
 * "worth" and "ends" boxes are not read at all. Pure, so it is tested without
 * a browser; the API judges the terms against the platform's limits.
 */

import {
  VOUCHER_KINDS,
  VoucherOfferWriteSchema,
  type FieldError,
  type VoucherKind,
  type VoucherOfferStatus,
  type VoucherOfferWrite,
} from '@jeiger/contracts';

import { minorFromBox } from '@/lib/reservation-fee-form';

export type VoucherOfferForm =
  | { readonly ok: true; readonly offer: VoucherOfferWrite }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const problem = (path: string, message: string): FieldError => ({ path, code: 'invalid', message });

export function readVoucherOfferForm(form: FormData): VoucherOfferForm {
  const fieldErrors: FieldError[] = [];
  const kindText = text(form, 'kind');
  const kind = (VOUCHER_KINDS as readonly string[]).includes(kindText)
    ? (kindText as VoucherKind)
    : null;
  if (kind === null) fieldErrors.push(problem('kind', 'Choose a deal or a gift certificate.'));

  const currency = text(form, 'currency').toUpperCase();
  const paidMinor = minorFromBox(text(form, 'paid'), currency);
  if (paidMinor === null) fieldErrors.push(problem('paidMinor', 'Enter what the buyer pays.'));

  let faceMinor = paidMinor;
  let promoEndsAt: string | null = null;
  if (kind === 'deal') {
    faceMinor = minorFromBox(text(form, 'face'), currency);
    if (faceMinor === null)
      fieldErrors.push(problem('faceMinor', 'Enter what the voucher is worth.'));
    const ends = text(form, 'promoEnds');
    if (/^\d{4}-\d{2}-\d{2}$/u.test(ends) && !Number.isNaN(Date.parse(`${ends}T23:59:59.000Z`))) {
      promoEndsAt = `${ends}T23:59:59.000Z`;
    } else {
      fieldErrors.push(problem('promoEndsAt', 'Choose the day the promotional value ends.'));
    }
  }

  const capText = text(form, 'quantityCap');
  let quantityCap: number | null = null;
  if (capText.length > 0) {
    if (/^\d{1,7}$/u.test(capText) && Number(capText) >= 1) quantityCap = Number(capText);
    else fieldErrors.push(problem('quantityCap', 'Enter a whole number, or leave it empty.'));
  }
  if (fieldErrors.length > 0 || kind === null || paidMinor === null || faceMinor === null) {
    return { ok: false, fieldErrors };
  }

  const parsed = VoucherOfferWriteSchema.safeParse({
    kind,
    title: text(form, 'title'),
    finePrint: text(form, 'finePrint'),
    paidMinor,
    faceMinor,
    currency,
    promoEndsAt,
    quantityCap,
  });
  return parsed.success
    ? { ok: true, offer: parsed.data }
    : {
        ok: false,
        fieldErrors: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message,
        })),
      };
}

/** The moves a merchant may make from each status, in the order the buttons are drawn. */
export const VOUCHER_OFFER_MOVES: Readonly<
  Record<VoucherOfferStatus, readonly ('submit' | 'withdraw' | 'pause' | 'resume' | 'end')[]>
> = {
  draft: ['submit', 'end'],
  in_review: ['withdraw'],
  approved: ['pause', 'end'],
  rejected: ['withdraw', 'end'],
  paused: ['resume', 'end'],
  ended: [],
};

/** The status each move asks the API for. */
export const VOUCHER_OFFER_MOVE_TARGET = {
  submit: 'in_review',
  withdraw: 'draft',
  pause: 'paused',
  resume: 'approved',
  end: 'ended',
} as const satisfies Record<string, VoucherOfferStatus>;
