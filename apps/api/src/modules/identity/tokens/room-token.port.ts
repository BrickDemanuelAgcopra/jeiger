/**
 * `ROOM_TOKENS` — the short-lived JWT a player carries into a Colyseus room
 * (PDD §9.2; `RPS-2`, P58, ADR-066).
 *
 * PDD §9.2: *"clients join with a short-lived JWT carrying `userId` and
 * `gameId`"*. Minting it needs the Ed25519 signing key, and CLAUDE.md is
 * explicit that no module injects an identity *service* — so this is a port,
 * the `CONTACT_VAULT` / `CREDENTIAL_VAULT` arrangement, and `modules/game`
 * injects the symbol.
 *
 * ## Why this is not an access token with an extra claim
 *
 * An access token opens the whole API. This opens one room, for one game, for a
 * few minutes, and it is handed to a *different deployable* (`apps/game`) which
 * on a bad day is a process JEIGER's own team is debugging with a proxy
 * attached. A token that leaks from there should buy its holder one game of
 * Rock-Paper-Scissors, not somebody's account. The audience is therefore its
 * own (`rps-room`), and `AccessTokenService.verify` refuses it — the two are
 * not interchangeable in either direction.
 *
 * ## Verification is asymmetric on purpose
 *
 * Ed25519, signed by the same key `access-token.service.ts`'s header explains:
 * `apps/game` verifies with the public half and holds nothing that can mint.
 * With an HMAC secret every verifier is also a forger, and the forger here
 * would be the process that reports who won.
 */

/** What the room needs to know about whoever just connected. */
export interface RoomTokenClaims {
  readonly userId: string;
  readonly gameId: string;
}

export interface MintedRoomToken {
  readonly token: string;
  readonly expiresAt: Date;
}

export interface RoomTokenPort {
  /** Mint a token for this player and this game. */
  mint(claims: RoomTokenClaims): Promise<MintedRoomToken>;

  /**
   * Verify one — for the API's own internal endpoints, so `apps/game` can hand
   * back a token it was given and be told whose it is.
   *
   * Throws on every failure, with no detail about which check failed: telling a
   * caller "expired" rather than "bad signature" says their forgery was
   * structurally correct.
   */
  verify(token: string): Promise<RoomTokenClaims>;
}

export const ROOM_TOKENS = Symbol.for('jeiger:identity:room-tokens');
