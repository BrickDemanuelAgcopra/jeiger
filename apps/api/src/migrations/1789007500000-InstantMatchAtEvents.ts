/**
 * Instant Match at an event — P87c · TASK-087c (`EVT-10`; feature map §11 row
 * 14; ADR-108).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `event_dating_codes` | the single-use dating code one attendee is showing at one event |
 *
 * plus two columns on `matches` recording **how** a match came to exist.
 *
 * ## Six properties the database holds
 *
 * 1. **One live code per person per event**, `UNIQUE (event_id, user_id)`: a
 *    mint replaces whatever that person had (ADR-054's rotation, ADR-103 §6's
 *    restatement of it), which is what makes a screenshot somebody else kept
 *    stop working the moment the owner opens their own code again.
 * 2. **Only the SHA-256 is stored**, `UNIQUE` and shaped by a CHECK, so a
 *    database read yields nothing that scans and a lookup is an index read.
 * 3. **A spent code says who spent it and what it made** —
 *    `(used_at IS NULL) = (used_by IS NULL) = (match_id IS NULL)`. A code that
 *    means "nobody has scanned this yet" must stop saying so the moment
 *    somebody has (P58's rule), and the three columns together are what let a
 *    re-presented code answer the same match instead of a 409.
 * 4. **Nobody scans their own code.** `used_by <> user_id` — a match needs two
 *    different people (`matchPairOf` throws otherwise), and the service
 *    refuses it first; this is the backstop that means no row can exist
 *    claiming otherwise.
 * 5. **Every match says where it came from.** `matches.origin` is
 *    `MATCH_ORIGINS`, written as the plain `col IN (${list(X)})` form so
 *    `test/quality/check-catalogues.test.ts` watches the catalogue (P86a), and
 *    `(origin = 'event_qr') = (origin_event_id IS NOT NULL)` makes "which
 *    event" a fact of the origin rather than a column anybody may fill in.
 *    Existing rows backfill to `mutual_like`, which is what every one of them
 *    is — `MatchService.createFromMutualLike` was the only creation path.
 * 6. **The default goes away again.** It exists to backfill; leaving it would
 *    let a future writer that forgot the column quietly assert a mutual like.
 *
 * ## No foreign keys
 *
 * `event_id`, `user_id`, `used_by` and `origin_event_id` name rows two other
 * modules own, and `modules/dating` may read neither table — the `date_shares`
 * position, and P43's for accounts. A code whose event is gone is answered by
 * the event read that a scan makes anyway (`EVENT_RSVPS.visibleTo`), and the
 * module's own data-rights contributor is what removes an erased account's
 * codes — both the ones it showed and the ones it scanned, the way a `matches`
 * row goes when either party does. `origin_event_id` therefore survives the event it names, which is
 * the point: two people who met at a festival still met there after it is
 * deleted.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MATCH_ORIGINS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class InstantMatchAtEvents1789007500000 implements MigrationInterface {
  name = 'InstantMatchAtEvents1789007500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE event_dating_codes (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id    uuid        NOT NULL,
        user_id     uuid        NOT NULL,
        token_hash  text        NOT NULL,
        issued_at   timestamptz NOT NULL DEFAULT now(),
        used_at     timestamptz,
        used_by     uuid,
        match_id    uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_dating_codes_owner_key UNIQUE (event_id, user_id),
        CONSTRAINT event_dating_codes_token_key UNIQUE (token_hash),
        CONSTRAINT event_dating_codes_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
        CONSTRAINT event_dating_codes_spent_check
          CHECK ((used_at IS NULL) = (used_by IS NULL) AND (used_at IS NULL) = (match_id IS NULL)),
        CONSTRAINT event_dating_codes_not_self_check
          CHECK (used_by IS NULL OR used_by <> user_id)
      )
    `);
    await queryRunner.query(
      `COMMENT ON COLUMN event_dating_codes.token_hash IS ` +
        `'ADR-054: sha256(code) only. The code itself is handed over once and never stored.'`,
    );
    // A person's own codes, for the erasure sweep and "where have I shown one".
    await queryRunner.query(
      `CREATE INDEX event_dating_codes_user_idx ON event_dating_codes (user_id, issued_at DESC)`,
    );
    // Who spent a code, for the same erasure and for a scan's own history.
    await queryRunner.query(
      `CREATE INDEX event_dating_codes_used_by_idx ON event_dating_codes (used_by) ` +
        `WHERE used_by IS NOT NULL`,
    );

    await queryRunner.query(`
      ALTER TABLE matches
        ADD COLUMN origin          text NOT NULL DEFAULT 'mutual_like',
        ADD COLUMN origin_event_id uuid
    `);
    await queryRunner.query(`
      ALTER TABLE matches
        ADD CONSTRAINT matches_origin_check CHECK (origin IN (${list(MATCH_ORIGINS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE matches
        ADD CONSTRAINT matches_origin_event_check
          CHECK ((origin = 'event_qr') = (origin_event_id IS NOT NULL))
    `);
    await queryRunner.query(`ALTER TABLE matches ALTER COLUMN origin DROP DEFAULT`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE matches DROP CONSTRAINT IF EXISTS matches_origin_event_check`,
    );
    await queryRunner.query(`ALTER TABLE matches DROP CONSTRAINT IF EXISTS matches_origin_check`);
    await queryRunner.query(
      `ALTER TABLE matches DROP COLUMN IF EXISTS origin_event_id, DROP COLUMN IF EXISTS origin`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS event_dating_codes`);
  }
}
