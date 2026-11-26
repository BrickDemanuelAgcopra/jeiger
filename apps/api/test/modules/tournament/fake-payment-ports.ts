/**
 * The money ports `TournamentPaymentService` takes, as small in-memory fakes
 * (TASK-244c): a ledger whose rows a test advances by hand (the webhook's part),
 * a billing port that records a pending charge per checkout and a refund per
 * call, a fee engine answering a scripted fee, a payout-accounts port with a
 * scripted answer, and a Stripe gateway that records transfers.
 */

import { randomUUID } from 'node:crypto';

import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import type { TournamentEntryCheckoutRequest } from '../../../src/modules/commerce/tournament-billing/tournament-entry-billing.port.js';

export interface FakeCharge {
  readonly id: string;
  readonly request: TournamentEntryCheckoutRequest;
  status: TransactionStatus;
}

export class FakeMoney {
  readonly charges = new Map<string, FakeCharge>();
  readonly refunds: { transactionId: string; amount: number }[] = [];
  readonly transfers: { amount: number; idempotencyKey: string | undefined }[] = [];
  readonly payoutRows: { amount: number }[] = [];
  /** The platform fee every share resolves to. */
  fee = 0;
  /** Whether the organizer has a payouts-enabled Connect account. */
  payable = true;
  /** When set, the next refund call throws (a provider outage). */
  failNextRefund = false;

  readonly billing = {
    checkout: async (request: TournamentEntryCheckoutRequest) => {
      const id = randomUUID();
      this.charges.set(id, { id, request, status: 'pending' });
      return { transactionId: id, status: 'pending' as const, clientSecret: `secret_${id}` };
    },
    refund: async (transactionId: string, amount: number) => {
      if (this.failNextRefund) {
        this.failNextRefund = false;
        throw new Error('stripe is down');
      }
      // Idempotent per charge and amount, like the real key.
      if (!this.refunds.some((r) => r.transactionId === transactionId && r.amount === amount)) {
        this.refunds.push({ transactionId, amount });
      }
      return { refundTransactionId: randomUUID(), amount };
    },
    reconcile: async () => undefined,
  };

  readonly ledger = {
    findById: async (id: string): Promise<Transaction | null> => {
      const charge = this.charges.get(id);
      if (charge === undefined) return null;
      return {
        id,
        type: 'tournament_entry',
        status: charge.status,
        amount: charge.request.amount,
      } as unknown as Transaction;
    },
    record: async (entry: { amount: number }) => {
      this.payoutRows.push({ amount: entry.amount });
      return { id: randomUUID() } as unknown as Transaction;
    },
    advance: async () => null,
  };

  readonly fees = {
    resolveFee: async () => ({ feeAmount: this.fee, row: null, currency: 'USD' }),
  };

  readonly payouts = {
    payableAccount: async () =>
      this.payable
        ? {
            ownerType: 'user' as const,
            ownerId: 'organizer',
            stripeAccountId: 'acct_test',
            country: 'US',
            defaultCurrency: 'usd',
          }
        : null,
    payableOwners: async () => new Set<string>(),
  };

  readonly stripe = {
    createTransfer: async (args: { amount: number; idempotencyKey?: string }) => {
      this.transfers.push({ amount: args.amount, idempotencyKey: args.idempotencyKey });
      return { id: `tr_${randomUUID()}` };
    },
  };

  /** The webhook's part: the processor decided this charge. */
  decide(transactionId: string, status: TransactionStatus): void {
    const charge = this.charges.get(transactionId);
    if (charge === undefined) throw new Error(`no charge ${transactionId}`);
    charge.status = status;
  }
}
