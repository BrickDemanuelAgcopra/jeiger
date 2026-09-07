/**
 * The `/admin/flags` and `/flags/evaluate` boundary validators.
 *
 * Unit-tested rather than driven through HTTP because the admin guards run
 * before the pipe: until P13 grants a role, no request reaches the validation
 * these constraints perform. Their job is to keep a row out of the table that
 * nothing could ever resolve — a key that is not catalogued, a rule with a
 * misspelt dimension — and to keep the public endpoint's input down to the two
 * facts a client is allowed to state about itself.
 */

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  EvaluateFlagsQueryDto,
  FlagKeyParamDto,
  IsFlagTargetingConstraint,
  SetFlagDto,
} from '../../../src/modules/flags/dto/flags.dto.js';

const PLAN = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

async function errorsFor<T extends object>(
  dto: new () => T,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const instance = plainToInstance(dto, payload);
  // `whitelist` mirrors the global pipe: an undeclared property is rejected,
  // not stripped (CLAUDE.md, Absolute prohibitions).
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((error) => error.property);
}

describe('FlagKeyParamDto', () => {
  it('accepts a catalogued flag', async () => {
    await expect(errorsFor(FlagKeyParamDto, { key: 'masonry_home_v2' })).resolves.toEqual([]);
  });

  it.each(['ai_photo_feedback.US', 'date_event', 'DROP TABLE feature_flags', ''])(
    'rejects %j, which is not in the catalogue',
    async (key) => {
      await expect(errorsFor(FlagKeyParamDto, { key })).resolves.toEqual(['key']);
    },
  );
});

describe('SetFlagDto', () => {
  it('accepts a state on its own', async () => {
    // "Turn this off" is one field; requiring a percentage and a rule that are
    // then ignored would be a worse API.
    await expect(errorsFor(SetFlagDto, { state: 'disabled' })).resolves.toEqual([]);
  });

  it('accepts a full rollout definition', async () => {
    await expect(
      errorsFor(SetFlagDto, {
        state: 'rollout',
        rolloutPct: 10,
        targeting: { countries: ['US'], platforms: ['web'], plans: [PLAN] },
      }),
    ).resolves.toEqual([]);
  });

  it('requires a state', async () => {
    await expect(errorsFor(SetFlagDto, {})).resolves.toEqual(['state']);
  });

  it.each(['on', 'ENABLED', ''])('rejects the unknown state %j', async (state) => {
    await expect(errorsFor(SetFlagDto, { state })).resolves.toEqual(['state']);
  });

  it.each([-1, 101, 10.5, '10'])('rejects the rollout percentage %j', async (rolloutPct) => {
    await expect(errorsFor(SetFlagDto, { state: 'rollout', rolloutPct })).resolves.toEqual([
      'rolloutPct',
    ]);
  });

  it('rejects a misspelt targeting dimension', async () => {
    // The failure this prevents: an administrator believes a flag is restricted
    // to the US and it is in fact open to everyone.
    await expect(
      errorsFor(SetFlagDto, { state: 'enabled', targeting: { countrys: ['US'] } }),
    ).resolves.toEqual(['targeting']);
  });

  it('rejects a targeting value of the wrong shape', async () => {
    await expect(
      errorsFor(SetFlagDto, { state: 'enabled', targeting: { plans: ['not-a-uuid'] } }),
    ).resolves.toEqual(['targeting']);
  });

  it('rejects an undeclared property', async () => {
    await expect(errorsFor(SetFlagDto, { state: 'enabled', cohort: [PLAN] })).resolves.toEqual([
      'cohort',
    ]);
  });

  it('explains which part of the rule is wrong', async () => {
    // The flag manager shows this message; "targeting is invalid" would leave
    // an administrator guessing which of ten dimensions they mistyped.
    const constraint = new IsFlagTargetingConstraint();
    const message = constraint.defaultMessage({
      property: 'targeting',
      value: { countries: ['usa'] },
    } as never);

    expect(message).toContain('targeting.countries');
  });
});

describe('EvaluateFlagsQueryDto', () => {
  it('accepts no query at all', async () => {
    await expect(errorsFor(EvaluateFlagsQueryDto, {})).resolves.toEqual([]);
  });

  it('accepts the two client-stated facts', async () => {
    await expect(
      errorsFor(EvaluateFlagsQueryDto, { platform: 'ios', device: 'iPhone17,2' }),
    ).resolves.toEqual([]);
  });

  it('rejects a platform it does not know', async () => {
    await expect(errorsFor(EvaluateFlagsQueryDto, { platform: 'windows' })).resolves.toEqual([
      'platform',
    ]);
  });

  it('bounds the device string', async () => {
    await expect(errorsFor(EvaluateFlagsQueryDto, { device: 'x'.repeat(129) })).resolves.toEqual([
      'device',
    ]);
  });

  it.each(['country', 'planId', 'userId', 'cohort'])(
    'refuses to take %j from the query string',
    async (property) => {
      // Every one of these decides whether a gated feature is available. Taking
      // them from the caller would be a way to ask for a feature and get it.
      await expect(errorsFor(EvaluateFlagsQueryDto, { [property]: 'US' })).resolves.toEqual([
        property,
      ]);
    },
  );
});
