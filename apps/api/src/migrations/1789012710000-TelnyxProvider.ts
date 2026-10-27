/**
 * Telnyx replaces Twilio — TASK-111 (`AUTH-1`, `NOT-1`, `RST-2`, `AIP-1`;
 * ADR-175, PRD §12 q1221).
 *
 * **The provider-key CHECKs.** `IntegrationsAndWebhooks` built both by
 * interpolating `INTEGRATION_PROVIDER_KEYS`, which a long-lived database never
 * re-reads (`RtcIntegrationProviders`' lesson). The catalogue swapped
 * `sms.twilio` for `sms.telnyx`, so both CHECKs are rewritten from it **plus**
 * the retired `sms.twilio`: a row an administrator saved stays valid, and the
 * release before this one — which still writes `sms.twilio` — keeps working
 * after a `helm rollback` (which runs no migration). `down()` restores the
 * earlier list and therefore fails while a row names `sms.telnyx`, as
 * `RtcIntegrationProviders`' does: deleting an administrator's row is not a
 * migration's decision.
 *
 * **The two seeded receptionist rows.** `insertConfigDefaults` writes with
 * `ON CONFLICT DO NOTHING`, so a database seeded before TASK-111 keeps
 * `receptionist.telephony_providers = ['twilio']` — no adapter answers to it
 * any more, so no number could be bought — and the Twilio-keyed
 * `receptionist.voices`. Each is moved only where it is still exactly the old
 * default, in the `global` scope, never edited (`updated_by IS NULL`): the
 * `EmailProviderOrderSmtpFirst` rule. Both new values parse under the release
 * before this one (a provider key is any `[a-z][a-z0-9_]` word), and the config
 * cache heals within its TTL.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { INTEGRATION_PROVIDER_KEYS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const ADDED = 'sms.telnyx';
const RETIRED = 'sms.twilio';

const TABLES = [
  ['integration_providers', 'integration_providers_provider_key_check'],
  ['integration_errors', 'integration_errors_provider_key_check'],
] as const;

const PROVIDERS_BEFORE = JSON.stringify(['twilio']);
const PROVIDERS_AFTER = JSON.stringify(['telnyx']);

const VOICES_BEFORE = JSON.stringify([
  {
    key: 'warm',
    label: 'Warm',
    voices: {
      'en-US': { twilio: 'Polly.Joanna-Neural' },
      'es-US': { twilio: 'Polly.Lupe-Neural' },
    },
  },
  {
    key: 'calm',
    label: 'Calm',
    voices: {
      'en-US': { twilio: 'Polly.Matthew-Neural' },
      'es-US': { twilio: 'Polly.Pedro-Neural' },
    },
  },
]);
const VOICES_AFTER = JSON.stringify([
  {
    key: 'warm',
    label: 'Warm',
    voices: {
      'en-US': { telnyx: 'Telnyx.Ultra.Clara' },
      'es-US': { telnyx: 'Polly.Lupe-Neural' },
    },
  },
  {
    key: 'calm',
    label: 'Calm',
    voices: {
      'en-US': { telnyx: 'Telnyx.Ultra.Asher' },
      'es-US': { telnyx: 'Polly.Pedro-Neural' },
    },
  },
]);

export class TelnyxProvider1789012710000 implements MigrationInterface {
  name = 'TelnyxProvider1789012710000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await rewriteChecks(queryRunner, [...new Set([...INTEGRATION_PROVIDER_KEYS, RETIRED])]);
    await move(queryRunner, 'receptionist.telephony_providers', PROVIDERS_BEFORE, PROVIDERS_AFTER);
    await move(queryRunner, 'receptionist.voices', VOICES_BEFORE, VOICES_AFTER);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The CHECKs first: a row naming Telnyx refuses the revert before anything moved.
    await rewriteChecks(queryRunner, [
      ...new Set([...INTEGRATION_PROVIDER_KEYS.filter((key) => key !== ADDED), RETIRED]),
    ]);
    await move(queryRunner, 'receptionist.voices', VOICES_AFTER, VOICES_BEFORE);
    await move(queryRunner, 'receptionist.telephony_providers', PROVIDERS_AFTER, PROVIDERS_BEFORE);
  }
}

async function rewriteChecks(queryRunner: QueryRunner, keys: readonly string[]): Promise<void> {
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

async function move(
  queryRunner: QueryRunner,
  key: string,
  from: string,
  to: string,
): Promise<void> {
  await queryRunner.query(
    `UPDATE config
        SET value_json = $3::jsonb, updated_at = now()
      WHERE key = $1
        AND scope = 'global'
        AND updated_by IS NULL
        AND value_json = $2::jsonb`,
    [key, from, to],
  );
}
