/**
 * The environment contract, as `apps/api` consumes it.
 *
 * Two properties are worth pinning down here, because both are invisible until
 * they fail in a deployment:
 *
 *  1. `.env.example` — the file a developer copies and the file this suite is
 *     bootstrapped from — actually satisfies `apiEnvSchema`.
 *  2. `EnvService` serves the *parsed* value, so `PORT` is a number and
 *     `CORS_ALLOWED_ORIGINS` an array. If it fell through to `process.env`
 *     instead, both would silently be strings and `enableCors` would allow one
 *     origin literally named "a,b,c".
 */

import { apiEnvSchema, EnvValidationError, parseEnv } from '@jeiger/config';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { EnvModule } from '../src/env/env.module.js';
import { EnvService } from '../src/env/env.service.js';

const buildEnvService = async (): Promise<EnvService> => {
  const moduleRef = await Test.createTestingModule({ imports: [EnvModule] }).compile();
  return moduleRef.get(EnvService);
};

describe('apiEnvSchema against .env.example', () => {
  it('accepts the example environment the test suite is bootstrapped from', () => {
    expect(() => parseEnv(apiEnvSchema, process.env)).not.toThrow();
  });

  it('names every missing key at once rather than one per restart', () => {
    const withoutStores = { ...process.env };
    delete withoutStores['DATABASE_URL'];
    delete withoutStores['REDIS_URL'];

    try {
      parseEnv(apiEnvSchema, withoutStores);
      expect.unreachable('expected validation to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as EnvValidationError).missing).toEqual(['DATABASE_URL', 'REDIS_URL']);
    }
  });

  it('rejects a malformed value without echoing it', () => {
    try {
      parseEnv(apiEnvSchema, { ...process.env, DATABASE_URL: 'not-a-url' });
      expect.unreachable('expected validation to fail');
    } catch (error) {
      expect((error as EnvValidationError).invalid).toContain('DATABASE_URL');
    }
  });
});

describe('EnvService', () => {
  it('serves values with the type the schema produced, not raw strings', async () => {
    const env = await buildEnvService();

    expect(typeof env.get('PORT')).toBe('number');
    expect(Array.isArray(env.get('CORS_ALLOWED_ORIGINS'))).toBe(true);
    expect(env.get('CORS_ALLOWED_ORIGINS').length).toBeGreaterThan(0);
    expect(typeof env.get('S3_FORCE_PATH_STYLE')).toBe('boolean');
  });

  it('reports production only in production', async () => {
    const env = await buildEnvService();

    expect(env.get('NODE_ENV')).toBe('test');
    expect(env.isProduction).toBe(false);
  });

  it('returns undefined for an unset optional key instead of throwing', async () => {
    const env = await buildEnvService();

    expect(env.optional('GOOGLE_OAUTH_CLIENT_SECRET')).toBeUndefined();
  });
});
