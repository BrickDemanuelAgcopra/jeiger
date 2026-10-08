/**
 * P92a · TASK-092a's acceptance, "100% of test transactions attributed".
 *
 * Two helpers every integration suite that moves money shares:
 *
 * - {@link attributedLedger} builds the real `LedgerService` with its real
 *   attribution collaborators (`PlanInForceService`, `BillingStore`) over the
 *   suite's own database, so a suite cannot pass by faking the half under test;
 * - {@link expectEveryTransactionAttributed} reads every `transactions` row the
 *   suite has produced and asserts `attributionGapsOf` finds nothing — the same
 *   rule the ledger counts in production and the finance console reports.
 *
 * Called from `afterEach`, before the next test's reset, so every test's rows
 * are swept rather than only the last test's.
 */

import { attributionGapsOf, type TransactionType } from '@jeiger/contracts';
import { expect } from 'vitest';
import type { DataSource } from 'typeorm';

import { BillingStore } from '../../src/modules/commerce/billing/billing.store.js';
import {
  BillingProfileRow,
  PaymentMethodRow,
} from '../../src/modules/commerce/entities/billing.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import type { HomeBrandsPort } from '../../src/modules/identity/account/home-brands.port.js';
import type { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { CommerceMetrics } from '../../src/modules/commerce/webhooks/commerce-metrics.js';
import { PlanInForceService } from '../../src/modules/entitlement/subscriptions/plan-in-force.service.js';
import type { FeeEnginePort } from '../../src/modules/monetization/fees/fee.port.js';
import { FakeMeter } from './fake-meter.js';

/** The real ledger, attributed exactly as `CommerceModule` wires it. */
export function attributedLedger(
  dataSource: DataSource,
  store: LedgerStore,
  fees: FeeEnginePort,
  /**
   * TASK-107b · `HOME_BRANDS`. Optional because most suites hand-list their
   * migrations and have no `users.home_brand_id`; a suite about brands passes
   * the real `HomeBrandsProvider`.
   */
  homeBrands?: HomeBrandsPort,
): LedgerService {
  return new LedgerService(
    store,
    dataSource,
    fees,
    // TASK-092g · the ledger never asks `grantsFeature`; the matrix is not wired here.
    new PlanInForceService(dataSource, { planGrants: async () => false } as never),
    new CommerceMetrics(new FakeMeter() as never),
    new BillingStore(
      dataSource.getRepository(BillingProfileRow),
      dataSource.getRepository(PaymentMethodRow),
      dataSource,
    ),
    homeBrands,
  );
}

interface LedgerShape {
  id: string;
  type: TransactionType;
  fee_amount: string;
  payer_id: string | null;
  stream: string | null;
  region: string | null;
  plan_id: string | null;
  surface: string | null;
  partner_id: string | null;
}

/**
 * Every row in `transactions` carries every dimension its type requires.
 *
 * The failure message names each row's type, stream and missing dimensions, so
 * a red run says which writer forgot what.
 */
export async function expectEveryTransactionAttributed(dataSource: DataSource): Promise<void> {
  const rows = await dataSource.query<LedgerShape[]>(
    `SELECT id, type, fee_amount, payer_id, stream, region, plan_id, surface, partner_id
       FROM transactions`,
  );
  const unattributed = rows.flatMap((row) => {
    const gaps = attributionGapsOf({
      type: row.type,
      feeAmount: Number(row.fee_amount),
      payerId: row.payer_id,
      stream: row.stream,
      region: row.region,
      planId: row.plan_id,
      surface: row.surface,
      partnerId: row.partner_id,
    });
    return gaps.length === 0
      ? []
      : [`${row.type}/${row.stream ?? 'no stream'}: ${gaps.join(', ')}`];
  });
  expect(unattributed, 'every transactions row carries its required attribution').toEqual([]);
}
