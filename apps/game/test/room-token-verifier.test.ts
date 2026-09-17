/**
 * Room JWT verification with the public key only (PDD §9.2; P59).
 *
 * The tokens are minted exactly as `RoomTokenService.mint` mints them, and the
 * checks mirror its `verify` — so a token the API would refuse, this refuses.
 */

import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { exportSPKI, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { RPS_ROOM_TOKEN_AUDIENCE, RPS_ROOM_TOKEN_TYPE } from '@jeiger/contracts';
import { beforeAll, describe, expect, it } from 'vitest';

import { RoomTokenRejected, RoomTokenVerifier } from '../src/auth/room-token-verifier.js';

const ISSUER = 'http://api.test';
const USER = randomUUID();
const GAME = randomUUID();

let active: { privateKey: CryptoKey; publicKey: CryptoKey };
let retired: { privateKey: CryptoKey; publicKey: CryptoKey };
let stranger: { privateKey: CryptoKey; publicKey: CryptoKey };

const pair = () => generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });

beforeAll(async () => {
  [active, retired, stranger] = await Promise.all([pair(), pair(), pair()]);
});

async function mint(
  key: CryptoKey,
  overrides: {
    typ?: unknown;
    gid?: unknown;
    sub?: string | null;
    aud?: string;
    iss?: string;
    exp?: number;
  } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT({
    gid: 'gid' in overrides ? overrides.gid : GAME,
    typ: 'typ' in overrides ? overrides.typ : RPS_ROOM_TOKEN_TYPE,
  })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
    .setIssuer(overrides.iss ?? ISSUER)
    .setAudience(overrides.aud ?? RPS_ROOM_TOKEN_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(overrides.exp ?? now + 300);
  if (overrides.sub !== null) jwt.setSubject(overrides.sub ?? USER);
  return jwt.sign(key);
}

describe('RoomTokenVerifier', () => {
  it('accepts a token the API minted, and names the player and the game', async () => {
    const verifier = new RoomTokenVerifier(ISSUER, [active.publicKey]);
    await expect(verifier.verify(await mint(active.privateKey))).resolves.toEqual({
      userId: USER,
      gameId: GAME,
    });
  });

  it('accepts a token signed by the previous key during a rotation', async () => {
    const verifier = new RoomTokenVerifier(ISSUER, [active.publicKey, retired.publicKey]);
    await expect(verifier.verify(await mint(retired.privateKey))).resolves.toMatchObject({
      gameId: GAME,
    });
  });

  it.each([
    ['a key that is not ours', async () => mint(stranger.privateKey)],
    [
      'an expired token',
      async () => mint(active.privateKey, { exp: Math.floor(Date.now() / 1000) - 5 }),
    ],
    ['an access token (wrong audience)', async () => mint(active.privateKey, { aud: 'jeiger' })],
    ['another issuer', async () => mint(active.privateKey, { iss: 'http://evil.test' })],
    ['another typ', async () => mint(active.privateKey, { typ: 'access+jwt' })],
    ['no typ', async () => mint(active.privateKey, { typ: undefined })],
    ['no game', async () => mint(active.privateKey, { gid: '' })],
    ['no subject', async () => mint(active.privateKey, { sub: null })],
    ['not a JWT', async () => 'definitely.not.ajwt'],
    ['empty', async () => ''],
  ])('refuses %s with the same error', async (_label, token) => {
    const verifier = new RoomTokenVerifier(ISSUER, [active.publicKey]);
    const error = await verifier.verify(await token()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RoomTokenRejected);
    expect((error as Error).message).toBe('Room token is not valid.');
  });

  it('reads the mounted PEM files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'jeiger-game-keys-'));
    const current = join(dir, 'jwt.pub');
    const previous = join(dir, 'jwt.previous.pub');
    await writeFile(current, await exportSPKI(active.publicKey));
    await writeFile(previous, await exportSPKI(retired.publicKey));

    const verifier = await RoomTokenVerifier.fromFiles({
      issuer: ISSUER,
      publicKeyPath: current,
      previousPublicKeyPath: previous,
    });
    await expect(verifier.verify(await mint(retired.privateKey))).resolves.toMatchObject({
      userId: USER,
    });
  });

  it('refuses to exist without a key', () => {
    expect(() => new RoomTokenVerifier(ISSUER, [])).toThrow(/at least one public key/u);
  });
});
