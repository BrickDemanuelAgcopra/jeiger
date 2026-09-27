/**
 * The fee schedule's store, write path, resolver and console (`MON-1`).
 *
 * The ranking and the arithmetic are pure contracts functions with their own
 * property tests; what is proved here is the wiring around them: a row is
 * written and deactivated with its audit row in one transaction, a write the
 * schema refuses is a 400 naming each field, a missing row is a 404, the
 * resolver **fails open** (no fee) on an unreadable table or config row but
 * **refuses** to convert a currency, and `bigint` columns become numbers.
 */

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { FeeScheduleInput, FeeScheduleRow } from '@jeiger/contracts';

import {
  FeeScheduleRowEntity,
  minorUnits,
} from '../../../src/modules/monetization/entities/fee-schedule.entity.js';
import { AdminFeesController } from '../../../src/modules/monetization/fees/admin-fees.controller.js';
import { FeeCurrencyMismatchError } from '../../../src/modules/monetization/fees/fee.port.js';
import { FeeResolverService } from '../../../src/modules/monetization/fees/fee-resolver.service.js';
import {
  FEE_AUDIT_ACTIONS,
  FeeRejectedError,
  FeeService,
} from '../../../src/modules/monetization/fees/fee.service.js';
import { FeeStore, toContract } from '../../../src/modules/monetization/fees/fee.store.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { argOf } from './support/mock-args.js';

const ACTOR = '0d0d0d0d-0000-4000-8000-000000000001';
const ROW_ID = '0f0f0f0f-0000-4000-8000-000000000001';
const AT = new Date('2026-09-01T00:00:00.000Z');

function entity(over: Partial<FeeScheduleRowEntity> = {}): FeeScheduleRowEntity {
  return Object.assign(new FeeScheduleRowEntity(), {
    id: ROW_ID,
    stream: 'ad_cpc',
    region: null,
    planId: null,
    partnerId: null,
    effectiveDate: AT,
    feeType: 'pct',
    value: 500,
    tiersJson: null,
    currency: 'USD',
    min: '10',
    max: null,
    active: true,
    note: null,
    updatedBy: ACTOR,
    updatedAt: AT,
    ...over,
  });
}

function contractRow(over: Partial<FeeScheduleRow> = {}): FeeScheduleRow {
  return { ...toContract(entity()), ...over };
}

const INPUT: FeeScheduleInput = {
  stream: 'ad_cpc',
  effectiveDate: AT.toISOString(),
  feeType: 'pct',
  value: 500,
  currency: 'USD',
  active: true,
};

describe('minorUnits and toContract', () => {
  it('narrows bigint text to a number and passes null and numbers through', () => {
    expect(minorUnits(null)).toBeNull();
    expect(minorUnits(42)).toBe(42);
    expect(minorUnits('1234')).toBe(1234);
  });

  it('maps an entity to the contract row', () => {
    expect(toContract(entity({ max: '99' }))).toMatchObject({
      id: ROW_ID,
      min: 10,
      max: 99,
      tiers: null,
      effectiveDate: AT.toISOString(),
      updatedAt: AT.toISOString(),
    });
  });
});

describe('FeeStore', () => {
  function build() {
    const rows = {
      find: vi.fn(async () => [entity()]),
      findOne: vi.fn(async () => null as FeeScheduleRowEntity | null),
    };
    const saved: unknown[] = [];
    const repository = {
      create: (value: Partial<FeeScheduleRowEntity>) =>
        Object.assign(new FeeScheduleRowEntity(), { id: ROW_ID, updatedAt: AT }, value),
      save: vi.fn(async (value: FeeScheduleRowEntity) => {
        saved.push(value);
        return value;
      }),
      update: vi.fn(async () => ({ affected: 1 as number | undefined })),
    };
    const builder: { values?: unknown; raw: unknown[] } = { raw: [{ id: ROW_ID }] };
    const queryBuilder = {
      insert: () => queryBuilder,
      into: () => queryBuilder,
      values: (value: unknown) => {
        builder.values = value;
        return queryBuilder;
      },
      orIgnore: () => queryBuilder,
      returning: () => queryBuilder,
      execute: async () => ({ raw: builder.raw }),
    };
    const manager = {
      getRepository: () => repository,
      createQueryBuilder: () => queryBuilder,
    };
    return {
      store: new FeeStore(rows as never),
      rows,
      repository,
      manager,
      saved,
      builder,
    };
  }

  it('reads candidates in effect for a stream, newest first', async () => {
    const h = build();
    const found = await h.store.candidates('ad_cpc', AT);
    expect(found[0]?.min).toBe(10);
    const options = argOf(h.rows.find, 0) as {
      where: { stream: string; active: boolean };
      order: unknown;
    };
    expect(options.where).toMatchObject({ stream: 'ad_cpc', active: true });
    expect(options.order).toEqual({ effectiveDate: 'DESC' });
  });

  it('lists every row, optionally one stream’s', async () => {
    const h = build();
    await h.store.list();
    expect(h.rows.find).toHaveBeenLastCalledWith({
      order: { stream: 'ASC', effectiveDate: 'DESC' },
    });
    await h.store.list('ad_cpc');
    expect(h.rows.find).toHaveBeenLastCalledWith({
      where: { stream: 'ad_cpc' },
      order: { stream: 'ASC', effectiveDate: 'DESC' },
    });
  });

  it('finds by id, null when absent', async () => {
    const h = build();
    expect(await h.store.findById(ROW_ID)).toBeNull();
    h.rows.findOne.mockResolvedValueOnce(entity());
    expect((await h.store.findById(ROW_ID))?.id).toBe(ROW_ID);
  });

  it('creates a row, nulling what was not sent and writing bounds as text', async () => {
    const h = build();
    const created = await h.store.create(h.manager as never, INPUT, ACTOR);
    expect(created).toMatchObject({ region: null, planId: null, min: null, max: null });
    const full = await h.store.create(
      h.manager as never,
      {
        ...INPUT,
        region: 'GB',
        planId: ROW_ID,
        partnerId: ROW_ID,
        min: 5,
        max: 50,
        note: 'launch',
      },
      null,
    );
    expect(full).toMatchObject({ region: 'GB', min: 5, max: 50, note: 'launch' });
    expect((h.saved[1] as FeeScheduleRowEntity).min).toBe('5');
  });

  it('inserts a fixture once: true when written, false on a rerun', async () => {
    const h = build();
    expect(await h.store.insertFixture(h.manager as never, ROW_ID, INPUT, null)).toBe(true);
    expect(h.builder.values).toMatchObject({ id: ROW_ID, min: null, note: null });
    h.builder.raw = [];
    expect(
      await h.store.insertFixture(
        h.manager as never,
        ROW_ID,
        { ...INPUT, region: 'GB', min: 1, max: 2, note: 'n', planId: ROW_ID, partnerId: ROW_ID },
        ACTOR,
      ),
    ).toBe(false);
    expect(h.builder.values).toMatchObject({ min: '1', max: '2', region: 'GB' });
  });

  it('deactivates only an active row', async () => {
    const h = build();
    expect(await h.store.deactivate(h.manager as never, ROW_ID, ACTOR)).toBe(true);
    expect(h.repository.update).toHaveBeenCalledWith(
      { id: ROW_ID, active: true },
      { active: false, updatedBy: ACTOR },
    );
    h.repository.update.mockResolvedValueOnce({ affected: 0 });
    expect(await h.store.deactivate(h.manager as never, ROW_ID, ACTOR)).toBe(false);
    h.repository.update.mockResolvedValueOnce({ affected: undefined });
    expect(await h.store.deactivate(h.manager as never, ROW_ID, ACTOR)).toBe(false);
  });
});

describe('FeeService', () => {
  function build() {
    const manager = { name: 'tx' };
    const dataSource = {
      transaction: vi.fn(async (work: (m: unknown) => unknown) => work(manager)),
    };
    const store = {
      list: vi.fn(async () => [contractRow()]),
      create: vi.fn(async () => contractRow()),
      insertFixture: vi.fn(async () => true),
      findById: vi.fn(async () => contractRow() as FeeScheduleRow | null),
      deactivate: vi.fn(async () => true),
    };
    const audit = { record: vi.fn(async () => undefined) };
    return {
      service: new FeeService(dataSource as never, store as never, audit as never),
      store,
      audit,
      manager,
      dataSource,
    };
  }

  it('lists through the store and summarises the streams', async () => {
    const h = build();
    expect(await h.service.list('ad_cpc')).toHaveLength(1);
    expect(h.store.list).toHaveBeenCalledWith('ad_cpc');
    const streams = await h.service.streams(new Date('2026-10-01T00:00:00.000Z'));
    expect(streams).toBeDefined();
  });

  it('creates a parsed row with its audit row in one transaction', async () => {
    const h = build();
    const created = await h.service.create(INPUT, ACTOR);
    expect(created.id).toBe(ROW_ID);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: FEE_AUDIT_ACTIONS.create, before: null }),
      h.manager,
    );
  });

  it('refuses an input the schema rejects, naming each field', async () => {
    const h = build();
    const error = await h.service
      .create({ ...INPUT, value: null }, ACTOR)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FeeRejectedError);
    expect((error as FeeRejectedError).reason).toBe('invalid');
    expect((error as FeeRejectedError).issues.map((issue) => issue.path)).toContain('value');
    expect(h.dataSource.transaction).not.toHaveBeenCalled();
  });

  it('seeds fixtures, auditing only the rows it wrote', async () => {
    const h = build();
    h.store.insertFixture.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const written = await h.service.seedFixtures([
      { id: 'a', input: INPUT },
      { id: 'b', input: { ...INPUT, region: 'GB', planId: ROW_ID } },
    ]);
    expect(written).toBe(1);
    expect(h.audit.record).toHaveBeenCalledTimes(1);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: FEE_AUDIT_ACTIONS.seed,
        actorId: null,
        after: expect.objectContaining({ region: null, planId: null }),
      }),
      h.manager,
    );
  });

  it('deactivates a row with its audit, and 404s a missing one', async () => {
    const h = build();
    await h.service.deactivate(ROW_ID, ACTOR);
    expect(h.store.deactivate).toHaveBeenCalledWith(h.manager, ROW_ID, ACTOR);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ before: { active: true }, after: { active: false } }),
      h.manager,
    );
    h.store.findById.mockResolvedValueOnce(null);
    await expect(h.service.deactivate(ROW_ID, ACTOR)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('FeeResolverService', () => {
  function build(rows: FeeScheduleRow[] = [contractRow()]) {
    const store = {
      candidates: vi.fn(async () => rows),
      findById: vi.fn(async () => contractRow({ partnerId: 'partner-1' }) as FeeScheduleRow | null),
    };
    const config = {
      get: vi.fn(async () => ({
        table: 'fee_schedule',
        resolution_order: ['partner', 'plan', 'region', 'global'],
      })),
    };
    return { resolver: new FeeResolverService(store as never, config as never), store, config };
  }

  it('charges the winning row against the amount', async () => {
    const h = build();
    const fee = await h.resolver.resolveFee({ stream: 'ad_cpc' }, 10_000, 'USD');
    expect(fee.feeAmount).toBe(500);
    expect(fee.row?.id).toBe(ROW_ID);
    expect(h.config.get).toHaveBeenCalledWith('commerce.fee_schedule_ref', {});
  });

  it('passes the dimensions through to the config read and the ranker', async () => {
    const h = build([
      contractRow({ id: 'global' }),
      contractRow({ id: 'regional', region: 'GB', value: 100 }),
    ]);
    const fee = await h.resolver.resolveFee(
      { stream: 'ad_cpc', region: 'GB', planId: 'p', partnerId: 'x', at: AT },
      10_000,
      'USD',
    );
    expect(fee.row?.id).toBe('regional');
    expect(h.config.get).toHaveBeenCalledWith('commerce.fee_schedule_ref', {
      region: 'GB',
      planId: 'p',
    });
    expect(h.store.candidates).toHaveBeenCalledWith('ad_cpc', AT);
  });

  it('charges no fee when no row applies', async () => {
    const h = build([]);
    const fee = await h.resolver.resolveFee({ stream: 'ad_cpc' }, 10_000, 'EUR');
    expect(fee).toMatchObject({ row: null, currency: 'EUR', feeAmount: 0 });
  });

  it('refuses to convert a currency', async () => {
    const h = build();
    await expect(h.resolver.resolveFee({ stream: 'ad_cpc' }, 100, 'GBP')).rejects.toBeInstanceOf(
      FeeCurrencyMismatchError,
    );
  });

  it('fails open when the table or the config row cannot be read', async () => {
    const h = build();
    h.store.candidates.mockRejectedValueOnce(new Error('down'));
    expect((await h.resolver.resolveFee({ stream: 'ad_cpc' }, 100, 'USD')).row).toBeNull();
    h.config.get.mockRejectedValueOnce('not an error');
    expect(await h.resolver.explain({ stream: 'ad_cpc' })).toEqual([]);
  });

  it('explains the ranked rows', async () => {
    const h = build();
    expect((await h.resolver.explain({ stream: 'ad_cpc' })).map((row) => row.id)).toEqual([ROW_ID]);
  });

  it('answers a row’s partner, none when absent or unreadable', async () => {
    const h = build();
    expect(await h.resolver.partnerOf(ROW_ID)).toBe('partner-1');
    h.store.findById.mockResolvedValueOnce(null);
    expect(await h.resolver.partnerOf(ROW_ID)).toBeNull();
    h.store.findById.mockRejectedValueOnce(new Error('down'));
    expect(await h.resolver.partnerOf(ROW_ID)).toBeNull();
    h.store.findById.mockRejectedValueOnce('down');
    expect(await h.resolver.partnerOf(ROW_ID)).toBeNull();
  });
});

describe('AdminFeesController', () => {
  const principal = { id: ACTOR } as Principal;

  function build() {
    const fees = {
      list: vi.fn(async () => [contractRow()]),
      streams: vi.fn(async () => ({ streams: [] })),
      create: vi.fn(async () => contractRow()),
      deactivate: vi.fn(async () => undefined),
    };
    const resolver = {
      explain: vi.fn(async () => [contractRow()]),
      resolveFee: vi.fn(async () => ({
        feeAmount: 5,
        rawAmount: 5,
        clampedBy: null,
        currency: 'USD',
        row: contractRow(),
      })),
    };
    return {
      controller: new AdminFeesController(fees as never, resolver as never),
      fees,
      resolver,
    };
  }

  it('lists and summarises streams, at now or at a given instant', async () => {
    const h = build();
    expect((await h.controller.list({ stream: 'ad_cpc' } as never)).items).toHaveLength(1);
    await h.controller.streams({} as never);
    await h.controller.streams({ at: AT.toISOString() } as never);
    expect(h.fees.streams).toHaveBeenLastCalledWith(AT);
  });

  it('previews with only the dimensions sent', async () => {
    const h = build();
    const preview = await h.controller.preview({
      stream: 'ad_cpc',
      amount: 100,
      currency: 'USD',
    } as never);
    expect(preview).toMatchObject({ feeAmount: 5, candidates: [{ id: ROW_ID }] });
    expect(h.resolver.explain).toHaveBeenLastCalledWith({ stream: 'ad_cpc' });
    await h.controller.preview({
      stream: 'ad_cpc',
      amount: 100,
      currency: 'USD',
      region: 'GB',
      planId: 'p',
      partnerId: 'x',
      at: AT.toISOString(),
    } as never);
    expect(h.resolver.explain).toHaveBeenLastCalledWith({
      stream: 'ad_cpc',
      region: 'GB',
      planId: 'p',
      partnerId: 'x',
      at: AT,
    });
  });

  it('turns a currency mismatch into a 400 and rethrows anything else', async () => {
    const h = build();
    h.resolver.resolveFee.mockRejectedValueOnce(
      new FeeCurrencyMismatchError('ad_cpc', 'USD', 'GBP'),
    );
    const query = { stream: 'ad_cpc', amount: 1, currency: 'GBP' } as never;
    await expect(h.controller.preview(query)).rejects.toBeInstanceOf(BadRequestException);
    h.resolver.resolveFee.mockRejectedValueOnce(new Error('boom'));
    await expect(h.controller.preview(query)).rejects.toThrow('boom');
  });

  it('creates and deactivates, mapping refusals to 400 and 404', async () => {
    const h = build();
    expect((await h.controller.create(principal, INPUT as never)).id).toBe(ROW_ID);
    await h.controller.deactivate(principal, { id: ROW_ID } as never);
    expect(h.fees.deactivate).toHaveBeenCalledWith(ROW_ID, ACTOR);

    h.fees.create.mockRejectedValueOnce(
      new FeeRejectedError('invalid', 'no', [{ path: 'value', message: 'x' }]),
    );
    const refused = await h.controller
      .create(principal, INPUT as never)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(BadRequestException);
    expect((refused as BadRequestException).getResponse()).toMatchObject({
      reason: 'invalid',
      fieldErrors: [{ path: 'value', message: 'x' }],
    });

    h.fees.deactivate.mockRejectedValueOnce(new FeeRejectedError('not_found', 'gone'));
    await expect(
      h.controller.deactivate(principal, { id: ROW_ID } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    h.fees.deactivate.mockRejectedValueOnce(new Error('boom'));
    await expect(h.controller.deactivate(principal, { id: ROW_ID } as never)).rejects.toThrow(
      'boom',
    );
  });
});
