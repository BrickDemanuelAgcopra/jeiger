/**
 * P100b · `NET-1`, `NOT-1` — the `network` broadcast subject (feature map §32
 * "network broadcast", §27 "cross-group messaging"; PRD §12 q690; ADR-136).
 *
 * `organizer_broadcasts_subject_type_check` is re-created from
 * `BROADCAST_SUBJECT_TYPES`, which gains `network` — the P75 rule: a CHECK
 * built from a live catalogue never widens on an older database by itself.
 * Its own file, apart from `1789009500000-NetworkEvents`, so a suite that
 * hand-lists the event migrations never needs the broadcast tables (P86c).
 */

import { BROADCAST_SUBJECT_TYPES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class NetworkBroadcastSubject1789009510000 implements MigrationInterface {
  name = 'NetworkBroadcastSubject1789009510000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP CONSTRAINT organizer_broadcasts_subject_type_check`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts ADD CONSTRAINT organizer_broadcasts_subject_type_check ` +
        `CHECK (subject_type IN (${list(BROADCAST_SUBJECT_TYPES)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Recipient rows cascade with their broadcast.
    await queryRunner.query(`DELETE FROM organizer_broadcasts WHERE subject_type = 'network'`);
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP CONSTRAINT organizer_broadcasts_subject_type_check`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts ADD CONSTRAINT organizer_broadcasts_subject_type_check ` +
        `CHECK (subject_type IN (${list(
          BROADCAST_SUBJECT_TYPES.filter((value) => value !== 'network'),
        )}))`,
    );
  }
}
