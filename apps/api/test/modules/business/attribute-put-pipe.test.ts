/**
 * `PUT /businesses/:businessId/attributes/:attributeId` through the real
 * ValidationPipe (`TAX-3`, TASK-291).
 *
 * The v0.7.117 walk on jeiger.com found every answer refused with 400
 * "property value should not exist". `PutAttributeDto.value` carried only
 * `@ApiProperty`, and `forbidNonWhitelisted` refuses any property without a
 * class-validator decorator. No one had noticed because the production
 * catalogue held no attributes until TASK-291 seeded it. The listing
 * controller tests called `putAttribute` with a plain object no pipe had
 * touched, so the body here goes through `createValidationPipe()`, the
 * factory `bootstrap.ts` installs.
 */

import type { ArgumentMetadata } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';
import { PutAttributeDto } from '../../../src/modules/business/dto/business.dto.js';

const BODY: ArgumentMetadata = { type: 'body', metatype: PutAttributeDto, data: '' };

async function piped(json: unknown): Promise<PutAttributeDto> {
  return (await createValidationPipe().transform(json, BODY)) as PutAttributeDto;
}

describe('PUT …/attributes/:attributeId through the real ValidationPipe', () => {
  it.each([
    ['a yes/no answer', true],
    ['a no', false],
    ['a number', 3],
    ['one option id', '7f7a3783-22da-4be1-a85f-2bb2de0eebac'],
    [
      'a list of option ids',
      ['7b39d6e6-71af-4438-b9d4-129b4d464f3d', 'fe60213f-ed42-44ce-b933-7f69862df859'],
    ],
  ])('hands the service %s unchanged', async (_label, value) => {
    expect((await piped({ value })).value).toEqual(value);
  });

  it('still refuses a body with no value', async () => {
    await expect(piped({})).rejects.toBeInstanceOf(BadRequestException);
  });

  it('still refuses a property the route does not take', async () => {
    await expect(piped({ value: true, attributeKey: 'appointments' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
