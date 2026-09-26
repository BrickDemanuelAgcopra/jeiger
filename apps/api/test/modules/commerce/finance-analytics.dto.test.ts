/**
 * TASK-092h · the finance-analytics query DTOs. A query parameter is a
 * **string** (P86c): without `@Type(() => Number)` a numeric field answers 400
 * to every caller that sends it and 200 to one that does not, and no route
 * sweep models that.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  CohortQueryDto,
  ForecastQueryDto,
} from '../../../src/modules/commerce/dto/admin-commerce.dto.js';

const errorsOf = <T extends object>(cls: new () => T, query: Record<string, string>) =>
  validateSync(plainToInstance(cls, query), { whitelist: true, forbidNonWhitelisted: true }).map(
    (error) => error.property,
  );

describe('ForecastQueryDto', () => {
  it('takes months and horizon as the strings a query string carries', () => {
    const dto = plainToInstance(ForecastQueryDto, { months: '6', horizon: '3' });
    expect(validateSync(dto)).toEqual([]);
    expect(dto.months).toBe(6);
    expect(dto.horizon).toBe(3);
    expect(errorsOf(ForecastQueryDto, {})).toEqual([]);
  });

  it('refuses a history too short to draw a line through and a horizon past a year', () => {
    expect(errorsOf(ForecastQueryDto, { months: '2' })).toEqual(['months']);
    expect(errorsOf(ForecastQueryDto, { horizon: '13' })).toEqual(['horizon']);
    expect(errorsOf(ForecastQueryDto, { months: 'six' })).toEqual(['months']);
  });
});

describe('CohortQueryDto', () => {
  it('takes UTC months and refuses anything else', () => {
    expect(errorsOf(CohortQueryDto, { from: '2026-01', to: '2026-06' })).toEqual([]);
    expect(errorsOf(CohortQueryDto, { from: '2026-13', to: '2026-06' })).toEqual(['from']);
    expect(errorsOf(CohortQueryDto, { from: '2026-01', to: '2026-06-01' })).toEqual(['to']);
  });
});
