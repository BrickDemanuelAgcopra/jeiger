/**
 * Vouchers in a person's data rights (TASK-338 · `PAY-4`, `AUTH-6`).
 *
 * Erasure keeps the voucher and its money records — they are the business's
 * and the ledger's too — and removes the buyer from them, with the code, so
 * nothing left can be traced to the person or redeemed in their name.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { toVoucher } from './voucher.service.js';
import { VoucherStore } from './voucher.store.js';

@Injectable()
export class VoucherDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: VoucherStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'vouchers',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return { removed: {}, retained: { vouchers_bought: await this.store.detachBuyer(userId) } };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const now = new Date();
    return {
      vouchers: (await this.store.listForBuyer(userId)).map((row) => {
        const view = toVoucher(row, now);
        return {
          id: view.id,
          title: view.title,
          kind: view.kind,
          currency: view.currency,
          paid: view.paidMinor,
          worth: view.faceMinor,
          redeemed: view.redeemedMinor,
          refunded: view.refundedMinor,
          status: view.status,
          createdAt: view.createdAt,
        };
      }),
    };
  }
}
