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
 * `uty` and `ver` — no email, no display name, **no roles list**. A JWT is
 * readable by anyone holding it, it is copied into logs and browser storage by
 * clients this codebase does not control, and every field in it is a field that
 * goes stale between issue and expiry. Anything a request needs beyond identity
 * is looked up server-side, which is also what makes a suspension take effect
 * without waiting for a token to lapse — and it is why P13's roles are read per
 * request from `RbacService` rather than stamped in here, so that revoking one
 * takes effect on the next request instead of at the next expiry.
 *
 * **`act` and `imp` are the one exception (`AUTH-7`, P13).** An impersonation
 * token's whole point is that its subject is not the party that asked for it,
 * so there is nothing server-side to look the operator up from; the claim *is*
 * the fact. `imp` is `AUTH-7`'s "banner flag in JWT" by name. Both are absent
 * from an ordinary token rather than present and false.
 *
 * **`typ: 'access'` is checked on verification.** Not ceremony: it is what
 * stops a token minted for another purpose — a room JWT (P59) — being replayed
 * at the API's front door just because it happens to be signed by the same key.
 * An impersonation token is deliberately *not* such a case: it is an access
 * token, for a real and revocable session, and what limits it is its lifetime,
 * the `user_sessions` row behind it and `RolesGuard`'s refusal to let it reach
 * a gated route.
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
  /**
   * `act` — the administrator acting as `sub`, when this is an impersonation
   * (`AUTH-7`); `null` otherwise.
   *
   * Named after RFC 8693's "actor" claim, which is exactly this: a token whose
   * subject is one party and whose bearer is another. It is one of the two
   * claims this service mints that is *not* looked up server-side, and it earns
   * that: the whole point of an impersonation token is that the account it
   * names is not the account that asked for it, so there is nothing to look it
   * up from.
   */
  readonly impersonatedBy: string | null;
  readonly expiresAt: Date;
}

/** What a caller supplies to mint one. */
export interface AccessTokenSubject {
  readonly userId: string;
  readonly sessionId: string;
  readonly userType: UserType;
  readonly emailVerified: boolean;
  /**
   * Set only by `ImpersonationService`. Adds `act` and `imp` to the token.
   *
   * `imp` is a boolean beside the id and is not redundant: a client renders a
   * banner from it without having to know whether `act` being present means
   * anything, and `AUTH-7`'s "banner flag in JWT" is that field by name.
   */
  readonly impersonatedBy?: string;
  /**
   * An explicit lifetime in minutes, overriding
   * `security.access_token_ttl_minutes`.
   *
   * Only an impersonation passes one. It exists because
   * `security.impersonation_ttl_minutes` is a *different* rule from the
   * ordinary access-token lifetime — fifteen minutes of acting as somebody else
   * is a policy decision, not a session-length one — and because the token is
   * the only thing bounding it: there is no refresh token to expire.
   */
  readonly ttlMinutesOverride?: number;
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
    const ttlMinutes =
      subject.ttlMinutesOverride ?? (await this.config.get('security.access_token_ttl_minutes'));
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + ttlMinutes * 60;

    const token = await new SignJWT({
      sid: subject.sessionId,
      uty: subject.userType,
      ver: subject.emailVerified,
      typ: ACCESS_TOKEN_TYPE,
      // Omitted entirely on an ordinary token rather than sent as `null`: a
      // JWT is copied into logs and browser storage by clients this codebase
      // does not control, and a claim that is absent cannot be misread.
      ...(subject.impersonatedBy === undefined
        ? {}
        : { act: subject.impersonatedBy, imp: true }),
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
  const { sub, sid, uty, ver, jti, exp, typ, act, imp } = payload;

  if (typ !== ACCESS_TOKEN_TYPE) throw new AccessTokenInvalidError('not an access token');
  if (typeof sub !== 'string' || sub.length === 0) {
    throw new AccessTokenInvalidError('token names no subject');
  }
  if (typeof sid !== 'string' || sid.length === 0) {
    throw new AccessTokenInvalidError('token names no session');
  }
  if (typeof uty !== 'string') throw new AccessTokenInvalidError('token names no user type');
  if (typeof exp !== 'number') throw new AccessTokenInvalidError('token has no expiry');

  // Both impersonation claims are required together. A token carrying `imp`
  // without a string `act` is not one this service minted, and the two ways of
  // tolerating it are both wrong: reading it as an ordinary session would drop
  // the banner and the guard's refusal, and reading it as an impersonation with
  // no operator would put an unusable actor id in `admin_audit`. So it is
  // refused, exactly as a token with the wrong `typ` is.
  if (imp !== undefined && (imp !== true || typeof act !== 'string' || act.length === 0)) {
    throw new AccessTokenInvalidError('malformed impersonation claims');
  }

  return {
    userId: sub,
    sessionId: sid,
    userType: uty as UserType,
    emailVerified: ver === true,
    tokenId: typeof jti === 'string' ? jti : '',
    impersonatedBy: imp === true ? (act as string) : null,
    expiresAt: new Date(exp * 1000),
  };
}
