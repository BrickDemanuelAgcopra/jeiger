/**
 * `ROOM_TOKENS`' implementation — the short-lived room JWT (PDD §9.2, `RPS-2`).
 *
 * Signed with the same Ed25519 key as an access token, for the reason
 * `access-token.service.ts`'s own header gives: `apps/game` verifies with the
 * public half and holds nothing that can mint. The `kid` is derived from the
 * key, so a rotation is a volume remount here too.
 *
 * ## Three things keep it from being an access token
 *
 * - **Its own audience** (`rps-room`). `AccessTokenService.verify` checks
 *   `JWT_AUDIENCE` and a `typ` claim, so a room token presented to the API is
 *   refused — and an access token presented to a room fails the same way here.
 *   That the two cannot be swapped in either direction is the point.
 * - **Its own `typ`**, checked on the way back in, because a signature alone
 *   only says "our key signed something".
 * - **A short life**, from `security.room_token_ttl_minutes`, defaulting to the
 *   five minutes a person needs to get from a push notification into a room.
 *   It is a config row rather than a constant because how long a deep link
 *   stays good is a product decision, and the Argon2id parameters are the
 *   counter-example — those are a security control and stay in code.
 */

import { Injectable } from '@nestjs/common';
import { importPKCS8, importSPKI, jwtVerify, SignJWT, type CryptoKey } from 'jose';
import { RPS_ROOM_TOKEN_AUDIENCE, RPS_ROOM_TOKEN_TYPE } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { KeyMaterial } from '../crypto/key-material.js';
import { JWT_ALGORITHM } from '../identity.constants.js';
import type { MintedRoomToken, RoomTokenClaims, RoomTokenPort } from './room-token.port.js';

/**
 * The audience a room token is for, and the only one that accepts it — and its
 * `typ`, so a token signed by our key for another purpose is refused. Both live
 * in contracts since P59, because `apps/game` verifies with the same two names.
 */
export const ROOM_TOKEN_AUDIENCE = RPS_ROOM_TOKEN_AUDIENCE;
const ROOM_TOKEN_TYPE = RPS_ROOM_TOKEN_TYPE;

export class RoomTokenInvalidError extends Error {
  constructor(detail: string) {
    super('Room token is not valid.');
    this.name = 'RoomTokenInvalidError';
    this.cause = detail;
  }
}

@Injectable()
export class RoomTokenService implements RoomTokenPort {
  private signingKey?: Promise<CryptoKey>;
  private readonly verificationKeys = new Map<string, Promise<CryptoKey>>();

  constructor(
    private readonly keys: KeyMaterial,
    private readonly env: EnvService,
    private readonly config: ConfigStore,
  ) {}

  async mint(claims: RoomTokenClaims): Promise<MintedRoomToken> {
    const ttlMinutes = await this.config.get('security.room_token_ttl_minutes');
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + ttlMinutes * 60;

    const token = await new SignJWT({ gid: claims.gameId, typ: ROOM_TOKEN_TYPE })
      .setProtectedHeader({ alg: JWT_ALGORITHM, kid: this.keys.activeKeyId, typ: 'JWT' })
      .setSubject(claims.userId)
      .setIssuer(this.env.get('JWT_ISSUER'))
      .setAudience(ROOM_TOKEN_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAtSeconds)
      .setJti(crypto.randomUUID())
      .sign(await this.signer());

    return { token, expiresAt: new Date(expiresAtSeconds * 1000) };
  }

  async verify(token: string): Promise<RoomTokenClaims> {
    const candidates = this.keys.verification;
    if (candidates.length === 0) throw new RoomTokenInvalidError('no verification key is loaded');

    /* oxlint-disable no-await-in-loop -- sequential on purpose: the list is at
       most two keys and the second is only tried when the first could not have
       signed the token, so running both in parallel would import and verify
       against the retired key on every request. */
    for (const candidate of candidates) {
      try {
        const { payload } = await jwtVerify(
          token,
          await this.verifier(candidate.kid, candidate.pem),
          {
            issuer: this.env.get('JWT_ISSUER'),
            audience: ROOM_TOKEN_AUDIENCE,
            algorithms: [JWT_ALGORITHM],
          },
        );
        return claimsFrom(payload);
      } catch (error) {
        /*
         * Try the next key only when this one could not have signed it.
         * A token that verifies but carries the wrong claims is *ours* and
         * wrong, and retrying it against the retired key would report a shape
         * problem as a signature problem — the distinction
         * `AccessTokenService.verify` draws, and for the same reason: the caller
         * sees one 401 either way, but the log during an incident should say
         * something true.
         */
        if (error instanceof RoomTokenInvalidError) throw error;
      }
    }
    /* oxlint-enable no-await-in-loop */
    throw new RoomTokenInvalidError('no key verified the signature');
  }

  private async signer(): Promise<CryptoKey> {
    this.signingKey ??= importPKCS8(this.keys.signingKey, JWT_ALGORITHM);
    return this.signingKey;
  }

  private async verifier(kid: string, pem: string): Promise<CryptoKey> {
    const existing = this.verificationKeys.get(kid);
    if (existing !== undefined) return existing;
    const imported = importSPKI(pem, JWT_ALGORITHM);
    this.verificationKeys.set(kid, imported);
    return imported;
  }
}

/** Narrow a verified payload. A signature says our key signed it, not what it is. */
function claimsFrom(payload: Record<string, unknown>): RoomTokenClaims {
  if (payload['typ'] !== ROOM_TOKEN_TYPE) {
    throw new RoomTokenInvalidError(`typ is ${String(payload['typ'])}`);
  }
  const userId = payload['sub'];
  const gameId = payload['gid'];
  if (typeof userId !== 'string' || userId.length === 0) {
    throw new RoomTokenInvalidError('sub is missing');
  }
  if (typeof gameId !== 'string' || gameId.length === 0) {
    throw new RoomTokenInvalidError('gid is missing');
  }
  return { userId, gameId };
}
