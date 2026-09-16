/**
 * Approving and rejecting an invitation, from the object a controller is
 * actually handed (`CS-5`; P57).
 *
 * This is a regression test for a defect that lived from P46 to P57 and made
 * **two of `CS-5`'s three answers return 400 on both surfaces**: every
 * `approve` and every `reject`, by link and in-app. It was invisible because
 * every test that answers an invitation counter-proposes, and the `counter`
 * branch of the union is the one that tolerates the manufactured keys.
 *
 * So the test asserts the **mechanism** rather than the symptom: that a
 * `plainToInstance` DTO really does carry the extra keys (if that ever stops
 * being true, the fix is unnecessary and somebody should know), and that the
 * schema really does refuse them — and then that the two together now parse.
 * Asserting only the last of those would pass against a `.passthrough()` that
 * gave up the property the strictness exists for.
 */

import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';
import { InvitationAnswerSchema, InvitationLinkAnswerSchema } from '@jeiger/contracts';

import { asSubmitted } from '../../src/common/dto/as-submitted.js';
import {
  InvitationAnswerDto,
  InvitationLinkAnswerDto,
} from '../../src/modules/costshare/dto/invitation.dto.js';

const PARTICIPANT = '11111111-0000-4000-8000-000000000001';
const TOKEN = 'A'.repeat(43);

describe('asSubmitted', () => {
  it('drops keys whose value is undefined and keeps everything else', () => {
    expect(asSubmitted({ a: 1, b: undefined, c: null, d: '', e: 0, f: false })).toEqual({
      a: 1,
      c: null,
      d: '',
      e: 0,
      f: false,
    });
  });

  it('keeps `null`, because null is a value the schema should have an opinion about', () => {
    expect(Object.keys(asSubmitted({ venueId: null }))).toEqual(['venueId']);
  });

  it('is shallow — a nested undefined is the caller’s data, not an artefact', () => {
    const nested = { outer: { inner: undefined } };
    expect(asSubmitted(nested).outer).toBe(nested.outer);
  });
});

describe('the defect it exists for', () => {
  /*
   * `target: ES2023` turns on `useDefineForClassFields`, so a declared field
   * with no definite-assignment assertion — `pct?: number` — is emitted as a
   * real field and is an own property of every instance.
   */
  it('a DTO instance carries every declared optional field as an own undefined key', () => {
    const instance = plainToInstance(InvitationLinkAnswerDto, {
      action: 'approve',
      participantId: PARTICIPANT,
      token: TOKEN,
    });

    expect(Object.keys(instance)).toEqual(expect.arrayContaining(['pct', 'startsAt', 'venueId']));
    expect(instance.pct).toBeUndefined();
  });

  it('and the approve branch is strict, so the instance itself does not parse', () => {
    const instance = plainToInstance(InvitationLinkAnswerDto, {
      action: 'approve',
      participantId: PARTICIPANT,
      token: TOKEN,
    });

    const refused = InvitationLinkAnswerSchema.safeParse(instance);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.code).toBe('unrecognized_keys');
  });
});

describe('answering by link', () => {
  it.each(['approve', 'reject'] as const)(
    '%s parses from the DTO the controller is handed',
    (action) => {
      const instance = plainToInstance(InvitationLinkAnswerDto, {
        action,
        participantId: PARTICIPANT,
        token: TOKEN,
      });

      const parsed = InvitationLinkAnswerSchema.safeParse(asSubmitted(instance));
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual({ action, participantId: PARTICIPANT, token: TOKEN });
    },
  );

  it('counter still carries its fields through', () => {
    const instance = plainToInstance(InvitationLinkAnswerDto, {
      action: 'counter',
      pct: 20,
      participantId: PARTICIPANT,
      token: TOKEN,
    });

    const parsed = InvitationLinkAnswerSchema.safeParse(asSubmitted(instance));
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ action: 'counter', pct: 20 });
  });

  /*
   * The property the strictness is there for, and the reason this was not fixed
   * by loosening the schema: an answer that says `approve` *and* carries a
   * percentage is a client disagreeing with the server about what it is doing,
   * and it is still refused.
   */
  it('still refuses an approve that carries a counter-proposal’s fields', () => {
    const instance = plainToInstance(InvitationLinkAnswerDto, {
      action: 'approve',
      pct: 20,
      participantId: PARTICIPANT,
      token: TOKEN,
    });

    expect(InvitationLinkAnswerSchema.safeParse(asSubmitted(instance)).success).toBe(false);
  });
});

describe('answering in-app', () => {
  it.each(['approve', 'reject'] as const)(
    '%s parses from the DTO the controller is handed',
    (action) => {
      const instance = plainToInstance(InvitationAnswerDto, { action });

      const parsed = InvitationAnswerSchema.safeParse(asSubmitted(instance));
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual({ action });
    },
  );
});
