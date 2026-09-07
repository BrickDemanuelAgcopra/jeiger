/**
 * `WorkerEnvModule` types its `EnvService` against `ApiEnv` while validating
 * `workerEnvSchema`, and that is only sound because the worker's schema is a
 * strict *subset* of the API's.
 *
 * This asserts the subset relation, so a variable added to `workerEnvSchema`
 * alone fails here rather than at runtime in a pod, as
 * `EnvService.getOrThrow('SOMETHING')` throwing on a key the type said existed.
 */

import { apiEnvSchema, workerEnvSchema } from '@jeiger/config';
import { describe, expect, it } from 'vitest';

const apiKeys = new Set(Object.keys(apiEnvSchema.shape));
const workerKeys = Object.keys(workerEnvSchema.shape);

describe('workerEnvSchema', () => {
  it('declares only keys `apiEnvSchema` also declares', () => {
    expect(workerKeys.filter((key) => !apiKeys.has(key))).toEqual([]);
  });

  it('declares the messaging credentials the notification worker sends with', () => {
    for (const key of [
      'TWILIO_ACCOUNT_SID',
      'TWILIO_AUTH_TOKEN',
      'TWILIO_MESSAGING_SERVICE_SID',
      'EMAIL_PROVIDER',
      'EMAIL_FROM_ADDRESS',
      'EMAIL_FROM_NAME',
      'SMTP_URL',
      'SENDGRID_API_KEY',
      'BREVO_API_KEY',
      'NOTIFICATION_UNSUBSCRIBE_SECRET',
    ]) {
      expect(workerKeys, key).toContain(key);
    }
  });

  it('declares the three stores the worker actually opens', () => {
    for (const key of ['DATABASE_URL', 'REDIS_URL', 'CASSANDRA_CONTACT_POINTS']) {
      expect(workerKeys).toContain(key);
    }
  });

  it('declares no OpenSearch or Colyseus variable — a notification worker uses neither', () => {
    // This is why `NotificationWorkerModule` imports the store modules
    // individually rather than `InfraModule`, which would open an OpenSearch
    // client from variables that are not there.
    for (const key of ['OPENSEARCH_URL', 'OPENSEARCH_INDEX_PREFIX', 'COLYSEUS_URL']) {
      expect(workerKeys).not.toContain(key);
    }
  });
});
