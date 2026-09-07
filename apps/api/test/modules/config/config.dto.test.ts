/**
 * The `/admin/config` boundary validators.
 *
 * They are unit-tested rather than driven through HTTP because the guards run
 * before the pipe: until P13 grants a role, no request reaches the validation
 * these constraints perform. Their job is to keep a row out of the table that
 * nothing could ever resolve — `region:notacountry` or a key that left the
 * catalogue — so they are worth checking on their own.
 */

import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';

import {
  ConfigKeyParamDto,
  DeleteConfigQueryDto,
  SetConfigValueDto,
} from '../../../src/modules/config/dto/config.dto.js';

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

describe('ConfigKeyParamDto', () => {
  it('accepts a catalogued key', async () => {
    await expect(errorsFor(ConfigKeyParamDto, { key: 'rps.best_of' })).resolves.toEqual([]);
  });

  it.each(['rps.best_off', 'DROP TABLE config', ''])(
    'rejects %j, which is not in the catalogue',
    async (key) => {
      await expect(errorsFor(ConfigKeyParamDto, { key })).resolves.toEqual(['key']);
    },
  );
});

describe('SetConfigValueDto', () => {
  it.each(['global', 'region:US', 'brand:acme', 'plan:3f2504e0-4f89-41d3-9a0c-0305e82c3301'])(
    'accepts the scope %s',
    async (scope) => {
      await expect(errorsFor(SetConfigValueDto, { scope, value: 3 })).resolves.toEqual([]);
    },
  );

  it.each(['region:united-states', 'plan:42', 'tenant:acme'])(
    'rejects %s, whose value half is malformed',
    async (scope) => {
      await expect(errorsFor(SetConfigValueDto, { scope, value: 3 })).resolves.toEqual(['scope']);
    },
  );

  // The value's shape depends on which key is being written, so it is checked
  // by that key's zod schema in `ConfigStore.set`, not by a decorator.
  it.each([[3], [null], [false], ['on_confirm'], [[10, 20]], [{ brand: '#ff5a1f' }]])(
    'lets %j through as the value',
    async (value) => {
      await expect(errorsFor(SetConfigValueDto, { scope: 'global', value })).resolves.toEqual([]);
    },
  );

  it('rejects a property no DTO declares', async () => {
    await expect(
      errorsFor(SetConfigValueDto, { scope: 'global', value: 3, updatedBy: 'someone-else' }),
    ).resolves.toEqual(['updatedBy']);
  });
});

describe('DeleteConfigQueryDto', () => {
  it('requires a scope, so a delete cannot mean "every scope"', async () => {
    await expect(errorsFor(DeleteConfigQueryDto, {})).resolves.toEqual(['scope']);
    await expect(errorsFor(DeleteConfigQueryDto, { scope: 'region:US' })).resolves.toEqual([]);
  });
});
