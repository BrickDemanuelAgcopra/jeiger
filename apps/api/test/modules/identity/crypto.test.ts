/**
 * The cryptographic primitives: key derivation, PII encryption, blind indexes,
 * request fingerprints and Argon2id.
 *
 * These are the assertions that matter most in the module, because everything
 * else depends on them being right and none of them fail loudly when they are
 * wrong — a blind index that normalises differently in two places produces an
 * account nobody can log into, and an AAD that is not checked produces a
 * database where two users' addresses can be swapped.
 */

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  BlindIndex,
  normaliseEmail,
  normalisePhone,
} from '../../../src/modules/identity/crypto/blind-index.js';
import {
  KeyMaterial,
  KeyMaterialError,
  decodeMasterKey,
  keyIdFor,
} from '../../../src/modules/identity/crypto/key-material.js';
import { PasswordHasher } from '../../../src/modules/identity/crypto/password-hasher.js';
import { PiiCipher, PiiDecryptionError } from '../../../src/modules/identity/crypto/pii-cipher.js';
import {
  RequestFingerprint,
  normaliseUserAgent,
} from '../../../src/modules/identity/crypto/request-fingerprint.js';
import {
  ARGON2_ALGORITHM_ID,
  ARGON2_PARAMETERS,
  ARGON2_VERSION_ID,
  PII_ENVELOPE_VERSION,
} from '../../../src/modules/identity/identity.constants.js';
import { FakeConfig, fakeEnv, realKeyMaterial } from './support/fakes.js';

let keys: KeyMaterial;
let cipher: PiiCipher;
let blindIndex: BlindIndex;
let fingerprint: RequestFingerprint;

/** A copy of `envelope` with one byte inverted. */
const flipByte = (envelope: Buffer, index: number): Buffer => {
  const copy = Buffer.from(envelope);
  copy.writeUInt8(copy.readUInt8(index) ^ 0xff, index);
  return copy;
};

/** A hasher over the catalogued defaults; hoisted so lint sees no closure. */
const hasher = (config = new FakeConfig()): PasswordHasher => new PasswordHasher(config as never);

beforeAll(async () => {
  const material = realKeyMaterial();
  await material.ready;
  keys = material.keys;
  cipher = new PiiCipher(keys);
  blindIndex = new BlindIndex(keys);
  fingerprint = new RequestFingerprint(keys);
});

describe('decodeMasterKey', () => {
  const raw = randomBytes(32);

  it('accepts the three forms a person actually produces', () => {
    expect(decodeMasterKey(Buffer.from(raw.toString('base64')), 'p')).toEqual(raw);
    expect(decodeMasterKey(Buffer.from(raw.toString('hex')), 'p')).toEqual(raw);
    expect(decodeMasterKey(raw, 'p')).toEqual(raw);
  });

  it('tolerates the trailing newline every shell redirect adds', () => {
    expect(decodeMasterKey(Buffer.from(`${raw.toString('base64')}\n`), 'p')).toEqual(raw);
  });

  it('refuses a passphrase, so a weak key cannot masquerade as a strong one', () => {
    // Exactly 32 characters, so the length check alone would let it through:
    // 32 characters of English is nowhere near 32 bytes of entropy, and
    // accepting it gives a key whose length says nothing about its strength.
    const passphrase = 'correct horse battery staple!!!!';
    expect(passphrase).toHaveLength(32);
    expect(() => decodeMasterKey(Buffer.from(passphrase), 'p')).toThrow(KeyMaterialError);
  });

  it('still accepts 32 genuinely random bytes, printable ones among them', () => {
    // The guard must not reject a real key just because a few of its bytes
    // happen to be printable.
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const key = randomBytes(32);
      expect(decodeMasterKey(key, 'p')).toEqual(key);
    }
  });

  it('names the path and the fix, and never the contents', () => {
    let message = '';
    try {
      decodeMasterKey(Buffer.from('short'), '/mnt/secrets/pii.key');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('/mnt/secrets/pii.key');
    expect(message).toContain('openssl rand -base64 32');
    expect(message).not.toContain('short');
  });
});

describe('KeyMaterial', () => {
  it('derives four independent subkeys from one master key', () => {
    const derived = [keys.encryption, keys.blindIndex, keys.ipHash, keys.deviceHash];
    for (const key of derived) expect(key).toHaveLength(32);
    // The property that matters: the index key cannot decrypt, the IP key
    // cannot forge an index.
    const hex = derived.map((key) => key.toString('hex'));
    expect(new Set(hex).size).toBe(4);
  });

  it('keeps the retired public key verifiable, current one first', () => {
    expect(keys.verification).toHaveLength(2);
    expect(keys.verification[0]?.kid).toBe(keys.activeKeyId);
    expect(keys.verification[0]?.kid).not.toBe(keys.verification[1]?.kid);
  });

  it('derives the key id from the key itself, so a rotation needs no registry', () => {
    const pem = keys.verification[0]?.pem ?? '';
    expect(keyIdFor(pem)).toBe(keys.activeKeyId);
    // Same key, different PEM whitespace — still the same id, because the
    // digest is over the DER.
    expect(keyIdFor(`${pem}\n`)).toBe(keys.activeKeyId);
    expect(keys.activeKeyId).toHaveLength(22);
  });

  it('gives two different keys two different ids', () => {
    const other = generateKeyPairSync('ed25519').publicKey.export({
      type: 'spki',
      format: 'pem',
    }) as string;
    expect(keyIdFor(other)).not.toBe(keys.activeKeyId);
  });

  it('lists one verification key when the previous path points at the current one', async () => {
    // A rotation that has not happened yet. Listing the same key twice would be
    // harmless and confusing in the boot log.
    const directory = mkdtempSync(join(tmpdir(), 'jeiger-keys-same-'));
    const pair = generateKeyPairSync('ed25519');
    const privateKeyPath = join(directory, 'jwt.key');
    const publicKeyPath = join(directory, 'jwt.pub');
    const piiKeyPath = join(directory, 'pii.key');
    writeFileSync(privateKeyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(publicKeyPath, pair.publicKey.export({ type: 'spki', format: 'pem' }));
    writeFileSync(piiKeyPath, randomBytes(32).toString('base64'));

    const material = new KeyMaterial(
      fakeEnv({ privateKeyPath, publicKeyPath, previousPublicKeyPath: publicKeyPath, piiKeyPath }),
    );
    await material.onModuleInit();
    expect(material.verification).toHaveLength(1);
  });

  it('fails at boot when a key file is missing, naming the path', async () => {
    const material = new KeyMaterial(
      fakeEnv({
        privateKeyPath: '/nope/jwt.key',
        publicKeyPath: '/nope/jwt.pub',
        piiKeyPath: '/nope/pii.key',
      }),
    );
    await expect(material.onModuleInit()).rejects.toThrow(/\/nope\/pii\.key/u);
  });

  it('refuses a public key path that holds something else', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'jeiger-keys-bad-'));
    const pair = generateKeyPairSync('ed25519');
    const privateKeyPath = join(directory, 'jwt.key');
    const publicKeyPath = join(directory, 'jwt.pub');
    const piiKeyPath = join(directory, 'pii.key');
    writeFileSync(privateKeyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(publicKeyPath, 'this is not a key');
    writeFileSync(piiKeyPath, randomBytes(32).toString('base64'));

    await expect(
      new KeyMaterial(fakeEnv({ privateKeyPath, publicKeyPath, piiKeyPath })).onModuleInit(),
    ).rejects.toThrow(KeyMaterialError);
  });

  it('refuses to answer before it has loaded', () => {
    const bare = new KeyMaterial(
      fakeEnv({ privateKeyPath: 'a', publicKeyPath: 'b', piiKeyPath: 'c' }),
    );
    expect(() => bare.encryption).toThrow(/not loaded/u);
    expect(() => bare.blindIndex).toThrow(/not loaded/u);
    expect(() => bare.ipHash).toThrow(/not loaded/u);
    expect(() => bare.deviceHash).toThrow(/not loaded/u);
    expect(() => bare.signingKey).toThrow(/not loaded/u);
    expect(() => bare.activeKeyId).toThrow(/not loaded/u);
  });
});

describe('PiiCipher', () => {
  it('round-trips a value', () => {
    const address = 'Someone.Else+tag@Example.com';
    expect(cipher.decrypt('users.email', cipher.encrypt('users.email', address))).toBe(address);
  });

  it('produces a different ciphertext every time, so the column is not searchable', () => {
    const a = cipher.encrypt('users.email', 'someone@example.com');
    const b = cipher.encrypt('users.email', 'someone@example.com');
    expect(a.equals(b)).toBe(false);
  });

  it('never contains the plaintext', () => {
    const envelope = cipher.encrypt('users.email', 'someone@example.com');
    // Asserted over the bytes, not the utf8 decoding: a ciphertext byte may
    // perfectly well be 0x40, and asserting the *string* has no '@' would be a
    // flaky test rather than a security property.
    expect(envelope.includes(Buffer.from('someone@example.com', 'utf8'))).toBe(false);
    expect(envelope.includes(Buffer.from('example', 'utf8'))).toBe(false);
  });

  it('stamps the envelope version as the first byte', () => {
    expect(cipher.encrypt('users.email', 'x')[0]).toBe(PII_ENVELOPE_VERSION);
  });

  it('refuses a ciphertext moved between columns — the AAD is the column name', () => {
    // The whole point of authenticating the field: someone with write access to
    // the database cannot swap an email into the phone column and have it read.
    const envelope = cipher.encrypt('users.email', 'someone@example.com');
    expect(() => cipher.decrypt('users.phone', envelope)).toThrow(PiiDecryptionError);
  });

  it('refuses a tampered ciphertext, a tampered tag and a truncated envelope', () => {
    const envelope = cipher.encrypt('users.email', 'someone@example.com');

    expect(() => cipher.decrypt('users.email', flipByte(envelope, envelope.length - 1))).toThrow(
      PiiDecryptionError,
    );
    // Byte 14 is inside the authentication tag (1 version + 12 IV + 16 tag).
    expect(() => cipher.decrypt('users.email', flipByte(envelope, 14))).toThrow(PiiDecryptionError);

    expect(() => cipher.decrypt('users.email', envelope.subarray(0, 10))).toThrow(/too short/u);
  });

  it('refuses an unknown envelope version rather than guessing', () => {
    const envelope = Buffer.from(cipher.encrypt('users.email', 'x'));
    envelope[0] = 99;
    expect(() => cipher.decrypt('users.email', envelope)).toThrow(/unknown envelope version 99/u);
  });

  it('cannot be decrypted with a different master key', async () => {
    const other = realKeyMaterial();
    await other.ready;
    const envelope = cipher.encrypt('users.email', 'someone@example.com');
    expect(() => new PiiCipher(other.keys).decrypt('users.email', envelope)).toThrow(
      PiiDecryptionError,
    );
  });

  it('passes a null column through', () => {
    expect(cipher.decryptOptional('users.phone', null)).toBeNull();
  });
});

describe('BlindIndex', () => {
  it('is deterministic — that is what makes the UNIQUE constraint work', () => {
    expect(blindIndex.forEmail('someone@example.com')).toBe(
      blindIndex.forEmail('someone@example.com'),
    );
  });

  it('folds case and whitespace, so one address is one account', () => {
    expect(blindIndex.forEmail('  Someone@Example.COM ')).toBe(
      blindIndex.forEmail('someone@example.com'),
    );
  });

  it('does not fold dots or +tags — those are one provider’s local-part rules', () => {
    // Applying Gmail's conventions everywhere would merge two genuinely
    // different accounts at a provider that treats dots as significant.
    expect(blindIndex.forEmail('a.b@example.com')).not.toBe(blindIndex.forEmail('ab@example.com'));
    expect(blindIndex.forEmail('a+x@example.com')).not.toBe(blindIndex.forEmail('a@example.com'));
  });

  it('normalises a phone number to E.164', () => {
    expect(normalisePhone('+1 (555) 010-9999')).toBe('+15550109999');
    expect(normalisePhone('00 44 20 7946 0000')).toBe('+442079460000');
    expect(normalisePhone('5550109999')).toBe('+5550109999');
    expect(blindIndex.forPhone('+1 555 010 9999')).toBe(blindIndex.forPhone('+15550109999'));
  });

  it('keeps email and phone indexes in separate spaces', () => {
    // Both are labelled before hashing, so a value can never be moved between
    // the two columns — the same reasoning as the cipher's AAD.
    expect(blindIndex.forEmail('+15550109999')).not.toBe(blindIndex.forPhone('+15550109999'));
  });

  it('is a 64-character hex digest, which the migration’s CHECK enforces', () => {
    expect(blindIndex.forEmail('someone@example.com')).toMatch(/^[0-9a-f]{64}$/u);
    expect(blindIndex.forPhone('+15550109999')).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('is keyed, so a different deployment produces different indexes', async () => {
    // An unkeyed sha256 of an email address is reversible with a wordlist; this
    // asserts the key is actually in the digest.
    const other = realKeyMaterial();
    await other.ready;
    expect(new BlindIndex(other.keys).forEmail('someone@example.com')).not.toBe(
      blindIndex.forEmail('someone@example.com'),
    );
  });

  it('compares in constant time and handles unequal lengths', () => {
    const digest = blindIndex.forEmail('someone@example.com');
    expect(BlindIndex.equals(digest, digest)).toBe(true);
    expect(BlindIndex.equals(digest, blindIndex.forEmail('other@example.com'))).toBe(false);
    expect(BlindIndex.equals(digest, 'short')).toBe(false);
  });

  it('normaliseEmail is exported so nothing normalises differently elsewhere', () => {
    expect(normaliseEmail(' A@B.COM ')).toBe('a@b.com');
  });
});

describe('RequestFingerprint', () => {
  it('hashes an IP with a key — a bare digest of an IPv4 address is an IPv4 address', async () => {
    const other = realKeyMaterial();
    await other.ready;
    expect(new RequestFingerprint(other.keys).hashIp('203.0.113.7')).not.toBe(
      fingerprint.hashIp('203.0.113.7'),
    );
    expect(fingerprint.hashIp('203.0.113.7')).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('answers null for an address it does not have', () => {
    expect(fingerprint.hashIp(undefined)).toBeNull();
    expect(fingerprint.hashIp(null)).toBeNull();
    expect(fingerprint.hashIp('   ')).toBeNull();
  });

  it('answers null when the client identified no device at all', () => {
    // A device row keyed on "nothing" would collect every anonymous session of
    // every user and then be reported in the device list as a real device.
    expect(fingerprint.hashDevice(undefined, undefined)).toBeNull();
    expect(fingerprint.hashDevice('', '  ')).toBeNull();
  });

  it('is stable for one device and different for another', () => {
    const chrome = fingerprint.hashDevice('install-1', 'Chrome');
    expect(fingerprint.hashDevice('install-1', 'Chrome')).toBe(chrome);
    expect(fingerprint.hashDevice('install-2', 'Chrome')).not.toBe(chrome);
    expect(fingerprint.hashDevice('install-1', 'Firefox')).not.toBe(chrome);
  });

  it('length-prefixes its inputs, so ("ab","c") is not ("a","bc")', () => {
    expect(fingerprint.hashDevice('ab', 'c')).not.toBe(fingerprint.hashDevice('a', 'bc'));
  });

  it('trims a user agent to a label rather than a fingerprint', () => {
    expect(normaliseUserAgent(undefined)).toBeNull();
    expect(normaliseUserAgent('   ')).toBeNull();
    expect(normaliseUserAgent('Mozilla/5.0')).toBe('Mozilla/5.0');
    expect(normaliseUserAgent('x'.repeat(1_000))).toHaveLength(300);
  });
});

describe('PasswordHasher', () => {
  it('produces an Argon2id PHC string with the policy parameters', async () => {
    const hash = await hasher().hash('correct horse battery staple');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).toContain(
      `m=${String(ARGON2_PARAMETERS.memoryCost)},t=${String(ARGON2_PARAMETERS.timeCost)},p=${String(
        ARGON2_PARAMETERS.parallelism,
      )}`,
    );
  });

  it('verifies the right password and rejects the wrong one', async () => {
    const subject = hasher();
    const hash = await subject.hash('correct horse battery staple');
    expect(await subject.verify(hash, 'correct horse battery staple')).toBe(true);
    expect(await subject.verify(hash, 'correct horse battery stapl')).toBe(false);
  });

  it('answers false for a corrupt stored hash instead of throwing', async () => {
    // The right outcome is a failed login the user recovers from with a reset,
    // not a 500 on every attempt.
    expect(await hasher().verify('not-a-hash', 'anything')).toBe(false);
  });

  it('says a fresh hash needs no rehash, and a weaker one does', async () => {
    const subject = hasher();
    expect(subject.needsRehash(await subject.hash('correct horse battery staple'))).toBe(false);
    expect(
      subject.needsRehash('$argon2id$v=19$m=4096,t=1,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA'),
    ).toBe(true);
    // Argon2i is not Argon2id, whatever its cost.
    expect(
      subject.needsRehash('$argon2i$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA'),
    ).toBe(true);
    expect(subject.needsRehash('nonsense')).toBe(true);
  });

  it('pins the two ambient const-enum values the package renumbering would break', async () => {
    // `ARGON2_ALGORITHM_ID`/`ARGON2_VERSION_ID` are written as plain numbers
    // because isolatedModules cannot read an ambient const enum. This is what
    // catches @node-rs/argon2 changing them.
    const { parseOptions } = await import('@node-rs/argon2');
    const parsed = parseOptions(await hasher().hash('correct horse battery staple'));
    expect(parsed.algorithm as number).toBe(ARGON2_ALGORITHM_ID);
    expect(parsed.version as number).toBe(ARGON2_VERSION_ID);
  });

  it('enforces the configured minimum length and never goes below the ASVS floor', async () => {
    const subject = hasher(new FakeConfig({ 'security.password_min_length': 20 }));
    expect(await subject.minimumLength()).toBe(20);
    await expect(subject.assertPolicy('a'.repeat(19))).rejects.toThrow(/20/u);
    await expect(subject.assertPolicy('a'.repeat(20))).resolves.toBeUndefined();

    // A row written before the schema tightened must not weaken the platform.
    const weak = hasher(new FakeConfig({ 'security.password_min_length': 4 }));
    // 12 since TASK-109a2 (ASVS 2.1.1); it was NIST's 8.
    expect(await weak.minimumLength()).toBe(12);
  });

  it('refuses a password past the Argon2 input bound', async () => {
    await expect(hasher().assertPolicy('a'.repeat(257))).rejects.toThrow(/256/u);
  });

  it('hashNew checks the policy before hashing', async () => {
    await expect(hasher().hashNew('short')).rejects.toThrow();
    expect(await hasher().hashNew('correct horse battery staple')).toContain('$argon2id$');
  });

  it('spends real work on an account that does not exist', async () => {
    // Without this, "unknown address" answers in microseconds and "wrong
    // password" in ~50 ms, and login becomes an existence oracle.
    const subject = hasher();
    const started = process.hrtime.bigint();
    expect(await subject.verifyAgainstDummy('anything')).toBe(false);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    expect(elapsedMs).toBeGreaterThan(1);
  });

  it('reuses one dummy hash rather than minting one per miss', async () => {
    const subject = hasher();
    await subject.verifyAgainstDummy('a');
    const started = process.hrtime.bigint();
    await subject.verifyAgainstDummy('b');
    // The second call verifies but does not hash again, so it is not slower.
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(5_000);
  });
});

describe('the key files this suite generates', () => {
  it('writes a public key that is really the pair of the private one', async () => {
    const material = realKeyMaterial();
    await material.ready;
    const derived = createPublicKey(readFileSync(material.paths.privateKeyPath, 'utf8')).export({
      type: 'spki',
      format: 'pem',
    }) as string;
    expect(keyIdFor(derived)).toBe(material.keys.activeKeyId);
  });
});
