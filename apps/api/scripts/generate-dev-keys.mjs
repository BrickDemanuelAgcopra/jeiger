/**
 * `pnpm --filter api keys:dev` — mint the local identity key material.
 *
 * P10 made an Ed25519 signing pair and a PII master key boot-time dependencies:
 * without them `api-core` refuses to start, which is the right posture for a
 * deployment that could never work anyway. `.env.example` points at `.keys/`,
 * `.gitignore` excludes `*.key` and `*.pem`, and a clean checkout therefore has
 * no key material — so this is the one command between `pnpm infra:up` and a
 * working local API.
 *
 * In production these are mounted from a Kubernetes Secret and rotated by
 * remounting the volume; nothing here is ever run against a real environment,
 * and it refuses to overwrite an existing file so a re-run cannot invalidate
 * every session on a developer's machine.
 *
 * Plain `.mjs` and no build step, deliberately: it has to run *before* anything
 * in `dist/` can, including `pnpm build` on a machine where the API has never
 * started.
 */

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keyDirectory = join(packageRoot, '.keys');

mkdirSync(keyDirectory, { recursive: true });

/** Never clobber: a regenerated signing key logs every local session out. */
function write(name, contents) {
  const path = join(keyDirectory, name);
  if (existsSync(path)) {
    console.log(`keys:dev: ${name} already exists, left alone`);
    return;
  }
  // 0o600 where the platform honours it; on Windows the flag is ignored and the
  // directory's ACL is what protects the file.
  writeFileSync(path, contents, { mode: 0o600 });
  console.log(`keys:dev: wrote ${name}`);
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519');

write('jwt.key', privateKey.export({ type: 'pkcs8', format: 'pem' }));
write('jwt.pub', publicKey.export({ type: 'spki', format: 'pem' }));
// base64 of 32 bytes — the form `openssl rand -base64 32` produces, which is
// what `.env.example` documents for anyone who would rather not run this.
write('pii.key', `${randomBytes(32).toString('base64')}\n`);

console.log(
  'keys:dev: done. JWT_ED25519_*_KEY_PATH and PII_ENCRYPTION_KEY_PATH in .env.example ' +
    'already point here; nothing in .keys/ is tracked by git.',
);
