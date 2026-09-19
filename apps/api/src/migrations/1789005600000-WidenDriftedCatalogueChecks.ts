/**
 * Two CHECKs that long-lived databases never widened — P75 · TASK-075.
 *
 * `CreateMediaTables` and `CreateTaxonomyAndCatalogs` build their CHECKs by
 * interpolating a live catalogue (`${list(MEDIA_OWNER_TYPES)}`), which is right
 * for the database they create and wrong for every database created before the
 * catalogue grew: a fresh test database has every value, so every suite passed,
 * while a long-lived one kept the list from its first migration. Found on
 * staging at the Phase 3 gate, where a selfie upload answered 500:
 *
 * - `media_owner_type_check` lacked `conversation` (P24 — chat attachments)
 *   and `verification` (P70 — the selfie): **no attachment could be sent and
 *   nobody could become photo-verified** on such a database;
 * - `catalog_items_catalog_check` lacked `review_liked` and `review_went_wrong`.
 *
 * P64 (`RpsBadgeKeys`) and P12 (the token purposes) did this correctly with a
 * migration of their own; these two were missed. Each is rewritten from its
 * catalogue — idempotent for a fresh database, a widening for an old one — and
 * `test/migrations/check-catalogues.test.ts` now fails the next catalogue
 * change that arrives without such a migration.
 *
 * `down()` restores the earlier lists and therefore **fails while a row uses a
 * value it removes** — deleting those rows is not a migration's decision.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { CONTENT_CATALOGS, MEDIA_OWNER_TYPES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const ADDED_OWNER_TYPES = new Set(['conversation', 'verification']);
const ADDED_CATALOGS = new Set(['review_liked', 'review_went_wrong']);

export class WidenDriftedCatalogueChecks1789005600000 implements MigrationInterface {
  name = 'WidenDriftedCatalogueChecks1789005600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)}))`,
    );
    await queryRunner.query(
      `ALTER TABLE catalog_items DROP CONSTRAINT catalog_items_catalog_check`,
    );
    await queryRunner.query(
      `ALTER TABLE catalog_items ADD CONSTRAINT catalog_items_catalog_check CHECK (catalog IN (${list(CONTENT_CATALOGS)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(
        MEDIA_OWNER_TYPES.filter((value) => !ADDED_OWNER_TYPES.has(value)),
      )}))`,
    );
    await queryRunner.query(
      `ALTER TABLE catalog_items DROP CONSTRAINT catalog_items_catalog_check`,
    );
    await queryRunner.query(
      `ALTER TABLE catalog_items ADD CONSTRAINT catalog_items_catalog_check CHECK (catalog IN (${list(
        CONTENT_CATALOGS.filter((value) => !ADDED_CATALOGS.has(value)),
      )}))`,
    );
  }
}
