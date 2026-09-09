/**
 * `media` and `media_reports` — the pipeline's two tables (`MED-1`, P17).
 *
 * Five properties the database establishes, each because the application could
 * not be trusted to on its own:
 *
 * 1. **A gallery has one item per position.**
 *    `UNIQUE (owner_type, owner_id, position)` is what makes "the owner's
 *    arrangement" a fact rather than a hope. It is also what forces the reorder
 *    to move everything to a negative range before writing the new indices —
 *    two items swapping would otherwise collide mid-statement. The alternative,
 *    a deferrable constraint, would give up the protection for the rest of the
 *    transaction; the two-pass write keeps it.
 *
 * 2. **`position` is never negative** — except transiently inside that reorder.
 *    So there is deliberately **no** `CHECK (position >= 0)` here: it would
 *    reject the first half of the only correct way to reorder.
 *
 * 3. **The three closed vocabularies are CHECKs**, written from the contracts
 *    constants so the table and `packages/contracts` cannot drift. A row that
 *    reached this table another way still cannot claim a status the pipeline
 *    has no branch for.
 *
 * 4. **An approved item is the only kind that may be published.**
 *    `CHECK (NOT published OR status = 'approved')` — the whole public/private
 *    story in one line. Every path in `MediaService` maintains it; this makes
 *    it true of the table.
 *
 * 5. **One person reports one item once.** `UNIQUE (media_id, reporter_id)`,
 *    with the report cascading when its media goes: a report of a deleted photo
 *    is a queue item nobody can act on.
 *
 * **No foreign key to `users`, on either table.** `uploaded_by`, `owner_id` and
 * `reporter_id` are all user ids, and a `REFERENCES users` would make an
 * erasure's deletion order the database's decision rather than
 * `ErasureService`'s — which deletes PostgreSQL *last*, deliberately, so a
 * failure leaves an account that is still findable. `profiles` takes the same
 * position for the same reason.
 *
 * Nothing is seeded. There is no media until somebody uploads some.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  BEFORE_AFTER_ROLES,
  MEDIA_KINDS,
  MEDIA_OWNER_TYPES,
  MEDIA_STATUSES,
} from '@jeiger/contracts';

/** `'image', 'video'` — written from the catalogue so the two cannot drift. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateMediaTables1789001000000 implements MigrationInterface {
  name = 'CreateMediaTables1789001000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE media (
        id               uuid        NOT NULL DEFAULT gen_random_uuid(),
        owner_type       text        NOT NULL,
        owner_id         uuid        NOT NULL,
        kind             text        NOT NULL,
        status           text        NOT NULL DEFAULT 'pending',
        variants_json    jsonb       NOT NULL DEFAULT '{}'::jsonb,
        caption          text,
        label            text,
        before_after     text,
        position         integer     NOT NULL DEFAULT 0,
        moderation_json  jsonb,
        original_key     text        NOT NULL,
        original_mime    text        NOT NULL,
        content_hash     text        NOT NULL,
        byte_size        bigint      NOT NULL,
        width            integer,
        height           integer,
        duration_seconds integer,
        view_count       bigint      NOT NULL DEFAULT 0,
        published        boolean     NOT NULL DEFAULT false,
        uploaded_by      uuid        NOT NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT media_pkey PRIMARY KEY (id),
        CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)})),
        CONSTRAINT media_kind_check CHECK (kind IN (${list(MEDIA_KINDS)})),
        CONSTRAINT media_status_check CHECK (status IN (${list(MEDIA_STATUSES)})),
        CONSTRAINT media_before_after_check
          CHECK (before_after IS NULL OR before_after IN (${list(BEFORE_AFTER_ROLES)})),
        CONSTRAINT media_byte_size_check CHECK (byte_size > 0),
        CONSTRAINT media_view_count_check CHECK (view_count >= 0),
        -- Property 4: only an approved item may be on the CDN.
        CONSTRAINT media_published_check CHECK (NOT published OR status = 'approved')
      )
    `);

    // Property 1. See the header for why the reorder writes negatives first.
    await queryRunner.query(`
      CREATE UNIQUE INDEX media_owner_position_key ON media (owner_type, owner_id, position)
    `);

    // The gallery read.
    await queryRunner.query(`
      CREATE INDEX media_owner_position_idx
        ON media (owner_type, owner_id, status, position)
    `);
    // The moderation console: oldest waiting first.
    await queryRunner.query(`CREATE INDEX media_status_created_idx ON media (status, created_at)`);
    // `hash.previously_rejected`, which runs on every single upload.
    await queryRunner.query(`
      CREATE INDEX media_rejected_hash_idx ON media (content_hash) WHERE status = 'rejected'
    `);
    // The erasure and export sweeps.
    await queryRunner.query(`CREATE INDEX media_uploaded_by_idx ON media (uploaded_by)`);
    // Feature map §17's popular photos, over the configured window.
    await queryRunner.query(`
      CREATE INDEX media_popular_idx
        ON media (owner_type, owner_id, created_at DESC, view_count DESC)
        WHERE status = 'approved'
    `);

    await queryRunner.query(`
      CREATE TABLE media_reports (
        id          uuid        NOT NULL DEFAULT gen_random_uuid(),
        media_id    uuid        NOT NULL,
        reporter_id uuid        NOT NULL,
        reason      text        NOT NULL,
        detail      text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT media_reports_pkey PRIMARY KEY (id),
        CONSTRAINT media_reports_media_fkey FOREIGN KEY (media_id)
          REFERENCES media (id) ON DELETE CASCADE,
        CONSTRAINT media_reports_reason_check CHECK (reason ~ '^[a-z0-9][a-z0-9_]*$')
      )
    `);

    // Property 5.
    await queryRunner.query(`
      CREATE UNIQUE INDEX media_reports_media_reporter_key
        ON media_reports (media_id, reporter_id)
    `);
    await queryRunner.query(`CREATE INDEX media_reports_created_idx ON media_reports (created_at)`);
    // "Everything this person reported" — the erasure sweep.
    await queryRunner.query(
      `CREATE INDEX media_reports_reporter_idx ON media_reports (reporter_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // `media_reports` first: it references `media`.
    await queryRunner.query(`DROP TABLE IF EXISTS media_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS media`);
  }
}
