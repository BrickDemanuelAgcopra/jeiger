/**
 * The business half of "request closure/**reopen**" — feature map §7
 * (P33 · TASK-033, `BIZ-1`).
 *
 * §7's Business/Organizer column reads "Manage; request closure/reopen" and
 * the Super Admin column reads "approve closure/reopen". P19 built both halves
 * of the *closure* and only the operator's half of the *reopen*:
 * `POST /businesses/:id/closures` requests one, and
 * `HoursService.decideClosure('reopened')` ends one — but nothing let the
 * business ask.
 *
 * ## A timestamp rather than a sixth status, and why
 *
 * The obvious alternative is a `reopen_requested` value in
 * `CLOSURE_REQUEST_STATUSES`. It was rejected because the status answers *is
 * this listing closed right now*, and the hours engine reads it that way:
 * `business_closures_business_status_idx` selects `status = 'approved'` and
 * `computeOpenState` shuts the listing on the strength of it. A closure whose
 * reopening has been *asked for* is still in force — the shop is still shut —
 * so moving it out of `approved` would reopen the listing to the public the
 * moment somebody filled in a form, with no approval in it. That is the same
 * mistake as accepting a `name` in `PATCH /businesses/:id`.
 *
 * So the request is recorded beside the status rather than in it: one nullable
 * `timestamptz` that says when it was asked and by whom, leaving `approved`
 * to keep meaning what the engine needs it to mean. `decideClosure('reopened')`
 * is unchanged and remains the only thing that reopens a listing.
 *
 * Whether it should instead be its own status is a product question rather than
 * a schema one — it changes what the §7 queue is *filtered* by — and PRD §12
 * carries it.
 *
 * ## Two things the database establishes
 *
 * 1. **Only an approved closure can have one.** `CHECK (reopen_requested_at IS
 *    NULL OR status = 'approved')`. Asking to reopen a closure that was never
 *    approved is asking about nothing, and a rejected request that carried a
 *    reopen timestamp would show up in the operator's queue as work.
 * 2. **The queue reads it from an index.** A partial index over the rows that
 *    have one — which is almost none of the table — so "who is waiting to
 *    reopen?" is a small index scan rather than a filter over every closure
 *    the platform has ever recorded.
 *
 * Reversible: `down` drops both, losing only the fact that somebody asked. The
 * closures themselves are untouched, which is the property that matters — a
 * rollback must not reopen or shut a single listing.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddClosureReopenRequests1789002200000 implements MigrationInterface {
  name = 'AddClosureReopenRequests1789002200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE business_closures
        ADD COLUMN reopen_requested_at timestamptz,
        ADD COLUMN reopen_requested_by uuid
    `);

    // Property 1: the request only means something against a closure in force.
    await queryRunner.query(
      `ALTER TABLE business_closures ADD CONSTRAINT business_closures_reopen_status_check
         CHECK (reopen_requested_at IS NULL OR status = 'approved')`,
    );

    // The two columns are one fact, like every other requested/by pair here.
    await queryRunner.query(
      `ALTER TABLE business_closures ADD CONSTRAINT business_closures_reopen_pair_check
         CHECK ((reopen_requested_at IS NULL) = (reopen_requested_by IS NULL))`,
    );

    // Property 2: the operator's queue, over the handful of rows that qualify.
    await queryRunner.query(
      `CREATE INDEX business_closures_reopen_requested_idx
         ON business_closures (reopen_requested_at)
         WHERE reopen_requested_at IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS business_closures_reopen_requested_idx`);
    await queryRunner.query(
      `ALTER TABLE business_closures DROP CONSTRAINT IF EXISTS business_closures_reopen_pair_check`,
    );
    await queryRunner.query(
      `ALTER TABLE business_closures
         DROP CONSTRAINT IF EXISTS business_closures_reopen_status_check`,
    );
    await queryRunner.query(`
      ALTER TABLE business_closures
        DROP COLUMN reopen_requested_by,
        DROP COLUMN reopen_requested_at
    `);
  }
}
