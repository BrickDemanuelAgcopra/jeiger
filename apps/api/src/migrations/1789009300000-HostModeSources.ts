/**
 * Host mode's rows say where they came from (P99b · `AIP-1`, `RST-1`, `RST-3`;
 * feature map §23 row 2; ADR-134):
 *
 * - `reservations.source` and `waitlist_parties.source` learn `phone` — the AI
 *   receptionist booked the table or added the party on a call, on the
 *   caller's number;
 * - `restaurant_order_referrals.surface` learns `phone` — the receptionist
 *   texted the caller an ordering link. The ledger records such an order as
 *   `system` (`ledgerSurfaceOfReferral`), so `transactions` is untouched.
 *
 * The P75 rule: a CHECK built from `${list(X)}` never widens on a database
 * created earlier, so each catalogue change drops and re-adds the constraint.
 */

import { ORDER_REFERRAL_SURFACES, RESERVATION_SOURCES, WAITLIST_SOURCES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');
const without = (values: readonly string[]) => values.filter((value) => value !== 'phone');

async function writeChecks(
  queryRunner: QueryRunner,
  sets: {
    readonly reservations: readonly string[];
    readonly waitlist: readonly string[];
    readonly referrals: readonly string[];
  },
): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE reservations
      DROP CONSTRAINT reservations_source_check,
      ADD CONSTRAINT reservations_source_check CHECK (source IN (${list(sets.reservations)}))
  `);
  await queryRunner.query(`
    ALTER TABLE waitlist_parties
      DROP CONSTRAINT waitlist_parties_source_check,
      ADD CONSTRAINT waitlist_parties_source_check CHECK (source IN (${list(sets.waitlist)}))
  `);
  await queryRunner.query(`
    ALTER TABLE restaurant_order_referrals
      DROP CONSTRAINT restaurant_order_referrals_surface_check,
      ADD CONSTRAINT restaurant_order_referrals_surface_check
        CHECK (surface IN (${list(sets.referrals)}))
  `);
}

export class HostModeSources1789009300000 implements MigrationInterface {
  name = 'HostModeSources1789009300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, {
      reservations: RESERVATION_SOURCES,
      waitlist: WAITLIST_SOURCES,
      referrals: ORDER_REFERRAL_SURFACES,
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // A booking and a party are real and stay. Before Host mode a booking
    // taken by phone was the front of house's (`hostCreate`: "a booking taken
    // by phone or at the door"), so that is what they become. A referral is
    // referenced by the orders it earned; it keeps its row as a listing tap.
    await queryRunner.query(`UPDATE reservations SET source = 'host' WHERE source = 'phone'`);
    await queryRunner.query(`UPDATE waitlist_parties SET source = 'host' WHERE source = 'phone'`);
    await queryRunner.query(
      `UPDATE restaurant_order_referrals SET surface = 'business_page' WHERE surface = 'phone'`,
    );
    await queryRunner.query(
      `UPDATE restaurant_orders SET surface = 'business_page' WHERE surface = 'phone'`,
    );
    await writeChecks(queryRunner, {
      reservations: without(RESERVATION_SOURCES),
      waitlist: without(WAITLIST_SOURCES),
      referrals: without(ORDER_REFERRAL_SURFACES),
    });
  }
}
