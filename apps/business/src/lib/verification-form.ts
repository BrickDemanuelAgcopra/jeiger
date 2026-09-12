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
  })
  .strict();
export type VerificationForm = z.infer<typeof VerificationFormSchema>;
