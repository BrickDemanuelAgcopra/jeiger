/**
 * Verifies the room JWT a player joins with — PDD §9.2, with the **public**
 * Ed25519 key only (P59, ADR-067).
 *
 * `apps/api` mints room tokens (`RoomTokenService`, P58) with the private half
 * of the same key that signs access tokens. This process never holds that half:
 * the server that reports who won must not be able to mint itself a seat.
 *
 * Verifying here as well as asking the API (`/internal/game/rooms/:id/join`)
 * is not duplication. The API answers **which seat**, which needs the database;
 * this answers **is this even ours**, which needs nothing — so a flood of
 * forged or expired tokens is refused at the edge instead of becoming a flood
 * of internal calls.
 *
 * The checks mirror `RoomTokenService.verify` and share its names through
 * `@jeiger/contracts`: issuer, audience `rps-room`, algorithm `EdDSA`, `typ`
 * `rps-room+jwt`, and non-empty `sub` and `gid`. Every failure is the same
 * `RoomTokenRejected`, so a caller cannot learn which check its forgery passed.
 */

import { readFile } from 'node:fs/promises';

import { importSPKI, jwtVerify, type CryptoKey } from 'jose';
import { RPS_ROOM_TOKEN_AUDIENCE, RPS_ROOM_TOKEN_TYPE } from '@jeiger/contracts';

/** The one algorithm a room token may carry — `identity.constants.ts`' `JWT_ALGORITHM`. */
export const ROOM_TOKEN_ALGORITHM = 'EdDSA';

export interface RoomTokenClaims {
  readonly userId: string;
  readonly gameId: string;
}

export class RoomTokenRejected extends Error {
  constructor(readonly detail: string) {
    super('Room token is not valid.');
    this.name = 'RoomTokenRejected';
  }
}

export class RoomTokenVerifier {
  /**
   * @param keys the active public key first, then the previous one during a
   *   rotation (`JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH`).
   */
  constructor(
    private readonly issuer: string,
    private readonly keys: readonly CryptoKey[],
    private readonly now: () => Date = () => new Date(),
  ) {
    if (keys.length === 0) throw new Error('RoomTokenVerifier needs at least one public key');
  }

  /** Read the mounted PEM files. A missing key is a boot failure, not a runtime one. */
  static async fromFiles(input: {
    readonly issuer: string;
    readonly publicKeyPath: string;
    readonly previousPublicKeyPath?: string | undefined;
  }): Promise<RoomTokenVerifier> {
    const paths = [input.publicKeyPath, input.previousPublicKeyPath].filter(
      (path): path is string => path !== undefined && path !== '',
    );
    const keys = await Promise.all(
      paths.map(async (path) => importSPKI(await readFile(path, 'utf8'), ROOM_TOKEN_ALGORITHM)),
    );
    return new RoomTokenVerifier(input.issuer, keys);
  }

  async verify(token: string): Promise<RoomTokenClaims> {
    if (typeof token !== 'string' || token.length === 0) {
      throw new RoomTokenRejected('no token');
    }

    let payload: Record<string, unknown> | undefined;
    /* oxlint-disable no-await-in-loop -- at most two keys, and the retired one
       is only tried when the active one could not have signed the token. */
    for (const key of this.keys) {
      try {
        ({ payload } = await jwtVerify(token, key, {
          issuer: this.issuer,
          audience: RPS_ROOM_TOKEN_AUDIENCE,
          algorithms: [ROOM_TOKEN_ALGORITHM],
          currentDate: this.now(),
        }));
        break;
      } catch {
        // Try the next key.
      }
    }
    /* oxlint-enable no-await-in-loop */
    if (payload === undefined) throw new RoomTokenRejected('no key verified the token');

    if (payload['typ'] !== RPS_ROOM_TOKEN_TYPE) throw new RoomTokenRejected('wrong typ');
    const userId = payload['sub'];
    const gameId = payload['gid'];
    if (typeof userId !== 'string' || userId.length === 0) {
      throw new RoomTokenRejected('sub is missing');
    }
    if (typeof gameId !== 'string' || gameId.length === 0) {
      throw new RoomTokenRejected('gid is missing');
    }
    return { userId, gameId };
  }
}
