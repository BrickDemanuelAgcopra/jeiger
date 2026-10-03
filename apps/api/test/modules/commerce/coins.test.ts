/* oxlint-disable no-await-in-loop -- each case is its own fresh service, asked in turn. */
/**
 * P102b · `RPS-8`: coin packs without a database — the HTTP mapping of every
 * refusal, and the rules `CoinPurchaseService` decides before it touches a
 * row (the integration suite covers the rows).
 */

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AdminCoinPackSalesListSchema } from '@jeiger/contracts';

import {
  AdminCoinPacksController,
  mapCoinPackError,
} from '../../../src/modules/commerce/coins/admin-coin-packs.controller.js';
import { CoinPackCatalogError } from '../../../src/modules/commerce/coins/coin-pack-catalog.service.js';
import {
  CoinPurchaseRejectedError,
  CoinPurchaseService,
  coinPackTermsOf,
} from '../../../src/modules/commerce/coins/coin-purchase.service.js';
import { mapCoinPurchaseError } from '../../../src/modules/commerce/coins/me-coins.controller.js';

describe('mapCoinPurchaseError', () => {
  it('answers the age gate 403 and every catalogue refusal 404', () => {
    for (const reason of ['age', 'age_unknown'] as const) {
      expect(mapCoinPurchaseError(new CoinPurchaseRejectedError(reason, 'no'))).toBeInstanceOf(
        ForbiddenException,
      );
    }
    for (const reason of ['not_found', 'not_sold_here', 'unknown_method'] as const) {
      const mapped = mapCoinPurchaseError(new CoinPurchaseRejectedError(reason, 'no'));
      expect(mapped).toBeInstanceOf(NotFoundException);
      expect((mapped as NotFoundException).getResponse()).toMatchObject({ reason });
    }
  });
});

describe('mapCoinPackError', () => {
  it('answers 404, 422 with the guard’s reasons, and 409 for a taken code or product', () => {
    expect(mapCoinPackError(new CoinPackCatalogError('not_found', 'no'))).toBeInstanceOf(
      NotFoundException,
    );
    const compliance = mapCoinPackError(
      new CoinPackCatalogError('compliance', 'no', [
        { reason: 'paid_randomness', detail: 'mystery' },
      ]),
    );
    expect(compliance).toBeInstanceOf(UnprocessableEntityException);
    expect((compliance as UnprocessableEntityException).getResponse()).toMatchObject({
      violations: [{ reason: 'paid_randomness' }],
    });
    for (const reason of ['code_taken', 'product_taken'] as const) {
      expect(mapCoinPackError(new CoinPackCatalogError(reason, 'no'))).toBeInstanceOf(
        ConflictException,
      );
    }
    const other = new Error('boom');
    expect(mapCoinPackError(other)).toBe(other);
  });
});

const service = (transaction: Record<string, unknown> | null) => {
  const dataSource = { transaction: vi.fn(), query: vi.fn() };
  const wallet = { eligibility: vi.fn(), credit: vi.fn(), takeBack: vi.fn() };
  const billing = { assertNotFrozen: vi.fn(async () => undefined), assertConfigured: vi.fn() };
  const catalog = { activeByCode: vi.fn() };
  return {
    dataSource,
    wallet,
    catalog,
    coins: new CoinPurchaseService(
      catalog as never,
      billing as never,
      { findById: async () => transaction } as never,
      dataSource as never,
      wallet as never,
      {} as never,
    ),
  };
};

describe('AdminCoinPacksController.sales', () => {
  it('answers the catalogue’s totals in the wire shape the console parses (P102d)', async () => {
    const row = {
      packId: '00000000-0000-4000-8000-000000000001',
      purchases: 3,
      credited: 2,
      coinsCredited: 1_000,
      coinsRevoked: 100,
      coinsUnrecovered: 400,
    };
    const sales = vi.fn().mockResolvedValue([row]);
    const controller = new AdminCoinPacksController({ sales } as never);
    const answer = await controller.sales();
    expect(AdminCoinPackSalesListSchema.parse(answer)).toEqual({ items: [row] });
  });
});

describe('CoinPurchaseService', () => {
  it('refuses at the age gate before reading the catalogue or touching money', async () => {
    const { coins, wallet, catalog } = service(null);
    wallet.eligibility.mockResolvedValue({ allowed: false, reason: 'age_unknown' });
    await expect(
      coins.purchase({ userId: 'u', request: { pack: 'coins-500' }, region: 'GB' }),
    ).rejects.toMatchObject({ reason: 'age_unknown' });
    expect(wallet.eligibility).toHaveBeenCalledWith('u', { region: 'GB' });
    expect(catalog.activeByCode).not.toHaveBeenCalled();
  });

  it('leaves every charge that is not a coin purchase alone, and holds a disputed one', async () => {
    for (const transaction of [
      null,
      { type: 'consumable', status: 'refunded', amount: 100, refundedAmount: 100 },
      { type: 'virtual_goods', status: 'disputed', amount: 100, refundedAmount: 100 },
    ]) {
      const { coins, dataSource } = service(transaction);
      expect(await coins.reconcile('t')).toBe(0);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    }
  });

  it('credits nothing before the money arrived', async () => {
    for (const status of ['pending', 'requires_action', 'failed', 'cancelled']) {
      const { coins, dataSource } = service({ type: 'virtual_goods', status });
      expect(await coins.fulfil('t')).toBe(false);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    }
  });

  it('writes the terms a report reads onto the charge', () => {
    expect(
      coinPackTermsOf({
        id: 'p',
        code: 'coins-500',
        coins: 500,
        active: true,
        storeProducts: {},
        prices: [],
        createdAt: '',
        updatedAt: '',
      }),
    ).toEqual({ coin_pack_id: 'p', coin_pack: 'coins-500', coins: '500' });
  });
});
