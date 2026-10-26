import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  ENV_SCHEMAS,
  adminEnvSchema,
  businessEnvSchema,
  consumerEnvSchema,
  apiEnvSchema,
  expoPublicEnv,
  gameEnvSchema,
  mobileEnvSchema,
  nextPublicEnv,
  webEnvSchema,
} from '../src/env.schema.js';
import { EnvValidationError, parseEnv } from '../src/env.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Parse a .env file the way a loader would: KEY=value, `#` comments ignored. */
function readEnvExample(relativePath: string): Record<string, string> {
  const contents = readFileSync(join(repoRoot, relativePath), 'utf8');
  const values: Record<string, string> = {};
  for (const line of contents.split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match?.[1]) values[match[1]] = match[2] ?? '';
  }
  return values;
}

const keysOf = (schema: z.ZodObject) => Object.keys(schema.shape);

/** Keys the schema will reject when absent. */
function requiredKeysOf(schema: z.ZodObject): string[] {
  return Object.entries(schema.shape)
    .filter(([, field]) => !field.safeParse(undefined).success)
    .map(([key]) => key);
}

describe('parseEnv', () => {
  const example = readEnvExample('apps/api/.env.example');

  it('accepts the checked-in apps/api example', () => {
    expect(() => parseEnv(apiEnvSchema, example)).not.toThrow();
  });

  it('coerces the values a service would otherwise re-parse by hand', () => {
    const env = parseEnv(apiEnvSchema, example);
    expect(env.PORT).toBe(3001);
    expect(env.DATABASE_POOL_MAX).toBe(20);
    expect(env.CORS_ALLOWED_ORIGINS).toEqual([
      'http://localhost:3000',
      'http://localhost:3002',
      'http://localhost:3003',
    ]);
    expect(env.CASSANDRA_CONTACT_POINTS).toEqual(['127.0.0.1']);
    expect(env.S3_FORCE_PATH_STYLE).toBe(true);
    expect(env.OPENSEARCH_TLS_REJECT_UNAUTHORIZED).toBe(false);
  });

  it('fails fast on a missing key, naming it', () => {
    const { DATABASE_URL: _removed, ...withoutDatabaseUrl } = example;

    expect(() => parseEnv(apiEnvSchema, withoutDatabaseUrl)).toThrow(EnvValidationError);
    try {
      parseEnv(apiEnvSchema, withoutDatabaseUrl);
      expect.unreachable('parseEnv should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const failure = error as EnvValidationError;
      expect(failure.missing).toEqual(['DATABASE_URL']);
      expect(failure.invalid).toEqual([]);
      expect(failure.message).toContain('DATABASE_URL');
    }
  });

  it('reports every missing key at once, not one per restart', () => {
    const { DATABASE_URL: _a, REDIS_URL: _b, STRIPE_SECRET_KEY: _c, ...stripped } = example;

    try {
      parseEnv(apiEnvSchema, stripped);
      expect.unreachable('parseEnv should have thrown');
    } catch (error) {
      expect((error as EnvValidationError).missing).toEqual([
        'DATABASE_URL',
        'REDIS_URL',
        'STRIPE_SECRET_KEY',
      ]);
    }
  });

  it('separates a present-but-wrong key from an absent one', () => {
    try {
      parseEnv(apiEnvSchema, { ...example, OTEL_EXPORTER_OTLP_ENDPOINT: 'not-a-url' });
      expect.unreachable('parseEnv should have thrown');
    } catch (error) {
      const failure = error as EnvValidationError;
      expect(failure.invalid).toEqual(['OTEL_EXPORTER_OTLP_ENDPOINT']);
      expect(failure.missing).toEqual([]);
    }
  });

  it('never puts a secret value in the error message', () => {
    // A wrong EMAIL_PROVIDER fails the whole parse while every secret is set.
    try {
      parseEnv(apiEnvSchema, { ...example, EMAIL_PROVIDER: 'carrier-pigeon' });
      expect.unreachable('parseEnv should have thrown');
    } catch (error) {
      const message = (error as Error).message;
      for (const key of [
        'STRIPE_SECRET_KEY',
        'CASSANDRA_PASSWORD',
        'S3_SECRET_ACCESS_KEY',
        'ANTHROPIC_API_KEY',
      ]) {
        const value = example[key];
        expect(value, `${key} should be set in the example`).toBeTruthy();
        expect(message).not.toContain(value);
      }
    }
  });

  it('drops variables the schema does not declare', () => {
    const env = parseEnv(apiEnvSchema, { ...example, AWS_SECRET_ACCESS_KEY: 'leaked' });
    expect(env).not.toHaveProperty('AWS_SECRET_ACCESS_KEY');
  });
});

describe('.env.example files', () => {
  const cases: ReadonlyArray<readonly [string, z.ZodObject]> = [
    ['apps/api/.env.example', apiEnvSchema],
    ['apps/game/.env.example', gameEnvSchema],
    ['apps/web/.env.example', webEnvSchema],
    // Not `webEnvSchema` either: the dashboard adds the Stripe publishable
    // key, because it is the only surface rendering Elements today (P33).
    ['apps/business/.env.example', businessEnvSchema],
    // Not `webEnvSchema`: the console has its own, which is the consumer
    // schema plus `ADMIN_IP_ALLOWLIST` and minus the three public values it has
    // no use for. P31.
    ['apps/admin/.env.example', adminEnvSchema],
    ['apps/mobile/.env.example', mobileEnvSchema],
  ];

  it.each(cases)('%s sets every key its schema requires', (path, schema) => {
    const example = readEnvExample(path);
    const missing = requiredKeysOf(schema).filter((key) => example[key] === undefined);
    expect(missing).toEqual([]);
  });

  it.each(cases)('%s declares nothing the schema does not know', (path, schema) => {
    const example = readEnvExample(path);
    const known = new Set(keysOf(schema));
    expect(Object.keys(example).filter((key) => !known.has(key))).toEqual([]);
  });

  it.each(cases)('%s parses cleanly', (path, schema) => {
    expect(() => parseEnv(schema, readEnvExample(path))).not.toThrow();
  });
});

describe('client bundles carry nothing secret', () => {
  it('every browser-exposed key is prefixed', () => {
    expect(Object.keys(nextPublicEnv).filter((key) => !key.startsWith('NEXT_PUBLIC_'))).toEqual([]);
    expect(Object.keys(expoPublicEnv).filter((key) => !key.startsWith('EXPO_PUBLIC_'))).toEqual([]);
  });

  it('the mobile bundle declares public values only', () => {
    expect(keysOf(mobileEnvSchema).filter((key) => key !== 'NODE_ENV')).toEqual(
      Object.keys(expoPublicEnv),
    );
  });

  it('the CAPTCHA widget is off unless a deployment names one', () => {
    /*
     * P28. The provider defaults to `none` and the site key is optional, so a
     * deployment that has not chosen renders no widget rather than a broken
     * one — and, critically, the *secret* half (`CAPTCHA_SECRET_KEY`) stays in
     * `apiEnvSchema` where a browser can never see it.
     */
    const parsed = webEnvSchema.parse(readEnvExample('apps/web/.env.example'));
    expect(parsed.NEXT_PUBLIC_CAPTCHA_PROVIDER).toBe('none');
    expect(parsed.NEXT_PUBLIC_CAPTCHA_SITE_KEY).toBeUndefined();
    expect(keysOf(webEnvSchema)).not.toContain('CAPTCHA_SECRET_KEY');
  });

  it('no web or mobile schema reaches a data store or a payment provider', () => {
    const forbidden = /^(DATABASE_|CASSANDRA_|REDIS_|OPENSEARCH_|S3_|STRIPE_|TELNYX_|JWT_|PII_)/;
    for (const schema of [webEnvSchema, businessEnvSchema, adminEnvSchema, mobileEnvSchema]) {
      expect(keysOf(schema).filter((key) => forbidden.test(key))).toEqual([]);
    }
  });
});

describe('SMS and voice keys (TASK-111)', () => {
  // TASK-111 (ADR-175): SMS and voice are optional, so the three deployables
  // that carry them boot with neither vendor's keys set.
  it.each(['api-core', 'api-worker', 'notification-worker'] as const)(
    '%s boots with no TWILIO_* and no TELNYX_*',
    (deployable) => {
      const example = readEnvExample('apps/api/.env.example');
      const bare: Record<string, string> = Object.fromEntries(
        Object.entries(example).filter(([key]) => !/^(TWILIO|TELNYX)_/u.test(key)),
      );
      const schema = ENV_SCHEMAS[deployable];
      expect(keysOf(schema).filter((key) => key.startsWith('TWILIO_'))).toEqual([]);
      expect(requiredKeysOf(schema).filter((key) => key.startsWith('TELNYX_'))).toEqual([]);
      const env = parseEnv(schema, bare);
      expect(Object.keys(env).filter((key) => key.startsWith('TELNYX_'))).toEqual([]);
    },
  );

  it('refuses a Telnyx public key that is not 32 bytes of base64', () => {
    const example = readEnvExample('apps/api/.env.example');
    for (const value of ['not-a-key', 'AAAA', 'A'.repeat(44)]) {
      expect(() => parseEnv(apiEnvSchema, { ...example, TELNYX_PUBLIC_KEY: value })).toThrow(
        EnvValidationError,
      );
    }
    const key = `${'A'.repeat(43)}=`;
    expect(parseEnv(apiEnvSchema, { ...example, TELNYX_PUBLIC_KEY: key }).TELNYX_PUBLIC_KEY).toBe(
      key,
    );
  });
});

describe('adminEnvSchema', () => {
  it('carries the allow-list, and carries it server-side', () => {
    /*
     * P31. `ADMIN_IP_ALLOWLIST` is the operator's office ranges; a
     * `NEXT_PUBLIC_` version of it would publish them to every visitor, so the
     * absence of the prefix is the whole security property and is asserted
     * rather than assumed.
     */
    expect(keysOf(adminEnvSchema)).toContain('ADMIN_IP_ALLOWLIST');
    expect(keysOf(adminEnvSchema)).not.toContain('NEXT_PUBLIC_ADMIN_IP_ALLOWLIST');
  });

  it('is optional, because empty must mean no restriction', () => {
    // A deployment that has not configured one must not lock itself out, and an
    // allow-list that silently matched nothing would do exactly that.
    expect(requiredKeysOf(adminEnvSchema)).not.toContain('ADMIN_IP_ALLOWLIST');
  });

  it('drops the two public values the console has no use for', () => {
    // It opens no game socket and draws no map. Requiring them would make a
    // deployment supply URLs nobody reads.
    for (const key of ['NEXT_PUBLIC_COLYSEUS_URL', 'NEXT_PUBLIC_MAPS_PUBLIC_KEY']) {
      expect(keysOf(webEnvSchema), `${key} should still be in the consumer schema`).toContain(key);
      expect(keysOf(adminEnvSchema)).not.toContain(key);
    }
  });

  it('takes the CDN as optional, for the image origin its CSP admits (q447)', () => {
    // Required in the consumer schema; optional here, because unset means the
    // console loads no remote image rather than a deployment that cannot boot.
    const shape = adminEnvSchema.shape.NEXT_PUBLIC_CDN_URL;
    expect(shape.safeParse(undefined).success).toBe(true);
    expect(shape.safeParse('https://cdn.jeiger.com').success).toBe(true);
    expect(shape.safeParse('not a url').success).toBe(false);
  });

  it('keeps everything else the consumer schema has', () => {
    const admin = new Set(keysOf(adminEnvSchema));
    const dropped = keysOf(webEnvSchema).filter((key) => !admin.has(key));
    expect(dropped.toSorted()).toEqual(['NEXT_PUBLIC_COLYSEUS_URL', 'NEXT_PUBLIC_MAPS_PUBLIC_KEY']);
  });
});

describe('ENV_SCHEMAS', () => {
  it('covers every deployable image in PDD §16', () => {
    expect(Object.keys(ENV_SCHEMAS).toSorted()).toEqual(
      [
        'api-core',
        'api-worker',
        'notification-worker',
        'indexer',
        'colyseus',
        'web-consumer',
        'web-business',
        'web-admin',
        'mobile',
      ].toSorted(),
    );
  });

  it('gives the api superset every key the worker and indexer need', () => {
    const apiKeys = new Set(keysOf(apiEnvSchema));
    for (const name of ['api-worker', 'notification-worker', 'indexer'] as const) {
      const missing = keysOf(ENV_SCHEMAS[name]).filter((key) => !apiKeys.has(key));
      expect(missing, `${name} needs keys apps/api/.env.example cannot supply`).toEqual([]);
    }
  });
});

describe('businessEnvSchema', () => {
  it('carries the publishable key and never the secret one', () => {
    /*
     * P33. `PAY-1`'s web half is Stripe Elements on the dashboard's billing
     * screen. The publishable key appears in the markup Stripe's own script
     * renders, so it is `NEXT_PUBLIC_`; the secret half stays in `apiEnvSchema`
     * where a browser can never see it, which is the property the
     * "no web schema reaches a payment provider" sweep above depends on.
     */
    expect(keysOf(businessEnvSchema)).toContain('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY');
    expect(keysOf(businessEnvSchema)).not.toContain('STRIPE_SECRET_KEY');
  });

  it('is optional, so a deployment without Stripe still runs the other screens', () => {
    // Requiring it would make a local developer supply a Stripe key to edit
    // opening hours. The billing screen says the card form is not configured.
    expect(requiredKeysOf(businessEnvSchema)).not.toContain('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY');
  });

  it('is carried, optional, by the consumer site too since P76 (the gift checkout)', () => {
    expect(keysOf(consumerEnvSchema)).toContain('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY');
    expect(requiredKeysOf(consumerEnvSchema)).not.toContain('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY');
    expect(keysOf(consumerEnvSchema)).not.toContain('STRIPE_SECRET_KEY');
  });

  it('keeps everything the consumer app needs — the dashboard renders media and maps', () => {
    for (const key of keysOf(webEnvSchema)) {
      expect(keysOf(businessEnvSchema)).toContain(key);
    }
  });
});
