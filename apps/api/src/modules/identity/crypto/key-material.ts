/**
 * Key material, read from disk once at boot.
 *
 * CLAUDE.md is absolute about this: "No hardcoded secrets — env/`ConfigService`
 * only". The environment holds *paths* (`PII_ENCRYPTION_KEY_PATH`,
 * `JWT_ED25519_*_KEY_PATH`), never key bytes, so key material arrives as a
 * mounted file — a Kubernetes Secret volume in production, `.keys/` locally —
 * and the process reads it once. That is what lets a rotation be a volume
 * remount rather than a redeploy of an image with a new environment.
 *
 * **Everything is derived, nothing is stored twice.** One 32-byte master key
 * produces five subkeys through HKDF-SHA256, each with its own `info` label,
 * so the key that encrypts an email address cannot compute a blind index, the
 * key that hashes an IP cannot decrypt anything, and the key that hashes a
 * one-time code cannot do either. One file to mount, one file to rotate, and no
 * way to accidentally reuse a key across purposes.
 *
 * **Failure is at boot, loudly.** A missing or malformed key file throws here,
 * during module initialisation, rather than on the first registration — the
 * same posture as `EnvModule`'s schema validation. An API that starts and then
 * cannot hash a password is worse than one that does not start.
 */

import { readFile } from 'node:fs/promises';
import { createPublicKey, hkdfSync, createHash } from 'node:crypto';

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { EnvService } from '../../../env/env.service.js';
import {
  DERIVED_KEY_BYTES,
  HKDF_INFO,
  KEY_ID_LENGTH,
  MASTER_KEY_BYTES,
} from '../identity.constants.js';

/** A public key plus the id derived from it. */
export interface VerificationKey {
  readonly kid: string;
  readonly pem: string;
}

/** Raised when a key file is absent, unreadable or the wrong shape. */
export class KeyMaterialError extends Error {
  constructor(path: string, reason: string) {
    // The path, never the contents: this message reaches a log aggregator.
    super(`Key material at "${path}" is unusable: ${reason}`);
    this.name = 'KeyMaterialError';
  }
}

/**
 * Decode a master key file.
 *
 * Three encodings are accepted because three are what people actually produce:
 * `openssl rand -base64 32`, `openssl rand -hex 32`, and 32 raw bytes.
 *
 * The raw branch carries one extra check, and it is the point of this function.
 * A 32-*character* passphrase is also 32 bytes, so accepting any 32-byte file
 * would silently take `correct horse battery staple!!!!` as a 256-bit key —
 * a key whose length says nothing about its strength. Thirty-two random bytes
 * being *entirely* printable ASCII has probability (95/256)^32, about one in
 * 10^14, so "all printable" is a reliable signal that a human typed it.
 */
export function decodeMasterKey(raw: Buffer, path: string): Buffer {
  const text = raw.toString('utf8').trim();

  if (/^[0-9a-fA-F]{64}$/u.test(text)) return Buffer.from(text, 'hex');

  if (/^[A-Za-z0-9+/_-]{43}={0,1}$/u.test(text)) {
    const decoded = Buffer.from(text, 'base64');
    if (decoded.length === MASTER_KEY_BYTES) return decoded;
  }

  if (raw.length === MASTER_KEY_BYTES && !isPrintableAscii(raw)) return raw;

  throw new KeyMaterialError(
    path,
    `expected ${MASTER_KEY_BYTES} bytes as base64, hex or raw random bytes; got ${raw.length} ` +
      'bytes. A typed passphrase is refused however long it is. ' +
      'Generate one with: openssl rand -base64 32 > .keys/pii.key',
  );
}

/** Every byte in the printable ASCII range — i.e. something a person typed. */
function isPrintableAscii(buffer: Buffer): boolean {
  return buffer.every((byte) => byte >= 0x20 && byte <= 0x7e);
}

/**
 * The key id for a public key: the first {@link KEY_ID_LENGTH} base64url
 * characters of the SHA-256 of its SPKI DER encoding.
 *
 * Derived rather than assigned, which is the whole of "kid rotation supported":
 * a new key file announces its own id, an old public key kept for verification
 * keeps announcing its old one, and nothing has to maintain a mapping that
 * could disagree with the files on disk.
 */
export function keyIdFor(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64url').slice(0, KEY_ID_LENGTH);
}

@Injectable()
export class KeyMaterial implements OnModuleInit {
  private readonly logger = new Logger(KeyMaterial.name);

  private encryptionKey?: Buffer;
  private blindIndexKey?: Buffer;
  private ipHashKey?: Buffer;
  private deviceHashKey?: Buffer;
  private otpHashKey?: Buffer;
  private signingKeyPem?: string;
  private verificationKeys: readonly VerificationKey[] = [];

  constructor(private readonly env: EnvService) {}

  async onModuleInit(): Promise<void> {
    const master = await this.loadMasterKey();

    this.encryptionKey = derive(master, HKDF_INFO.encryption);
    this.blindIndexKey = derive(master, HKDF_INFO.blindIndex);
    this.ipHashKey = derive(master, HKDF_INFO.ipHash);
    this.deviceHashKey = derive(master, HKDF_INFO.deviceHash);
    this.otpHashKey = derive(master, HKDF_INFO.otpHash);
    // The master key itself is not retained: nothing needs it after derivation,
    // and a buffer that is not held cannot be read out of a heap dump.
    master.fill(0);

    await this.loadSigningKeys();

    this.logger.log(
      `identity key material loaded; verification keys: ${this.verificationKeys
        .map((key) => key.kid)
        .join(', ')}`,
    );
  }

  /** AES-256-GCM key for the PII columns. */
  get encryption(): Buffer {
    return this.require(this.encryptionKey, 'encryption');
  }

  /** HMAC-SHA256 key for the deterministic lookup index. */
  get blindIndex(): Buffer {
    return this.require(this.blindIndexKey, 'blind index');
  }

  /** HMAC-SHA256 key for hashing a client IP (PDD §15). */
  get ipHash(): Buffer {
    return this.require(this.ipHashKey, 'IP hash');
  }

  /** HMAC-SHA256 key for the device binding fingerprint. */
  get deviceHash(): Buffer {
    return this.require(this.deviceHashKey, 'device hash');
  }

  /**
   * HMAC-SHA256 key for one-time codes (`AUTH-2`).
   *
   * A six-digit code has a million possible values, so an unkeyed hash of one
   * is reversed by a laptop instantly and a Redis dump would hand over every
   * live code. Keyed, and with its own subkey so that the key which can confirm
   * a code cannot also compute the blind index that finds the account.
   */
  get otpHash(): Buffer {
    return this.require(this.otpHashKey, 'OTP hash');
  }

  /** The private key every access token is signed with, PEM (PKCS#8). */
  get signingKey(): string {
    if (this.signingKeyPem === undefined) throw new Error('Signing key is not loaded yet.');
    return this.signingKeyPem;
  }

  /** The current key id — what goes in a freshly minted token's `kid` header. */
  get activeKeyId(): string {
    const active = this.verificationKeys[0];
    if (active === undefined) throw new Error('Verification keys are not loaded yet.');
    return active.kid;
  }

  /**
   * Every key a token may be verified against: the current one first, then the
   * previous one when `JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH` is set.
   *
   * Both are kept because rotation is not instantaneous — tokens signed by the
   * outgoing key are valid for up to `security.access_token_ttl_minutes` after
   * the new key is mounted, and refusing them would log every active user out.
   */
  get verification(): readonly VerificationKey[] {
    return this.verificationKeys;
  }

  private async loadMasterKey(): Promise<Buffer> {
    const path = this.env.get('PII_ENCRYPTION_KEY_PATH');
    return decodeMasterKey(await read(path), path);
  }

  private async loadSigningKeys(): Promise<void> {
    const privatePath = this.env.get('JWT_ED25519_PRIVATE_KEY_PATH');
    const publicPath = this.env.get('JWT_ED25519_PUBLIC_KEY_PATH');
    const previousPath = this.env.optional('JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH');

    this.signingKeyPem = (await read(privatePath)).toString('utf8');

    const keys: VerificationKey[] = [await verificationKey(publicPath)];
    if (previousPath !== undefined && previousPath.length > 0) {
      const previous = await verificationKey(previousPath);
      // A rotation that has not happened yet points both variables at one file.
      // Listing it twice would be harmless but confusing in the boot log.
      if (previous.kid !== keys[0]?.kid) keys.push(previous);
    }
    this.verificationKeys = keys;
  }

  private require(value: Buffer | undefined, name: string): Buffer {
    if (value === undefined) throw new Error(`The ${name} key is not loaded yet.`);
    return value;
  }
}

async function read(path: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (error) {
    throw new KeyMaterialError(path, error instanceof Error ? error.message : 'unreadable');
  }
}

async function verificationKey(path: string): Promise<VerificationKey> {
  const pem = (await read(path)).toString('utf8');
  try {
    return { kid: keyIdFor(pem), pem };
  } catch (error) {
    throw new KeyMaterialError(path, error instanceof Error ? error.message : 'not a public key');
  }
}

/**
 * HKDF-SHA256 with an empty salt.
 *
 * The salt is empty deliberately: HKDF's salt buys independence between
 * *extractions*, and there is one master key here whose subkeys are separated
 * by `info` instead. A random salt would have to be stored next to the key,
 * which is one more file to mount and to keep in step with it.
 */
function derive(master: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), info, DERIVED_KEY_BYTES));
}
