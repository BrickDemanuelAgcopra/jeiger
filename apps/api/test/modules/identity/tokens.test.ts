/**
 * Access tokens (Ed25519 JWT, kid rotation) and opaque tokens.
 *
 * The access-token assertions are mostly about what the service *refuses*: a
 * token signed by another key, one that has expired, one minted for a different
 * audience, and — the one that is easy to miss — one signed by our own key for
 * another purpose. The `typ` claim exists for that last case, and P59's room
 * JWTs and P13's impersonation tokens are why.
 */

import { SignJWT, importPKCS8 } from 'jose';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

import type { KeyMaterial } from '../../../src/modules/identity/crypto/key-material.js';
import {
  ACCESS_TOKEN_TYPE,
  AccessTokenInvalidError,
  AccessTokenService,
} from '../../../src/modules/identity/tokens/access-token.service.js';
import {
  digestsMatch,
  hashOpaqueToken,
  mintOpaqueToken,
} from '../../../src/modules/identity/tokens/opaque-token.js';
import { JWT_ALGORITHM } from '../../../src/modules/identity/identity.constants.js';
import { FakeConfig, fakeEnv, realKeyMaterial } from './support/fakes.js';

const ISSUER = 'https://api.jeiger.test';
const AUDIENCE = 'jeiger';

const subject = {
  userId: '11111111-2222-4333-8444-555555555555',
  sessionId: '99999999-2222-4333-8444-555555555555',
  userType: 'consumer' as const,
  emailVerified: true,
};

let keys: KeyMaterial;
let paths: { privateKeyPath: string; publicKeyPath: string; previousPublicKeyPath: string };
let service: AccessTokenService;

const serviceOver = (material: KeyMaterial, config = new FakeConfig()) =>
  new AccessTokenService(
    material,
    fakeEnv({
      privateKeyPath: 'unused',
      publicKeyPath: 'unused',
      piiKeyPath: 'unused',
      issuer: ISSUER,
      audience: AUDIENCE,
    }),
    config as never,
  );

beforeAll(async () => {
  const material = realKeyMaterial();
  await material.ready;
  keys = material.keys;
  paths = material.paths;
  service = serviceOver(keys);
});

describe('AccessTokenService.mint', () => {
  it('produces a three-part JWT carrying the claims a guard needs', async () => {
    const minted = await service.mint(subject);
    expect(minted.token.split('.')).toHaveLength(3);

    const claims = await service.verify(minted.token);
    expect(claims).toMatchObject({
      userId: subject.userId,
      sessionId: subject.sessionId,
      userType: 'consumer',
      emailVerified: true,
    });
    expect(claims.tokenId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('carries nothing beyond identity — no address, no name, no roles', async () => {
    // A JWT is readable by anyone holding it and is copied into logs and
    // browser storage by clients this codebase does not control.
    const minted = await service.mint(subject);
    const payload = JSON.parse(
      Buffer.from(minted.token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

    expect(Object.keys(payload).toSorted()).toEqual(
      ['aud', 'exp', 'iat', 'iss', 'jti', 'sid', 'sub', 'typ', 'uty', 'ver'].toSorted(),
    );
  });

  it('stamps the active kid in the header', async () => {
    const minted = await service.mint(subject);
    const header = JSON.parse(
      Buffer.from(minted.token.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

    expect(header['alg']).toBe(JWT_ALGORITHM);
    expect(header['kid']).toBe(keys.activeKeyId);
    expect(header['typ']).toBe('JWT');
  });

  it('takes its lifetime from the config row', async () => {
    const short = serviceOver(keys, new FakeConfig({ 'security.access_token_ttl_minutes': 1 }));
    const minted = await short.mint(subject);
    const seconds = (minted.expiresAt.getTime() - Date.now()) / 1000;
    expect(seconds).toBeGreaterThan(50);
    expect(seconds).toBeLessThanOrEqual(60);
  });

  it('gives every token a distinct jti', async () => {
    const [a, b] = await Promise.all([service.mint(subject), service.mint(subject)]);
    const ids = await Promise.all([service.verify(a.token), service.verify(b.token)]);
    expect(ids[0].tokenId).not.toBe(ids[1].tokenId);
  });
});

describe('AccessTokenService.verify', () => {
  it('refuses a token signed by a key it does not know', async () => {
    const other = realKeyMaterial();
    await other.ready;
    const foreign = await serviceOver(other.keys).mint(subject);

    await expect(service.verify(foreign.token)).rejects.toThrow(AccessTokenInvalidError);
  });

  it('accepts a token signed by the retired key, so a rotation logs nobody out', async () => {
    // The previous public key belongs to a different pair; sign with its
    // private half and assert the service still verifies it.
    const retired = realKeyMaterial();
    await retired.ready;

    const material = {
      ...keys,
      verification: [
        { kid: 'current', pem: readFileSync(paths.publicKeyPath, 'utf8') },
        { kid: 'retired', pem: readFileSync(retired.paths.publicKeyPath, 'utf8') },
      ],
    } as unknown as KeyMaterial;

    const token = await new SignJWT({
      sid: subject.sessionId,
      uty: 'consumer',
      ver: true,
      typ: ACCESS_TOKEN_TYPE,
    })
      .setProtectedHeader({ alg: JWT_ALGORITHM, kid: 'retired' })
      .setSubject(subject.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(await importPKCS8(readFileSync(retired.paths.privateKeyPath, 'utf8'), JWT_ALGORITHM));

    await expect(serviceOver(material).verify(token)).resolves.toMatchObject({
      userId: subject.userId,
    });
  });

  it('refuses an expired token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signRaw(
      { typ: ACCESS_TOKEN_TYPE, sid: subject.sessionId, uty: 'consumer' },
      {
        issuedAt: now - 600,
        expiresAt: now - 60,
      },
    );
    await expect(service.verify(token)).rejects.toThrow(AccessTokenInvalidError);
  });

  it('refuses a token minted for another issuer or another audience', async () => {
    const now = Math.floor(Date.now() / 1000);
    await expect(
      service.verify(
        await signRaw(
          { typ: ACCESS_TOKEN_TYPE, sid: subject.sessionId, uty: 'consumer' },
          {
            issuedAt: now,
            expiresAt: now + 600,
            issuer: 'https://evil.test',
          },
        ),
      ),
    ).rejects.toThrow(AccessTokenInvalidError);

    await expect(
      service.verify(
        await signRaw(
          { typ: ACCESS_TOKEN_TYPE, sid: subject.sessionId, uty: 'consumer' },
          {
            issuedAt: now,
            expiresAt: now + 600,
            audience: 'colyseus',
          },
        ),
      ),
    ).rejects.toThrow(AccessTokenInvalidError);
  });

  it('refuses a token signed by our own key for another purpose', async () => {
    // The reason `typ` exists: P59's room JWT is signed by this key and must not
    // open the API's front door. An impersonation token deliberately *is* an
    // access token — see the impersonation tests below.
    const now = Math.floor(Date.now() / 1000);
    const roomToken = await signRaw(
      { typ: 'room', sid: subject.sessionId, uty: 'consumer' },
      {
        issuedAt: now,
        expiresAt: now + 600,
      },
    );
    await expect(service.verify(roomToken)).rejects.toThrow(/not an access token/u);
  });

  it('refuses a well-signed token whose claims are the wrong shape', async () => {
    const now = Math.floor(Date.now() / 1000);
    const base = { issuedAt: now, expiresAt: now + 600 };

    await expect(
      service.verify(await signRaw({ typ: ACCESS_TOKEN_TYPE, uty: 'consumer' }, base)),
    ).rejects.toThrow(/names no session/u);

    await expect(
      service.verify(await signRaw({ typ: ACCESS_TOKEN_TYPE, sid: subject.sessionId }, base)),
    ).rejects.toThrow(/names no user type/u);

    await expect(
      service.verify(
        await signRaw(
          { typ: ACCESS_TOKEN_TYPE, sid: subject.sessionId, uty: 'consumer' },
          {
            ...base,
            subject: '',
          },
        ),
      ),
    ).rejects.toThrow(AccessTokenInvalidError);
  });

  it('treats a missing `ver` claim as unverified rather than verified', async () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = await service.verify(
      await signRaw(
        { typ: ACCESS_TOKEN_TYPE, sid: subject.sessionId, uty: 'consumer' },
        {
          issuedAt: now,
          expiresAt: now + 600,
        },
      ),
    );
    expect(claims.emailVerified).toBe(false);
  });

  it('refuses outright when no verification key is loaded', async () => {
    const empty = { verification: [] } as unknown as KeyMaterial;
    await expect(serviceOver(empty).verify('anything')).rejects.toThrow(/no verification key/u);
  });

  it('refuses a structurally invalid token', async () => {
    await expect(service.verify('not.a.jwt')).rejects.toThrow(AccessTokenInvalidError);
    await expect(service.verify('')).rejects.toThrow(AccessTokenInvalidError);
  });
});

describe('impersonation claims (AUTH-7)', () => {
  it('carries the operator and the banner flag when asked, and neither otherwise', async () => {
    const plain = await service.verify((await service.mint(subject)).token);
    expect(plain.impersonatedBy).toBeNull();

    const impersonated = await service.verify(
      (await service.mint({ ...subject, impersonatedBy: 'operator-1', ttlMinutesOverride: 15 }))
        .token,
    );
    expect(impersonated.impersonatedBy).toBe('operator-1');
  });

  it('omits the claims entirely on an ordinary token rather than sending null', async () => {
    // A JWT is readable by anyone holding it and is copied into logs by clients
    // this codebase does not control; a claim that is absent cannot be misread.
    const { token } = await service.mint(subject);
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

    expect(payload).not.toHaveProperty('imp');
    expect(payload).not.toHaveProperty('act');
  });

  it('honours the explicit lifetime an impersonation asks for', async () => {
    // `security.impersonation_ttl_minutes` is a different rule from the ordinary
    // access-token lifetime, and the token is the only thing bounding it —
    // there is no refresh token to expire.
    const minted = await service.mint({
      ...subject,
      impersonatedBy: 'operator-1',
      ttlMinutesOverride: 15,
    });
    const seconds = Math.round((minted.expiresAt.getTime() - Date.now()) / 1000);
    expect(seconds).toBeGreaterThan(14 * 60);
    expect(seconds).toBeLessThanOrEqual(15 * 60);
  });

  it('refuses a token carrying `imp` without a usable actor', async () => {
    // Neither reading is safe: as an ordinary session it would lose the banner
    // and the guard's refusal, and as an impersonation it would put an unusable
    // actor id in `admin_audit`. So it is refused, exactly as a wrong `typ` is.
    const now = Math.floor(Date.now() / 1000);
    const base = { issuedAt: now, expiresAt: now + 600 };

    const malformed = [
      { imp: true },
      { imp: true, act: 42 },
      { imp: true, act: '' },
      { imp: 'yes', act: 'operator-1' },
    ];

    const tokens = await Promise.all(
      malformed.map((claims) =>
        signRaw(
          { typ: ACCESS_TOKEN_TYPE, sid: subject.sessionId, uty: 'consumer', ...claims },
          base,
        ),
      ),
    );
    const outcomes = await Promise.all(
      tokens.map((token) =>
        service.verify(token).then(
          () => 'accepted',
          (error: unknown) => (error as Error).message,
        ),
      ),
    );
    for (const outcome of outcomes) expect(outcome).toMatch(/malformed impersonation claims/u);
  });
});

describe('opaque tokens', () => {
  it('mints 256 bits as base64url, safe in a URL and an email', () => {
    const minted = mintOpaqueToken();
    expect(minted.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(Buffer.from(minted.token, 'base64url')).toHaveLength(32);
  });

  it('never repeats', () => {
    const tokens = new Set(Array.from({ length: 500 }, () => mintOpaqueToken().token));
    expect(tokens.size).toBe(500);
  });

  it('stores only the digest — the token itself never reaches a column', () => {
    const minted = mintOpaqueToken();
    expect(minted.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(minted.hash).not.toContain(minted.token);
    expect(hashOpaqueToken(minted.token)).toBe(minted.hash);
  });

  it('compares digests in constant time and handles unequal lengths', () => {
    const a = mintOpaqueToken();
    expect(digestsMatch(a.hash, a.hash)).toBe(true);
    expect(digestsMatch(a.hash, mintOpaqueToken().hash)).toBe(false);
    expect(digestsMatch(a.hash, 'short')).toBe(false);
  });
});

/** Sign a payload with the active private key, bypassing the service's shaping. */
async function signRaw(
  payload: Record<string, unknown>,
  options: {
    issuedAt: number;
    expiresAt: number;
    issuer?: string;
    audience?: string;
    subject?: string;
  },
): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: JWT_ALGORITHM, kid: keys.activeKeyId })
    .setSubject(options.subject ?? subject.userId)
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt(options.issuedAt)
    .setExpirationTime(options.expiresAt)
    .setJti(crypto.randomUUID())
    .sign(await importPKCS8(readFileSync(paths.privateKeyPath, 'utf8'), JWT_ALGORITHM));
}
