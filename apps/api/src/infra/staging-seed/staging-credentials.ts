/**
 * The staging test accounts' passwords, derived rather than stored.
 *
 * P41 · TASK-041a · `AUTH-3`.
 *
 * ## The problem with the two obvious answers
 *
 * **Committed passwords** put thirty-four working credentials in git. They would
 * be "staging only" until the day somebody reuses the pattern, and CLAUDE.md's
 * "no hardcoded secrets" does not carve out an environment.
 *
 * **Random per run** invalidates every credential on every release. The deploy
 * gate's `SMOKE_USER_PASSWORD` is a GitHub environment secret; a seed that
 * reissued it on each post-install hook would break the next release's gate,
 * and the failure would look like a broken login.
 *
 * So: one secret the operator holds (`STAGING_SEED_SECRET`), and each account's
 * password is HKDF-SHA256 of it with the account's catalogue key as `info`.
 * A rerun reproduces every password, nothing committed can sign anybody in,
 * rotating the secret rotates all thirty-four at once, and changing one
 * account's key rotates exactly that one.
 *
 * ## The shape of the derived password
 *
 * Base64url of 24 derived bytes, prefixed `Jg1!`. The prefix is there because
 * `security.password_min_length` is not the only policy a deployment may set —
 * a complexity rule wanting an upper case letter, a digit and a symbol is the
 * obvious next one, and base64url alone can legitimately produce a string with
 * no digit in it. Four constant characters make the password satisfy such a
 * rule by construction while contributing nothing to, and taking nothing from,
 * the 192 bits behind them.
 *
 * ## It is not `KeyMaterial`
 *
 * `KeyMaterial` derives the five identity subkeys from the mounted PII key, and
 * this deliberately does not reuse it: those subkeys protect production data
 * and this is a convenience for a test environment. Deriving a staging password
 * from the same master as the blind-index key would mean a leaked staging
 * password sat one HKDF away from key material, which is a coupling no
 * requirement asks for.
 */

import { hkdfSync } from 'node:crypto';

/** Bytes of entropy behind each password. 24 → 32 base64url characters. */
const PASSWORD_BYTES = 24;

/**
 * Characters prepended so the result satisfies a complexity policy whatever one
 * is configured. Not a secret and not counted as entropy.
 */
const COMPLEXITY_PREFIX = 'Jg1!';

/** The shortest secret worth calling one. */
const MIN_SECRET_LENGTH = 16;

/** Thrown when `STAGING_SEED_SECRET` is absent or too short to be a secret. */
export class StagingSeedSecretError extends Error {
  constructor(reason: string) {
    super(
      `STAGING_SEED_SECRET ${reason}. The staging seed derives every test account's password ` +
        'from it, so it must be set and must be the same value on every run — a fresh value ' +
        'rotates all of them, including the deploy gate’s SMOKE_* credentials. ' +
        'Generate one with: openssl rand -base64 32',
    );
    this.name = 'StagingSeedSecretError';
  }
}

/**
 * Read and validate the secret.
 *
 * Length rather than encoding, unlike `decodeMasterKey`: this one is typed into
 * a GitHub environment secret by a person, so refusing anything but 32 random
 * bytes would refuse most of what people will actually paste. Sixteen
 * characters is the floor below which "secret" is not the right word.
 */
export function stagingSeedSecretFrom(env: NodeJS.ProcessEnv): string {
  const secret = env['STAGING_SEED_SECRET']?.trim() ?? '';
  if (secret.length === 0) throw new StagingSeedSecretError('is not set');
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new StagingSeedSecretError(
      `is only ${String(secret.length)} characters; at least ${String(MIN_SECRET_LENGTH)} are required`,
    );
  }
  return secret;
}

/**
 * The password for one catalogued account.
 *
 * `accountKey` is the `key` from `STAGING_ACCOUNTS` and is used verbatim as the
 * HKDF `info`, so the derivation is domain-separated per account and two
 * accounts can never collide.
 */
export function stagingPasswordFor(secret: string, accountKey: string): string {
  const derived = Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), accountKey, PASSWORD_BYTES),
  );
  return `${COMPLEXITY_PREFIX}${derived.toString('base64url')}`;
}
