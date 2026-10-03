/**
 * The three relay-credential providers join the integration catalogue —
 * TASK-104a (`SOC-3`; feature map §36 "RTC"; ADR-155).
 *
 * `IntegrationsAndWebhooks` built both provider-key CHECKs by interpolating
 * `INTEGRATION_PROVIDER_KEYS`, which a long-lived database never re-reads
 * (P75's lesson, `WidenDriftedCatalogueChecks`). `rtc.turn`, `rtc.cloudflare`
 * and `rtc.twilio` are added to the catalogue here, so both CHECKs are
 * rewritten from it — idempotent for a fresh database, a widening for an old
 * one. No row is seeded: a provider with no row is enabled with no priority,
 * the catalogue's posture.
 *
 * `down()` restores the earlier list and therefore **fails while a row names
 * an RTC provider** — deleting an administrator's row is not a migration's
 * decision.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { INTEGRATION_PROVIDER_KEYS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const ADDED = new Set(['rtc.turn', 'rtc.cloudflare', 'rtc.twilio']);

const TABLES = [
  ['integration_providers', 'integration_providers_provider_key_check'],
  ['integration_errors', 'integration_errors_provider_key_check'],
] as const;

export class RtcIntegrationProviders1789010490000 implements MigrationInterface {
  name = 'RtcIntegrationProviders1789010490000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await this.rewrite(queryRunner, INTEGRATION_PROVIDER_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.rewrite(
      queryRunner,
      INTEGRATION_PROVIDER_KEYS.filter((key) => !ADDED.has(key)),
    );
  }

  private async rewrite(queryRunner: QueryRunner, keys: readonly string[]): Promise<void> {
    for (const [table, constraint] of TABLES) {
      // Sequential: two ALTERs on one connection.
      // eslint-disable-next-line no-await-in-loop
      await queryRunner.query(`ALTER TABLE ${table} DROP CONSTRAINT ${constraint}`);
      // eslint-disable-next-line no-await-in-loop
      await queryRunner.query(
        `ALTER TABLE ${table} ADD CONSTRAINT ${constraint} CHECK (provider_key IN (${list(keys)}))`,
      );
    }
  }
}
