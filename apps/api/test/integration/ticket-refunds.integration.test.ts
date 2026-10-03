/* oxlint-disable no-await-in-loop -- migrations run one at a time on purpose:
   each depends on the tables the one before it created. */
/**
 * A ticket refund reaches Stripe (PRD §12 q1033; `RSVP-4`; ADR-154).
 *
 * P86b's `TicketOrderService.refund` recorded a `pending` reversal through
 * `LEDGER.recordReversal` and nothing ever sent it to Stripe: the order said
 * `refunded`, the places were released, and the buyer's money stayed where it
 * was. The unit specs prove the order of calls over stubs; this proves, on a
 * real ledger and `RefundService`, that:
 *
 * 1. Stripe is asked **once**, for the right amount, against the order's
 *    payment intent;
 * 2. the `refund` row is recorded with what Stripe answered — its refund id and
 *    `succeeded` — never a bare `pending` row with no provider reference;
 * 3. the order is `refunded` and cites that row;
 * 4. a second press is refused and asks Stripe nothing.
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configKey } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { TicketBillingService } from '../../src/modules/commerce/tickets/ticket-billing.service.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';
import { TicketCheckoutService } from '../../src/modules/rsvp/tickets/ticket-checkout.service.js';
import { TicketOrderService } from '../../src/modules/rsvp/tickets/ticket-order.service.js';
import { TicketStore } from '../../src/modules/rsvp/tickets/ticket.store.js';
import { FakeStripeGateway } from '../modules/commerce/support/commerce-fakes.js';
import { facts } from '../modules/rsvp/support/rsvp-fakes.js';
import { attributedLedger } from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const EVENT = 'eeeeeeee-0000-4000-8000-0000001033e1';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-0000001033a0';
const BUYER = 'aaaaaaaa-0000-4000-8000-0000001033a1';
const NOW = new Date('2030-06-01T12:00:00.000Z');
const STARTS = new Date('2030-06-07T19:00:00.000Z');
const DAY = 86_400_000;
const PRICE = 2_500;

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

/** `ConfigStore` over the catalogued defaults. */
const config = {
  get: async (key: string): Promise<unknown> => {
    const definition = configKey(key);
    if (definition === undefined || !('default' in definition)) {
      throw new Error(`no row for ${key}`);
    }
    return definition.default;
  },
};

describe('a ticket refund reaches Stripe (q1033)', () => {
  let dataSource: DataSource;
  let store: TicketStore;
  let rsvps: RsvpStore;
  let stripe: FakeStripeGateway;
  let orders: TicketOrderService;
  let checkout: TicketCheckoutService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      for (const migration of await allMigrations()) await migration.up(runner);
    } finally {
      await runner.release();
    }
  }, 300_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(() => {
    store = new TicketStore(dataSource);
    rsvps = new RsvpStore(dataSource);
    stripe = new FakeStripeGateway();
    const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
    const fees = new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      config as never,
    );
    const ledger = attributedLedger(dataSource, ledgerStore, fees);
    const refunds = new RefundService(
      ledger,
      ledgerStore,
      config as never,
      new AuditService(dataSource),
      stripe,
    );
    const rsvpEvents = { ticketOrderUpdated: vi.fn(async () => undefined) };
    const eventFacts = () =>
      facts({ eventId: EVENT, isPaid: true, currency: 'GBP', startsAt: STARTS });
    const eventPort = {
      factsFor: async () => eventFacts(),
      visibleTo: async () => eventFacts(),
      roleOf: async (userId: string) => (userId === ORGANIZER ? 'editor' : null),
    };
    orders = new TicketOrderService(
      store,
      rsvps,
      { schedulePayout: vi.fn(async () => true) } as never,
      eventPort as never,
      ledger,
      config as never,
      new Proxy({}, { get: () => async () => undefined }) as never,
      rsvpEvents as never,
      new TicketBillingService(refunds),
    );
    checkout = new TicketCheckoutService(
      store,
      rsvps,
      { abandon: vi.fn(async () => true) } as never,
      { scheduleSettle: vi.fn(async () => true) } as never,
      eventPort as never,
      {
        payableAccount: async () => ({
          ownerType: 'user' as const,
          ownerId: ORGANIZER,
          stripeAccountId: 'acct_1',
          country: 'GB',
          defaultCurrency: 'GBP',
        }),
      } as never,
      {
        // The `ticket` row the real checkout would have recorded, at its price.
        record: async () => {
          const id = randomUUID();
          await dataSource.query(
            `INSERT INTO transactions (id, type, payer_id, event_id, amount, fee_amount,
                                       tax_amount, currency, stream, surface, region,
                                       provider, status)
             VALUES ($1, 'ticket', $2, $3, $4, 0, 0, 'GBP', 'ticket_fee', 'event', 'GB',
                     'stripe', 'pending')`,
            [id, BUYER, EVENT, PRICE],
          );
          return { id };
        },
        advance: async () => null,
      } as never,
      {
        isConfigured: () => true,
        createPaymentIntent: async () => ({
          id: 'pi_unused',
          status: 'requires_payment_method',
          clientSecret: 'secret',
        }),
      } as never,
      { resolveFee: async () => ({ feeAmount: 0, currency: 'GBP', row: null }) } as never,
      { isRestricted: async () => false } as never,
      {
        get: async (key: string) => {
          if (key === 'ticket.checkout_hold_minutes') return 15;
          if (key === 'ticket.max_tickets_per_order') return 20;
          if (key === 'rsvp.max_capacity') return 10_000;
          return undefined;
        },
      } as never,
      { isOn: async () => true } as never,
      { can: async () => ({ allowed: false }) } as never,
      rsvpEvents as never,
    );
  });

  /** A paid order whose charge Stripe holds under its own intent id. */
  async function paidOrder(): Promise<{ orderId: string; transactionId: string; intent: string }> {
    await dataSource.transaction((manager) =>
      rsvps.saveSettings(
        {
          eventId: EVENT,
          capacity: 100,
          opensAt: new Date(NOW.getTime() - DAY),
          closesAt: STARTS,
          maxGuests: 2,
          questions: [],
          waitlistEnabled: false,
          updatedBy: ORGANIZER,
        },
        manager,
      ),
    );
    const tier = await store.insertTier({
      eventId: EVENT,
      name: `Standard ${randomUUID().slice(0, 8)}`,
      description: null,
      currency: 'GBP',
      priceMinor: String(PRICE),
      earlyBirdPriceMinor: null,
      earlyBirdUntil: null,
      quantity: null,
      maxPerOrder: 10,
      salesStartAt: null,
      salesEndAt: null,
      position: 0,
      status: 'on_sale',
      createdBy: ORGANIZER,
    });
    await checkout.checkout(
      {
        userId: BUYER,
        entitlement: { userId: BUYER, country: 'GB' },
        flags: { userId: BUYER, country: 'GB' },
      } as never,
      EVENT,
      { lines: [{ tierId: tier.id, quantity: 1 }], promoCode: null },
      NOW,
    );
    const [order] = await dataSource.query<{ id: string; transaction_id: string }[]>(
      `SELECT o.id, o.transaction_id FROM event_ticket_orders o
         JOIN event_ticket_order_lines l ON l.order_id = o.id
        WHERE l.tier_id = $1`,
      [tier.id],
    );
    if (order === undefined) throw new Error('checkout left no order');
    const intent = `pi_paid_${order.id.slice(0, 8)}`;
    await dataSource.query(
      `UPDATE transactions SET status = 'succeeded', provider_ref = $2 WHERE id = $1`,
      [order.transaction_id, intent],
    );
    expect(await orders.markPaid(order.id, NOW)).toBe(true);
    return { orderId: order.id, transactionId: order.transaction_id, intent };
  }

  it('asks Stripe once, records what it answered, and cites it on the order', async () => {
    const { orderId, transactionId, intent } = await paidOrder();

    await orders.refund(EVENT, orderId, { type: 'organizer', id: ORGANIZER }, 'Cancelled', NOW);

    const asked = stripe.calls.filter((call) => call.method === 'refund');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.args).toMatchObject({
      paymentIntentId: intent,
      amount: PRICE,
      idempotencyKey: `ticket-refund:${transactionId}:${PRICE}`,
    });

    const [refund] = await dataSource.query<
      {
        id: string;
        amount: string;
        status: string;
        provider_ref: string | null;
        metadata: Record<string, string>;
      }[]
    >(
      `SELECT id, amount::text, status, provider_ref, metadata FROM transactions
        WHERE type = 'refund' AND parent_transaction_id = $1`,
      [transactionId],
    );
    expect(refund).toMatchObject({ amount: String(PRICE), status: 'succeeded' });
    expect(refund?.provider_ref).toMatch(/^re_/u);
    expect(refund?.metadata).toMatchObject({ ticket_order_id: orderId });

    const [after] = await dataSource.query<
      { status: string; refunded_minor: string; refund_transaction_id: string }[]
    >(
      `SELECT status, refunded_minor::text, refund_transaction_id
         FROM event_ticket_orders WHERE id = $1`,
      [orderId],
    );
    expect(after).toEqual({
      status: 'refunded',
      refunded_minor: String(PRICE),
      refund_transaction_id: refund?.id,
    });
  });

  it('refuses a second press and asks Stripe nothing more', async () => {
    const { orderId } = await paidOrder();
    await orders.refund(EVENT, orderId, { type: 'admin', id: ORGANIZER }, 'Goodwill', NOW);
    await expect(
      orders.refund(EVENT, orderId, { type: 'admin', id: ORGANIZER }, 'Again', NOW),
    ).rejects.toMatchObject({ reason: 'order_not_refundable' });
    expect(stripe.calls.filter((call) => call.method === 'refund')).toHaveLength(1);
  });
});
