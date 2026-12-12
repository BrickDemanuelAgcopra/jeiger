/**
 * TASK-282 (`EVT-26`): `media_owner_type_check` learns `venue_payment` (a
 * venue's QR Ph image, owned by the business; an organizer's receipt, owned by
 * the venue booking payment). Never public: `media.public_owner_types` is not
 * touched, so every read is a short-lived signed URL. A migration of its own,
 * apart from the payments columns, because the suites that hand-list the
 * restaurant module's migrations build no media table.
 *
 * **Backward-compatible.** A wider CHECK; the release before writes none of
 * these rows.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MEDIA_OWNER_TYPES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenuePaymentMediaOwner1789017930000 implements MigrationInterface {
  name = 'VenuePaymentMediaOwner1789017930000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM media WHERE owner_type = 'venue_payment'`);
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(
        MEDIA_OWNER_TYPES.filter((value) => value !== 'venue_payment'),
      )}))`,
    );
  }
}
