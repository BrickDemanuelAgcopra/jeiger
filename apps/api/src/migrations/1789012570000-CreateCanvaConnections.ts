/**
 * TASK-177 · `EVT-18`: Design with Canva (PRD §12 q1269, q1286; PDD §8.13).
 *
 * The invariants, each something the database holds:
 *
 *  1. One Canva connection per account; its tokens are `CREDENTIAL_VAULT`
 *     envelopes (`bytea`), never text, and its status is a `${list(X)}` CHECK
 *     (`check-catalogues.test.ts` watches it).
 *  2. One design per (account, event): opening Canva again reopens it.
 *
 * `user_id` and `event_id` name `users` and `events` without a foreign key,
 * as the other account-owned content tables do; erasure deletes the rows.
 * Purely additive.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { CANVA_CONNECTION_STATUSES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateCanvaConnections1789012570000 implements MigrationInterface {
  name = 'CreateCanvaConnections1789012570000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE canva_connections (
        id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id                 uuid        NOT NULL UNIQUE,
        access_token_encrypted  bytea       NOT NULL,
        refresh_token_encrypted bytea       NOT NULL,
        access_expires_at       timestamptz NOT NULL,
        scopes                  text[]      NOT NULL DEFAULT '{}',
        status                  text        NOT NULL DEFAULT 'connected',
        last_error              text        NULL,
        created_at              timestamptz NOT NULL DEFAULT now(),
        updated_at              timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT canva_connections_status_check
          CHECK (status IN (${list(CANVA_CONNECTION_STATUSES)}))
      )
    `);
    await queryRunner.query(
      `COMMENT ON COLUMN canva_connections.access_token_encrypted IS ` +
        `'CREDENTIAL_VAULT envelope (canva_connections.access_token); never logged'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN canva_connections.refresh_token_encrypted IS ` +
        `'CREDENTIAL_VAULT envelope (canva_connections.refresh_token); single use, rotated under the row lock'`,
    );
    await queryRunner.query(`
      CREATE TABLE canva_designs (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id         uuid        NOT NULL,
        event_id        uuid        NOT NULL,
        canva_design_id text        NOT NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        imported_at     timestamptz NULL,
        CONSTRAINT canva_designs_user_event_key UNIQUE (user_id, event_id),
        CONSTRAINT canva_designs_design_id_check
          CHECK (canva_design_id ~ '^[A-Za-z0-9_-]{1,64}$')
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS canva_designs`);
    await queryRunner.query(`DROP TABLE IF EXISTS canva_connections`);
  }
}
