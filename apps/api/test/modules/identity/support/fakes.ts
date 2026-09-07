/**
 * Fakes for the ports the `identity` services depend on.
 *
 * Same argument as the `config` and `flags` fakes: the ports are narrow, so a
 * test asserting "reuse revokes the family" or "an unreachable Redis fails
 * open" needs a handful of methods rather than a PostgreSQL and a Redis. What
 * cannot be faked honestly — a conditional `UPDATE … WHERE used_at IS NULL`
 * deciding a race, a UNIQUE index catching two concurrent registrations — is
 * asserted against real stores in `test/integration/identity.integration.test.ts`.
 *
 * `KeyMaterial` is *not* faked. It is pure derivation over a real Ed25519 pair
 * and a real 32-byte key, both generated per test in the OS temp directory, and
 * a fake would be asserting that HKDF was called rather than that the ciphertext
 * round-trips.
 */

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ConfigKey, ConfigValueOf } from '@jeiger/contracts';
import { configKey } from '@jeiger/contracts';

import { EnvService } from '../../../../src/env/env.service.js';
import { KeyMaterial } from '../../../../src/modules/identity/crypto/key-material.js';
import type { ConfigReader } from '../../../../src/modules/config/config-store.types.js';

export { FakeCache } from '../../config/support/fakes.js';

/**
 * A `ConfigStore` that serves catalogued defaults, with per-key overrides.
 *
 * Reading the default out of `CONFIG_KEYS` rather than restating numbers means
 * a test that asserts "a reset link lasts an hour" keeps testing the *catalogue*
 * rather than a copy of it that can drift.
 */
export class FakeConfig implements ConfigReader {
  constructor(private readonly overrides: Partial<Record<ConfigKey, unknown>> = {}) {}

  set<TKey extends ConfigKey>(key: TKey, value: ConfigValueOf<TKey>): this {
    (this.overrides as Record<string, unknown>)[key] = value;
    return this;
  }

  async get<TKey extends ConfigKey>(key: TKey): Promise<ConfigValueOf<TKey>> {
    if (key in this.overrides) return this.overrides[key] as ConfigValueOf<TKey>;

    const definition = configKey(key);
    if (definition?.default === undefined) {
      throw new Error(`FakeConfig has no value for ${key} and the catalogue has no default.`);
    }
    return definition.default as ConfigValueOf<TKey>;
  }
}

/** Key material over a freshly generated pair. Returns the paths too. */
export function realKeyMaterial(): {
  keys: KeyMaterial;
  ready: Promise<void>;
  paths: {
    privateKeyPath: string;
    publicKeyPath: string;
    previousPublicKeyPath: string;
    piiKeyPath: string;
  };
} {
  const directory = mkdtempSync(join(tmpdir(), 'jeiger-identity-unit-'));
  const active = generateKeyPairSync('ed25519');
  const retired = generateKeyPairSync('ed25519');

  const paths = {
    privateKeyPath: join(directory, 'jwt.key'),
    publicKeyPath: join(directory, 'jwt.pub'),
    previousPublicKeyPath: join(directory, 'jwt.previous.pub'),
    piiKeyPath: join(directory, 'pii.key'),
  };

  writeFileSync(paths.privateKeyPath, active.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(paths.publicKeyPath, active.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(
    paths.previousPublicKeyPath,
    retired.publicKey.export({ type: 'spki', format: 'pem' }),
  );
  writeFileSync(paths.piiKeyPath, randomBytes(32).toString('base64'));

  const keys = new KeyMaterial(fakeEnv(paths));
  return { keys, ready: keys.onModuleInit(), paths };
}

/** The four env values `KeyMaterial` reads, and nothing else. */
export function fakeEnv(paths: {
  privateKeyPath: string;
  publicKeyPath: string;
  previousPublicKeyPath?: string | undefined;
  piiKeyPath: string;
  issuer?: string;
  audience?: string;
}): EnvService {
  const values: Record<string, unknown> = {
    JWT_ED25519_PRIVATE_KEY_PATH: paths.privateKeyPath,
    JWT_ED25519_PUBLIC_KEY_PATH: paths.publicKeyPath,
    JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH: paths.previousPublicKeyPath,
    PII_ENCRYPTION_KEY_PATH: paths.piiKeyPath,
    JWT_ISSUER: paths.issuer ?? 'https://api.jeiger.test',
    JWT_AUDIENCE: paths.audience ?? 'jeiger',
  };

  return {
    get: (key: string) => {
      const value = values[key];
      if (value === undefined) throw new Error(`fakeEnv has no ${key}`);
      return value;
    },
    optional: (key: string) => values[key],
    isProduction: false,
  } as unknown as EnvService;
}
