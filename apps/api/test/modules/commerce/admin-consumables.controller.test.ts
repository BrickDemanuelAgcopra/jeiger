/**
 * `AdminConsumablesController` (P68 · `PAY-2`; TASK-092g): the two rules a
 * decorator cannot state about a boost, "nothing to change", one price per
 * country, and the mapping of the catalogue's refusals to HTTP.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { ValidationFailedException } from '../../../src/common/exceptions/validation-failed.exception.js';
import {
  AdminConsumablesController,
  mapCatalogError,
} from '../../../src/modules/commerce/wallet/admin-consumables.controller.js';
import {
  ConsumableCatalogError,
  type ConsumableCatalogService,
} from '../../../src/modules/commerce/wallet/consumable-catalog.service.js';
import type {
  CreateConsumableSkuDto,
  SetConsumablePricesDto,
  UpdateConsumableSkuDto,
} from '../../../src/modules/commerce/wallet/wallet.dto.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { ADMIN } from './support/commerce-fakes.js';

const SKU = '5a5a5a5a-6868-4868-8868-686868686868';
const principal = { id: ADMIN } as Principal;

class FakeCatalog {
  readonly calls: { method: string; args: unknown[] }[] = [];
  fail: Error | null = null;

  private answer(method: string, args: unknown[]): unknown {
    this.calls.push({ method, args });
    if (this.fail !== null) throw this.fail;
    return { id: SKU, method };
  }

  async list(): Promise<unknown[]> {
    return [this.answer('list', [])];
  }
  async create(...args: unknown[]): Promise<unknown> {
    return this.answer('create', args);
  }
  async update(...args: unknown[]): Promise<unknown> {
    return this.answer('update', args);
  }
  async setPrices(...args: unknown[]): Promise<unknown> {
    return this.answer('setPrices', args);
  }
}

function controller(): { controller: AdminConsumablesController; catalog: FakeCatalog } {
  const catalog = new FakeCatalog();
  return {
    controller: new AdminConsumablesController(catalog as unknown as ConsumableCatalogService),
    catalog,
  };
}

const create = (extra: Partial<CreateConsumableSkuDto> = {}): CreateConsumableSkuDto =>
  ({
    code: 'spotlight_1',
    kind: 'spotlight',
    quantity: 1,
    expiryDays: 30,
    storeProducts: { app_store: 'spot1' },
    ...extra,
  }) as CreateConsumableSkuDto;

describe('AdminConsumablesController.list', () => {
  it('wraps the catalogue in items', async () => {
    const { controller: admin } = controller();
    expect(await admin.list()).toEqual({ items: [{ id: SKU, method: 'list' }] });
  });
});

describe('AdminConsumablesController.create', () => {
  it('creates a pack with no boost, copying the store products', async () => {
    const { controller: admin, catalog } = controller();

    await admin.create(principal, create());

    expect(catalog.calls[0]).toEqual({
      method: 'create',
      args: [
        {
          code: 'spotlight_1',
          kind: 'spotlight',
          quantity: 1,
          expiryDays: 30,
          storeProducts: { app_store: 'spot1' },
          boost: null,
        },
        ADMIN,
      ],
    });
  });

  it('passes a Spotlight boost through as minutes and multiplier', async () => {
    const { controller: admin, catalog } = controller();

    await admin.create(
      principal,
      create({ boost: { minutes: 30, multiplier: 3 } } as Partial<CreateConsumableSkuDto>),
    );

    expect(catalog.calls[0]?.args[0]).toMatchObject({
      boost: { minutes: 30, multiplier: 3 },
    });
  });

  it('refuses boost terms on a pack that is not a Spotlight', async () => {
    const { controller: admin, catalog } = controller();

    const refusal = admin.create(
      principal,
      create({
        kind: 'superswipe',
        boost: { minutes: 30, multiplier: 3 },
      } as Partial<CreateConsumableSkuDto>),
    );

    await expect(refusal).rejects.toBeInstanceOf(ValidationFailedException);
    await expect(refusal).rejects.toMatchObject({
      fieldErrors: [expect.objectContaining({ code: 'boost_kind' })],
    });
    expect(catalog.calls).toHaveLength(0);
  });

  it('refuses a multiplier that boosts nothing', async () => {
    const { controller: admin } = controller();

    await expect(
      admin.create(
        principal,
        create({ boost: { minutes: 30, multiplier: 1 } } as Partial<CreateConsumableSkuDto>),
      ),
    ).rejects.toMatchObject({
      fieldErrors: [expect.objectContaining({ code: 'boost_multiplier' })],
    });
  });

  it('answers a taken code as 409', async () => {
    const { controller: admin, catalog } = controller();
    catalog.fail = new ConsumableCatalogError('code_taken', 'taken');

    await expect(admin.create(principal, create())).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('AdminConsumablesController.update', () => {
  it('refuses a body with nothing to change', async () => {
    const { controller: admin } = controller();

    await expect(
      admin.update(principal, { id: SKU }, {} as UpdateConsumableSkuDto),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sends only the fields that were given', async () => {
    const { controller: admin, catalog } = controller();

    await admin.update(principal, { id: SKU }, { active: true } as UpdateConsumableSkuDto);
    await admin.update(principal, { id: SKU }, { expiryDays: 7 } as UpdateConsumableSkuDto);
    await admin.update(principal, { id: SKU }, {
      storeProducts: { play: 'p1' },
    } as unknown as UpdateConsumableSkuDto);

    expect(catalog.calls.map((call) => call.args[1])).toEqual([
      { active: true },
      { expiryDays: 7 },
      { storeProducts: { play: 'p1' } },
    ]);
  });

  it('answers an unknown pack as 404', async () => {
    const { controller: admin, catalog } = controller();
    catalog.fail = new ConsumableCatalogError('not_found', 'no such pack');

    await expect(
      admin.update(principal, { id: SKU }, { active: false } as UpdateConsumableSkuDto),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminConsumablesController.setPrices', () => {
  it('refuses a country named twice, or two global rows', async () => {
    const { controller: admin } = controller();

    await expect(
      admin.setPrices(principal, { id: SKU }, {
        prices: [{ country: 'GB' }, { country: 'GB' }],
      } as unknown as SetConsumablePricesDto),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      admin.setPrices(principal, { id: SKU }, {
        prices: [{ country: null }, {}],
      } as unknown as SetConsumablePricesDto),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('replaces the prices, and maps a refusal', async () => {
    const { controller: admin, catalog } = controller();
    const body = {
      prices: [{ country: 'GB' }, { country: null }],
    } as unknown as SetConsumablePricesDto;

    await admin.setPrices(principal, { id: SKU }, body);
    expect(catalog.calls[0]).toEqual({ method: 'setPrices', args: [SKU, body.prices, ADMIN] });

    catalog.fail = new ConsumableCatalogError('not_found', 'gone');
    await expect(admin.setPrices(principal, { id: SKU }, body)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('mapCatalogError', () => {
  it('passes through anything that is not a catalogue refusal', () => {
    const error = new Error('db down');
    expect(mapCatalogError(error)).toBe(error);
  });
});
