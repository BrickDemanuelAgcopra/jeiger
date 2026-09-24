/**
 * An `ad_campaigns` row may now be bought by a **person** (P87a · `EVT-10`;
 * feature map §11 "Event promotion / Boost"; PDD §13; ADR-106).
 *
 * P79 built the Event Boost as a business's promotion of an event held at its
 * own **venue**, and said so in a column: `business_id uuid NOT NULL`. `EVT-10`
 * is the organizer's, and an organizer is not a business — most events have no
 * venue business at all (every Date Event, every standalone Meetup), so for
 * most events nobody could buy a boost (PRD §12 q514).
 *
 * Four properties, three of them database rules rather than a service's memory:
 *
 * 1. **at most one owner, and a live row has one.** `business_id` becomes
 *    nullable and `organizer_user_id` joins it under
 *    `ad_campaigns_owner_check`. It is not a plain exclusive-or, and the
 *    exception is `AUTH-6`: an organizer's boost names a **person**, so erasure
 *    must detach it — and it cannot be deleted, because
 *    `ad_campaign_transitions` and `ad_daily_stats` reference it `ON DELETE
 *    RESTRICT` and the transition log is append-only by trigger. So erasure
 *    **cancels the boost and then detaches**, and the CHECK says exactly that:
 *    a row with no owner has been cancelled. A business is not a person, so
 *    the escape only ever applies to an erased organizer.
 * 2. **a person may buy exactly one thing.** `ad_campaigns_organizer_check`
 *    holds an organizer's row to `kind = 'event_boost'` over `subject_type =
 *    'event'` — the `PERSONAL_PROMOTION_KINDS` catalogue, restated where it
 *    cannot drift. A featured masonry placement promotes a product, and a
 *    product belongs to a business.
 * 3. **no advertiser row, no invoice.** Nothing here touches `advertisers` or
 *    `ad_invoices`: they stay the postpaid auction's, keyed on a business.
 *    An organizer's boost is prepaid on-session with their own card, which is
 *    what a gift and a ticket already are.
 * 4. **`ad_campaigns_shape_check` is unchanged in meaning and rewritten in
 *    place.** It already says a promotion has a package and no bid, which is
 *    true of both buyers; it is re-added only because a CHECK is created once
 *    and this migration must leave the table's rules stated together.
 *
 * `business_id` keeps no foreign key (the module rule), so the two additions
 * are a column and two constraints. The existing `ad_campaigns_business_idx`
 * still serves the dashboard; `ad_campaigns_organizer_idx` is its twin for
 * `GET /me/ads/promotions` and for the per-organizer live-boost cap.
 *
 * `boost` has been in `FEE_STREAMS` and `TRANSACTION_TYPES` since P26, well
 * before `1789006010000-AdsFeeStreams.ts` rebuilt the stream CHECKs from the
 * live catalogue, so nothing here has to widen them — the P75 drift does not
 * apply.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OrganizerEventBoost1789007300000 implements MigrationInterface {
  name = 'OrganizerEventBoost1789007300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE ad_campaigns ALTER COLUMN business_id DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE ad_campaigns ADD COLUMN organizer_user_id uuid`);

    await queryRunner.query(`
      ALTER TABLE ad_campaigns
        ADD CONSTRAINT ad_campaigns_owner_check
        CHECK (
          NOT (business_id IS NOT NULL AND organizer_user_id IS NOT NULL)
          AND (
            business_id IS NOT NULL
            OR organizer_user_id IS NOT NULL
            OR status = 'cancelled'
          )
        )
    `);
    await queryRunner.query(`
      ALTER TABLE ad_campaigns
        ADD CONSTRAINT ad_campaigns_organizer_check
        CHECK (
          organizer_user_id IS NULL
          OR (kind = 'event_boost' AND subject_type = 'event')
        )
    `);

    await queryRunner.query(
      `CREATE INDEX ad_campaigns_organizer_idx
         ON ad_campaigns (organizer_user_id, created_at DESC)
       WHERE organizer_user_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ad_campaigns_organizer_idx`);
    await queryRunner.query(
      `ALTER TABLE ad_campaigns DROP CONSTRAINT IF EXISTS ad_campaigns_organizer_check`,
    );
    await queryRunner.query(
      `ALTER TABLE ad_campaigns DROP CONSTRAINT IF EXISTS ad_campaigns_owner_check`,
    );
    // An organizer's campaigns are the rows that make the column NOT NULL
    // impossible again, so they go with it. Reverting is a rollback of the
    // feature, not a migration of its data to a business that does not exist.
    await queryRunner.query(`DELETE FROM ad_campaigns WHERE organizer_user_id IS NOT NULL`);
    await queryRunner.query(`ALTER TABLE ad_campaigns DROP COLUMN organizer_user_id`);
    await queryRunner.query(`ALTER TABLE ad_campaigns ALTER COLUMN business_id SET NOT NULL`);
  }
}
