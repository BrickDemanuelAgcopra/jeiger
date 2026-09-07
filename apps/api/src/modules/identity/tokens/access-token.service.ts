/**
 * The short-lived access token: an Ed25519-signed JWT (PDD §15, CLAUDE.md Auth).
 *
 * **Why Ed25519 and not HMAC.** An asymmetric signature means `apps/game`
 * (P59), the Next.js BFFs and any future service can *verify* a token without
 * holding anything that can *mint* one. With an HMAC secret every verifier is
 * also a forger, and the room JWT that PDD §9.2 hands to a Colyseus client
 * would be signed by a key that lives in a second deployable.
 *
 * **`kid` rotation is derived, not registered.** The key id is a digest of the
 * public key itself (`crypto/key-material.ts`), so mounting a new key file is
 * the whole of a rotation: new tokens carry the new id, tokens signed by the
 * outgoing key keep verifying against
 * `JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH` until they expire, and there is no
 * registry that can disagree with the files on disk.
 *
 * **The claims are the minimum a guard needs and nothing more.** `sub`, `sid`,
 * `uty` and `ver` — no email, no display name, no roles list. A JWT is readable
 * by anyone holding it, it is copied into logs and browser storage by clients
 * this codebase does not control, and every field in it is a field that goes
 * stale between issue and expiry. Anything a request needs beyond identity is
 * looked up server-side, which is also what makes a suspension take effect
 * without waiting for a token to lapse.
 *
 * **`typ: 'access'` is checked on verification.** Not ceremony: it is what
 * stops a token minted for another purpose — a room JWT, an impersonation token
 * in P13 — being replayed at the API's front door just because it happens to be
 * signed by the same key.
 */

import { SignJWT, importPKCS8, importSPKI, jwtVerify, type CryptoKey } from 'jose';
import { Injectable, Logger } from '@nestjs/common';
import type { UserType } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { JWT_ALGORITHM } from '../identity.constants.js';
import { KeyMaterial } from '../crypto/key-material.js';

/** The `typ` claim of a token this service mints. */
export const ACCESS_TOKEN_TYPE = 'access';

/** What a verified access token asserts. */
export interface AccessTokenClaims {
  /** `sub` — the user id. */
  readonly userId: string;
  /** `sid` — the session (refresh-token family) this token belongs to. */
  readonly sessionId: string;
  /** `uty` — the audience the account belongs to. */
  readonly userType: UserType;
  /** `ver` — whether the account's email address is verified. */
  readonly emailVerified: boolean;
  /** `jti` — unique per token, so one can be named in an audit line. */
  readonly tokenId: string;
  readonly expiresAt: Date;
}

/** What a caller supplies to mint one. */
export interface AccessTokenSubject {
  readonly userId: string;
  readonly sessionId: string;
  readonly userType: UserType;
  readonly emailVerified: boolean;
}

export interface MintedAccessToken {
  readonly token: string;
  readonly expiresAt: Date;
}

/** Raised for every rejection. Deliberately says little — see below. */
export class AccessTokenInvalidError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'AccessTokenInvalidError';
  }
}

@Injectable()
export class AccessTokenService {
  private readonly logger = new Logger(AccessTokenService.name);

  /** Imported once each; `importPKCS8`/`importSPKI` parse PEM on every call. */
  private signingKey?: Promise<CryptoKey>;
  private readonly verificationKeys = new Map<string, Promise<CryptoKey>>();

  constructor(
    private readonly keys: KeyMaterial,
    private readonly env: EnvService,
    private readonly config: ConfigStore,
  ) {}

  async mint(subject: AccessTokenSubject): Promise<MintedAccessToken> {
    const ttlMinutes = await this.config.get('security.access_token_ttl_minutes');
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + ttlMinutes * 60;

    const token = await new SignJWT({
      sid: subject.sessionId,
      uty: subject.userType,
      ver: subject.emailVerified,
      typ: ACCESS_TOKEN_TYPE,
    })
      .setProtectedHeader({ alg: JWT_ALGORITHM, kid: this.keys.activeKeyId, typ: 'JWT' })
      .setSubject(subject.userId)
      .setIssuer(this.env.get('JWT_ISSUER'))
      .setAudience(this.env.get('JWT_AUDIENCE'))
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAtSeconds)
      .setJti(crypto.randomUUID())
      .sign(await this.signer());

    return { token, expiresAt: new Date(expiresAtSeconds * 1000) };
  }

  /**
   * Verify a token and return its claims.
   *
   * Every failure — bad signature, expired, wrong issuer, wrong `typ`, unknown
   * `kid` — throws {@link AccessTokenInvalidError}, and the guard turns all of
   * them into the same 401 with the same body. Telling a caller *which* check
   * failed is a free oracle: "expired" versus "bad signature" tells an attacker
   * their forgery attempt was structurally correct.
   */
  async verify(token: string): Promise<AccessTokenClaims> {
    const candidates = this.keys.verification;
    if (candidates.length === 0) throw new AccessTokenInvalidError('no verification key is loaded');

    let payload: Record<string, unknown> | undefined;
    let lastError: unknown;

    /* oxlint-disable no-await-in-loop -- sequential on purpose. The list is at
       most two keys and the first verifies essentially every token; running
       them in parallel would import and verify against the retired key on every
       request, for the sake of a branch taken only in the minutes after a
       rotation. */
    for (const candidate of candidates) {
      try {
        ({ payload } = await jwtVerify(token, await this.verifier(candidate.kid, candidate.pem), {
          algorithms: [JWT_ALGORITHM],
          issuer: this.env.get('JWT_ISSUER'),
          audience: this.env.get('JWT_AUDIENCE'),
        }));
        break;
      } catch (error) {
        lastError = error;
      }
    }
    /* oxlint-enable no-await-in-loop */

    if (payload === undefined) {
      throw new AccessTokenInvalidError(
        lastError instanceof Error ? lastError.message : 'token could not be verified',
      );
    }

    // Deliberately outside the loop. A token whose *signature* is ours but
    // whose claims are the wrong shape — a room JWT, an impersonation token —
    // must report that, not be retried against the retired key and end up
    // reported as a signature failure. The caller sees the same 401 either way;
    // the difference is whether the log during an incident says something true.
    return claimsFrom(payload);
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

/**
 * Narrow a verified payload to {@link AccessTokenClaims}.
 *
 * `jwtVerify` guarantees the signature and the registered claims; it does not
 * guarantee that `sid` is a string or that `typ` is what this service mints, so
 * those are checked here. A token that verifies but carries the wrong shape is
 * one signed by our key for another purpose — exactly the case `typ` exists for.
 */
function claimsFrom(payload: Record<string, unknown>): AccessTokenClaims {
  const { sub, sid, uty, ver, jti, exp, typ } = payload;

  if (typ !== ACCESS_TOKEN_TYPE) throw new AccessTokenInvalidError('not an access token');
  if (typeof sub !== 'string' || sub.length === 0) {
    throw new AccessTokenInvalidError('token names no subject');
  }
  if (typeof sid !== 'string' || sid.length === 0) {
    throw new AccessTokenInvalidError('token names no session');
  }
  if (typeof uty !== 'string') throw new AccessTokenInvalidError('token names no user type');
  if (typeof exp !== 'number') throw new AccessTokenInvalidError('token has no expiry');

  return {
    userId: sub,
    sessionId: sid,
    userType: uty as UserType,
    emailVerified: ver === true,
    tokenId: typeof jti === 'string' ? jti : '',
    expiresAt: new Date(exp * 1000),
  };
}
