import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ErrorEnvelopeSchema, fieldErrorsFromZod, validationError } from '../src/errors.js';

describe('ErrorEnvelopeSchema', () => {
  it('defaults fieldErrors to an empty array for non-field failures', () => {
    const envelope = ErrorEnvelopeSchema.parse({ code: 'not_found', message: 'No such event' });
    expect(envelope.fieldErrors).toEqual([]);
  });

  it('is strict — an extra field is rejected rather than leaked through', () => {
    const parsed = ErrorEnvelopeSchema.safeParse({
      code: 'internal_error',
      message: 'boom',
      stack: 'Error: boom\n    at handler (/srv/api/dist/main.js:1:1)',
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects an error code outside the catalogue', () => {
    expect(ErrorEnvelopeSchema.safeParse({ code: 'teapot', message: 'no' }).success).toBe(false);
  });
});

describe('fieldErrorsFromZod', () => {
  // PDD §8.3: apportionment failures must identify the participant row so the
  // invitation form can highlight it.
  const apportionment = z.object({
    participants: z.array(z.object({ share_pct: z.int().min(0).max(100) })),
  });

  it('flattens nested paths into the dotted form a form library expects', () => {
    const parsed = apportionment.safeParse({
      participants: [{ share_pct: 50 }, { share_pct: 150 }],
    });
    if (parsed.success) throw new Error('expected the schema to reject 150%');

    const fieldErrors = fieldErrorsFromZod(parsed.error);
    expect(fieldErrors).toHaveLength(1);
    // Dotted throughout, indices included, so a zod rejection and a
    // class-validator rejection name the same control the same way.
    expect(fieldErrors[0]?.path).toBe('participants.1.share_pct');
    expect(fieldErrors[0]?.code).toBe('too_big');
  });

  it('produces an envelope that validates against the envelope schema', () => {
    const parsed = apportionment.safeParse({ participants: [{ share_pct: -1 }] });
    if (parsed.success) throw new Error('expected the schema to reject -1%');

    const envelope = validationError(parsed.error);
    expect(envelope.code).toBe('validation_failed');
    expect(ErrorEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });
});
