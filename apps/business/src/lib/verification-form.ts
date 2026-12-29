/**
 * The verification form's shape.
 *
 * `organizer` is deliberately absent from the kinds this form offers: it
 * verifies a *person* running groups (`VER-2`'s organizer half) and its subject
 * is a user rather than a business, so a listing's verification screen has
 * nothing to do with it.
 *
 * `expiresAt` arrives from a date input as `YYYY-MM-DD` and the API wants an
 * instant, so it is widened to the end of that day in UTC: a licence valid
 * *through* the 31st should not lapse at midnight on the 30th in somebody's
 * timezone.
 */

import { LicenceDetailsSchema, licenceFormProblems, type FieldError } from '@jeiger/contracts';
import { z } from 'zod';

export const VerificationFormSchema = z
  .object({
    kind: z.enum(['business', 'license']),
    documentMediaIds: z.array(z.uuid()).min(1, 'Attach at least one document.').max(10),
    reference: z.string().trim().min(1).max(120).nullable(),
    expiresAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/u, 'Expected a date.')
      .nullable()
      .transform((value) => (value === null ? null : `${value}T23:59:59.000Z`)),
    /** TASK-327 · what a licence is for. Sent only with a `license` request. */
    licence: LicenceDetailsSchema.nullish(),
  })
  .strict();
export type VerificationForm = z.infer<typeof VerificationFormSchema>;

/**
 * TASK-327 · `PAGE-2`. A verification form as the request the API takes.
 *
 * A licence states all five of its fields before anything is sent
 * (`licenceFormProblems`): a badge with no number or no expiry is one nobody
 * can check and that never lapses. A business registration sends no licence
 * fields at all, whatever was left typed in boxes the form had hidden.
 */
export function readVerificationForm(
  form: FormData,
  today: string,
):
  | { readonly ok: true; readonly input: Record<string, unknown> }
  | { readonly ok: false; readonly fieldErrors: FieldError[] } {
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const kind = text('kind');
  const base = {
    kind,
    documentMediaIds: form
      .getAll('documentMediaIds')
      .map((value) => String(value))
      .filter((value) => value.length > 0),
    reference: text('reference').length === 0 ? null : text('reference'),
    expiresAt: text('expiresAt').length === 0 ? null : text('expiresAt'),
  };
  if (kind !== 'license') return { ok: true, input: { ...base, licence: null } };

  const licence = {
    trade: text('trade'),
    issuingAuthority: text('issuingAuthority'),
    region: text('region'),
  };
  const problems = licenceFormProblems(
    { ...licence, reference: text('reference'), expiresOn: text('expiresAt') },
    today,
  );
  return problems.length > 0
    ? { ok: false, fieldErrors: problems }
    : { ok: true, input: { ...base, licence } };
}
