import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DecisionSchema } from '../src/entitlement.js';
import { StandardSchemaError, assertStandard, parseStandard } from '../src/standard-schema.js';

const ProposalSchema = z
  .object({
    eventId: z.uuid(),
    participants: z.array(z.object({ share_pct: z.int().min(0).max(100) })),
  })
  .strict();

const valid = {
  eventId: 'a1a1a1a1-1111-4111-8111-111111111111',
  participants: [{ share_pct: 50 }, { share_pct: 50 }],
};

describe('Standard Schema interop', () => {
  it('exposes zod schemas through the ~standard property', () => {
    // The whole point: a Nest pipe or a Server Action can accept any Standard
    // Schema and never import zod.
    expect(ProposalSchema['~standard'].version).toBe(1);
    expect(ProposalSchema['~standard'].vendor).toBe('zod');
    expect(DecisionSchema['~standard'].version).toBe(1);
  });

  it('parses a valid value', async () => {
    const result = await parseStandard(ProposalSchema, valid);
    if (result.issues !== undefined) throw new Error('expected the value to validate');
    expect(result.value).toEqual(valid);
  });

  it('reports issues instead of throwing', async () => {
    const result = await parseStandard(ProposalSchema, {
      ...valid,
      participants: [{ share_pct: 150 }],
    });
    expect(result.issues).toBeDefined();
  });
});

describe('assertStandard', () => {
  it('returns the validated output', async () => {
    await expect(assertStandard(ProposalSchema, valid)).resolves.toEqual(valid);
  });

  it('throws structured field errors, not a bare message', async () => {
    await expect(
      assertStandard(ProposalSchema, { ...valid, participants: [{ share_pct: 150 }] }),
    ).rejects.toBeInstanceOf(StandardSchemaError);

    try {
      await assertStandard(ProposalSchema, { ...valid, participants: [{ share_pct: 150 }] });
      throw new Error('expected assertStandard to reject');
    } catch (error) {
      expect(error).toBeInstanceOf(StandardSchemaError);
      const { fieldErrors } = error as StandardSchemaError;
      expect(fieldErrors[0]?.path).toBe('participants[0].share_pct');
      expect(fieldErrors[0]?.message).toBeTruthy();
    }
  });
});
