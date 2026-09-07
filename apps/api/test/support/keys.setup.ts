/**
 * Ephemeral identity key material for the test run.
 *
 * P10 made `KeyMaterial` a boot-time dependency: the API refuses to start
 * without an Ed25519 signing pair and a PII master key, which is the correct
 * posture (a deployment with no signing key can never work, so failing at boot
 * beats failing on the first registration) and means every suite that boots the
 * app needs real files.
 *
 * They are **generated per run into the OS temp directory**, never committed.
 * CLAUDE.md's first absolute prohibition is committing secrets, and a fixture
 * private key in the repository is a private key in the repository regardless
 * of what it signs — it would also be the key an inattentive deployment ends up
 * mounting. Generating them costs a few milliseconds and gives every run a key
 * nothing else has ever seen.
 *
 * Imported by `env.setup.ts` after the `.env.example` load, so these three
 * variables override the example's `.keys/*` paths — which are what a developer
 * generates locally with `pnpm --filter api keys:dev`.
 */

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TestKeyPaths {
  readonly directory: string;
  readonly privateKeyPath: string;
  readonly publicKeyPath: string;
  readonly previousPublicKeyPath: string;
  readonly piiKeyPath: string;
}

/**
 * Write a fresh set of keys and return their paths.
 *
 * A *second*, unrelated public key is written as well: it is what
 * `JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH` points at, so the rotation path — two
 * verification keys, the retired one belonging to a different pair — is
 * exercised by every suite that boots the app rather than only by the unit test
 * that goes looking for it.
 */
export function writeTestKeys(): TestKeyPaths {
  const directory = mkdtempSync(join(tmpdir(), 'jeiger-identity-keys-'));

  const active = generateKeyPairSync('ed25519');
  const retired = generateKeyPairSync('ed25519');

  const privateKeyPath = join(directory, 'jwt.key');
  const publicKeyPath = join(directory, 'jwt.pub');
  const previousPublicKeyPath = join(directory, 'jwt.previous.pub');
  const piiKeyPath = join(directory, 'pii.key');

  writeFileSync(privateKeyPath, active.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(publicKeyPath, active.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(previousPublicKeyPath, retired.publicKey.export({ type: 'spki', format: 'pem' }));
  // base64 of 32 bytes — the form `openssl rand -base64 32` produces and the
  // one `.env.example` tells a developer to generate.
  writeFileSync(piiKeyPath, randomBytes(32).toString('base64'));

  return { directory, privateKeyPath, publicKeyPath, previousPublicKeyPath, piiKeyPath };
}

/** Generate a set and point `process.env` at it. */
export function useTestKeys(): TestKeyPaths {
  const keys = writeTestKeys();
  process.env['JWT_ED25519_PRIVATE_KEY_PATH'] = keys.privateKeyPath;
  process.env['JWT_ED25519_PUBLIC_KEY_PATH'] = keys.publicKeyPath;
  process.env['JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH'] = keys.previousPublicKeyPath;
  process.env['PII_ENCRYPTION_KEY_PATH'] = keys.piiKeyPath;
  return keys;
}
