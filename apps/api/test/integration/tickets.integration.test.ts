/* oxlint-disable no-await-in-loop -- migrations run one at a time on purpose:
   each depends on the tables the one before it created. */
/**
 * Paid tickets against a real PostgreSQL (`RSVP-4`; P86b, ADR-104).
 *
 * The unit spec proves which refusal comes first and what the ledger is told
 * over stubs; this proves what a stub cannot imitate:
 *
 * 1. **The last-ticket race.** Two checkouts for the one remaining ticket, run
 *    concurrently through the real transaction — exactly one order exists and
 *    the other is refused `tier_sold_out`. Without `pg_advisory_xact_lock` both
 *    would read the same `tierSold` and both would commit. The assertion is the
 *    invariant, not the scheduler (the P57 rule): `Promise.all` makes the two
 *    requests concurrent, not simultaneous, so what is checked is that the
 *    tickets sold never exceed the tier's quantity.
 * 2. **The three-term headcount.** A live checkout hold keeps a place out of a
 *    walk-up's reach, and stops doing so the instant its deadline passes —
 *    whatever has or has not settled the row.
 * 3. **The migration's invariants**, each constructed as the state the
 *    constraint refuses rather than relying on which seeded rows exist (the P57
 *    rule): a total that disagrees with its parts, a pending order with no hold,
 *    a paid one with no transaction, two lines of one tier, an early bird with
 *    no deadline, a second code of the same name on one event.
 * 4. **`event_ticket_order_transitions` is append-only in the database**, and
 *    the one UPDATE its trigger permits is the erasure detach.
 * 5. The migration goes back down, and the three templates it fills are enabled.
 */

import { randomUUID } from 'node:crypto';
import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { CreateCommerceTables1789001900000 } from '../../src/migrations/1789001900000-CreateCommerceTables.js';
import { TransactionAttribution1789008500000 } from '../../src/migrations/1789008500000-TransactionAttribution.js';
import { TransactionBrand1789011610000 } from '../../src/migrations/1789011610000-TransactionBrand.js';
import { StoreBilling1789005900000 } from '../../src/migrations/1789005900000-StoreBilling.js';
import { LifetimePlans1789008600000 } from '../../src/migrations/1789008600000-LifetimePlans.js';
import { PriceBooks1789008700000 } from '../../src/migrations/1789008700000-PriceBooks.js';
import { OrganizerPlanPricing1789008800000 } from '../../src/migrations/1789008800000-OrganizerPlanPricing.js';
import { OrganizerSubscriptionQuantity1789008810000 } from '../../src/migrations/1789008810000-OrganizerSubscriptionQuantity.js';
import { ListingBillingSubscriptions1789019310000 } from '../../src/migrations/1789019310000-ListingBillingSubscriptions.js';
import { applyMeetupRsvpColumns } from './support/meetup-rsvp-columns.js';
import { CreateRsvpTables1789003000000 } from '../../src/migrations/1789003000000-CreateRsvpTables.js';
import { CreateEventWaitlistAndCheckIns1789007100000 } from '../../src/migrations/1789007100000-CreateEventWaitlistAndCheckIns.js';
import {
  CreateEventTickets1789007200000,
  TICKET_TEMPLATE_KEYS,
} from '../../src/migrations/1789007200000-CreateEventTickets.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';
import { TicketStore } from '../../src/modules/rsvp/tickets/ticket.store.js';
import { TicketCheckoutService } from '../../src/modules/rsvp/tickets/ticket-checkout.service.js';
import { facts } from '../modules/rsvp/support/rsvp-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const EVENT = 'eeeeeeee-0000-4000-8000-00000000d001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000d000';
const ANA = 'aaaaaaaa-0000-4000-8000-00000000d001';
const BEN = 'aaaaaaaa-0000-4000-8000-00000000d002';
const NOW = new Date('2030-06-01T12:00:00.000Z');
const STARTS = new Date('2030-06-07T19:00:00.000Z');
const DAY = 86_400_000;

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { code?: string }).code ?? '';
    }
    throw error;
  }
}

describe('paid tickets', () => {
  let dataSource: DataSource;
  let store: TicketStore;
  let rsvps: RsvpStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      for (const Migration of [
        CreateConfigAndAdminAudit1789000000000,
        CreateNotificationTables1789000200000,
        CreatePlansAndQuotas1789000700000,
        ListingUserSubscriptions1789019300000,
        CreateCommerceTables1789001900000,
        CreateRsvpTables1789003000000,
        CreateEventWaitlistAndCheckIns1789007100000,
        CreateEventTickets1789007200000,
        // P92a · `partner_id`, `billing_subscriptions.region`, attribution frozen.
        TransactionAttribution1789008500000,
        // TASK-107b · `transactions.brand_id`, which `TransactionRow` declares.
        TransactionBrand1789011610000,
        // TASK-092b · `auto_renew`, which the perpetual CHECK names.
        StoreBilling1789005900000,
        // TASK-092b · `perpetual`, `purchase_transaction_id`, the 3- and 6-month intervals.
        LifetimePlans1789008600000,
        // TASK-092c · `plan_prices`, `price_tests`, the sale's price row and test variant.
        PriceBooks1789008700000,
        OrganizerPlanPricing1789008800000,
        OrganizerSubscriptionQuantity1789008810000,
        ListingBillingSubscriptions1789019310000,
      ]) {
        await new Migration().up(runner);
      }
      // TASK-173/174/175 · the settings columns `RsvpSettingsRow` declares (run 45028008687).
      await applyMeetupRsvpColumns(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    // TRUNCATE is exactly what the transition log refuses, so the suite drops
    // its triggers for its own reset and puts them back.
    await dataSource.query('ALTER TABLE event_ticket_order_transitions DISABLE TRIGGER USER');
    await dataSource.query(
      'TRUNCATE event_ticket_order_transitions, event_ticket_order_lines, event_ticket_orders, ' +
        'event_ticket_payouts, event_ticket_promo_codes, event_ticket_tiers, rsvps, ' +
        'event_rsvp_settings, event_waitlist_entries CASCADE',
    );
    await dataSource.query('ALTER TABLE event_ticket_order_transitions ENABLE TRIGGER USER');
    store = new TicketStore(dataSource);
    rsvps = new RsvpStore(dataSource);
  });

  const openRsvps = (capacity: number) =>
    dataSource.transaction((manager) =>
      rsvps.saveSettings(
        {
          eventId: EVENT,
          capacity,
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

  const addTier = (quantity: number | null, priceMinor = 2_500) =>
    store.insertTier({
      eventId: EVENT,
      name: 'Standard',
      description: null,
      currency: 'GBP',
      priceMinor: String(priceMinor),
      earlyBirdPriceMinor: null,
      earlyBirdUntil: null,
      quantity,
      maxPerOrder: 10,
      salesStartAt: null,
      salesEndAt: null,
      position: 0,
      status: 'on_sale',
      createdBy: ORGANIZER,
    });

  /** The real checkout, on the real store, with the two money ports stubbed. */
  function checkout() {
    const created: string[] = [];
    const service = new TicketCheckoutService(
      store,
      rsvps,
      { abandon: vi.fn(async () => true) } as never,
      { scheduleSettle: vi.fn(async () => true) } as never,
      {
        // `startsAt` is this suite's own, not the fake's: `NOW` here is years
        // past the fixture's start, and the checkout refuses an event that has
        // begun.
        visibleTo: async () =>
          facts({ eventId: EVENT, isPaid: true, currency: 'GBP', startsAt: STARTS }),
      } as never,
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
        record: async () => {
          // A fresh id per call: `transactions` is not truncated between cases,
          // so a counter would collide on the second test.
          const id = randomUUID();
          created.push(id);
          await dataSource.query(
            `INSERT INTO transactions (id, type, amount, fee_amount, tax_amount, currency,
                                       surface, provider, status)
             VALUES ($1, 'ticket', 0, 0, 0, 'GBP', 'event', 'stripe', 'pending')`,
            [id],
          );
          return { id };
        },
        advance: async () => null,
      } as never,
      {
        isConfigured: () => true,
        createPaymentIntent: async () => ({
          id: 'pi_1',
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
      { ticketOrderUpdated: vi.fn(async () => undefined) } as never,
    );
    return service;
  }

  const buy = (service: TicketCheckoutService, userId: string, tierId: string, quantity = 1) =>
    service.checkout(
      { userId, entitlement: { userId, country: 'GB' }, flags: { userId, country: 'GB' } },
      EVENT,
      { lines: [{ tierId, quantity }], promoCode: null },
      NOW,
    );

  it('sells the last ticket exactly once under concurrency', async () => {
    await openRsvps(100);
    const tier = await addTier(1);
    const service = checkout();

    const outcomes = await Promise.allSettled([
      buy(service, ANA, tier.id),
      buy(service, BEN, tier.id),
    ]);

    // The invariant, not the scheduler: however the two interleaved, the tier
    // never sold more than it had.
    const sold = (await store.tierSold(EVENT, NOW)).get(tier.id) ?? 0;
    expect(sold).toBeLessThanOrEqual(1);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.find((outcome) => outcome.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toMatchObject({ reason: 'tier_sold_out' });
  });

  it('holds a place against the event’s capacity, and stops the instant it lapses', async () => {
    await openRsvps(100);
    const tier = await addTier(null);
    const service = checkout();
    await buy(service, ANA, tier.id, 2);

    expect(await rsvps.headcount(EVENT, undefined, undefined, NOW)).toBe(2);
    // The buyer's own hold is left out of their own arithmetic, the way a
    // waitlist offer is.
    expect(await rsvps.headcount(EVENT, undefined, ANA, NOW)).toBe(0);
    // Sixteen minutes on: the hold has lapsed by being read, and nothing has
    // settled the row.
    const later = new Date(NOW.getTime() + 16 * 60_000);
    expect(await rsvps.headcount(EVENT, undefined, undefined, later)).toBe(0);
    expect((await store.tierSold(EVENT, later)).get(tier.id) ?? 0).toBe(0);
  });

  it('refuses a full event even when the tier has tickets left', async () => {
    await openRsvps(1);
    const tier = await addTier(null);
    const service = checkout();
    await buy(service, ANA, tier.id, 1);
    await expect(buy(service, BEN, tier.id, 1)).rejects.toMatchObject({
      reason: 'capacity_reached',
    });
  });

  describe('the migration’s invariants', () => {
    const order = async (patch: Record<string, string>) =>
      sqlState(() =>
        dataSource.query(
          `INSERT INTO event_ticket_orders
             (event_id, buyer_user_id, status, currency, quantity, subtotal_minor,
              discount_minor, service_fee_minor, total_minor, hold_expires_at, paid_at,
              transaction_id)
           VALUES ($1, $2, ${patch['status'] ?? "'pending'"}, 'GBP', 1,
                   ${patch['subtotal'] ?? '1000'}, ${patch['discount'] ?? '0'},
                   ${patch['fee'] ?? '0'}, ${patch['total'] ?? '1000'},
                   ${patch['hold'] ?? 'now()'}, ${patch['paidAt'] ?? 'NULL'}, NULL)`,
          [EVENT, ANA],
        ),
      );

    it('refuses a total that disagrees with its parts', async () => {
      expect(await order({})).toBe('');
      expect(await order({ total: '999' })).toBe('23514');
    });

    it('refuses a pending order with no hold, and a paid one with no transaction', async () => {
      expect(await order({ hold: 'NULL' })).toBe('23514');
      expect(await order({ status: "'paid'", paidAt: 'now()' })).toBe('23514');
    });

    it('refuses a discount bigger than the subtotal', async () => {
      expect(await order({ discount: '2000', total: '-1000' })).toBe('23514');
    });

    it('refuses two lines of one tier on one order', async () => {
      const tier = await addTier(null);
      await dataSource.transaction((manager) =>
        store.insertOrder(
          manager,
          {
            eventId: EVENT,
            buyerUserId: ANA,
            currency: 'GBP',
            region: 'GB',
            quantity: 1,
            subtotalMinor: '2500',
            discountMinor: '0',
            serviceFeeMinor: '0',
            totalMinor: '2500',
            feeExempt: false,
            feeScheduleId: null,
            promoCodeId: null,
            promoCode: null,
            holdExpiresAt: new Date(NOW.getTime() + 60_000),
          },
          [
            {
              tierId: tier.id,
              tierName: tier.name,
              quantity: 1,
              unitPriceMinor: '2500',
              earlyBird: false,
              lineMinor: '2500',
            },
          ],
        ),
      );
      const rows = await dataSource.query<{ id: string }[]>(
        'SELECT id FROM event_ticket_orders LIMIT 1',
      );
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO event_ticket_order_lines
               (order_id, tier_id, tier_name, quantity, unit_price_minor, line_minor)
             VALUES ($1, $2, 'Standard', 1, 2500, 2500)`,
            [rows[0]?.id, tier.id],
          ),
        ),
      ).toBe('23505');
    });

    it('refuses half an early bird, and one dearer than the standard price', async () => {
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO event_ticket_tiers
               (event_id, name, currency, price_minor, early_bird_price_minor)
             VALUES ($1, 'Half a bird', 'GBP', 1000, 500)`,
            [EVENT],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO event_ticket_tiers
               (event_id, name, currency, price_minor, early_bird_price_minor, early_bird_until)
             VALUES ($1, 'Dear bird', 'GBP', 1000, 2000, now())`,
            [EVENT],
          ),
        ),
      ).toBe('23514');
    });

    it('refuses a second code of the same name on one event', async () => {
      const insert = () =>
        dataSource.query(
          `INSERT INTO event_ticket_promo_codes (event_id, code, kind, value)
           VALUES ($1, 'SAVE10', 'pct', 1000)`,
          [EVENT],
        );
      await insert();
      expect(await sqlState(insert)).toBe('23505');
    });

    it('refuses a lower-cased code, so SAVE10 and save10 are one promotion', async () => {
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO event_ticket_promo_codes (event_id, code, kind, value)
             VALUES ($1, 'save10', 'pct', 1000)`,
            [EVENT],
          ),
        ),
      ).toBe('23514');
    });
  });

  describe('the transition log', () => {
    const seedOrder = async () => {
      const tier = await addTier(null);
      return dataSource.transaction(async (manager) => {
        const row = await store.insertOrder(
          manager,
          {
            eventId: EVENT,
            buyerUserId: ANA,
            currency: 'GBP',
            region: 'GB',
            quantity: 1,
            subtotalMinor: '2500',
            discountMinor: '0',
            serviceFeeMinor: '0',
            totalMinor: '2500',
            feeExempt: false,
            feeScheduleId: null,
            promoCodeId: null,
            promoCode: null,
            holdExpiresAt: new Date(NOW.getTime() + 60_000),
          },
          [
            {
              tierId: tier.id,
              tierName: tier.name,
              quantity: 1,
              unitPriceMinor: '2500',
              earlyBird: false,
              lineMinor: '2500',
            },
          ],
        );
        await store.transitionOrder(manager, row, 'cancelled', 'system', ANA, 'hold_lapsed', {
          holdExpiresAt: null,
        });
        return row;
      });
    };

    it('refuses an edit, a delete and a truncate', async () => {
      await seedOrder();
      expect(
        await sqlState(() =>
          dataSource.query("UPDATE event_ticket_order_transitions SET reason = 'edited'"),
        ),
      ).toBe('0A000');
      expect(
        await sqlState(() => dataSource.query('DELETE FROM event_ticket_order_transitions')),
      ).toBe('0A000');
      expect(
        await sqlState(() => dataSource.query('TRUNCATE event_ticket_order_transitions')),
      ).toBe('0A000');
    });

    it('permits the one UPDATE AUTH-6 needs: forgetting who acted', async () => {
      await seedOrder();
      await expect(store.detach(ANA)).resolves.toMatchObject({ orders: 1 });
      const rows = await dataSource.query<{ actor_id: string | null; reason: string }[]>(
        'SELECT actor_id, reason FROM event_ticket_order_transitions',
      );
      expect(rows[0]?.actor_id).toBeNull();
      // What happened is untouched; only who did it is gone.
      expect(rows[0]?.reason).toBe('hold_lapsed');
      const orders = await dataSource.query<{ buyer_user_id: string | null }[]>(
        'SELECT buyer_user_id FROM event_ticket_orders',
      );
      expect(orders[0]?.buyer_user_id).toBeNull();
    });
  });

  it('fills its three templates and goes back down', async () => {
    const enabled = await dataSource.query<{ key: string; enabled: boolean }[]>(
      'SELECT key, enabled FROM notification_templates WHERE key = ANY($1) AND channel = $2',
      [[...TICKET_TEMPLATE_KEYS], 'email'],
    );
    expect(enabled).toHaveLength(TICKET_TEMPLATE_KEYS.length);
    for (const row of enabled) expect(row.enabled, row.key).toBe(true);

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateEventTickets1789007200000().down(runner);
      const tables = await dataSource.query<{ count: string }[]>(
        `SELECT count(*)::text AS count FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name LIKE 'event_ticket%'`,
      );
      expect(tables[0]?.count).toBe('0');
      await new CreateEventTickets1789007200000().up(runner);
    } finally {
      await runner.release();
    }
  });
});
