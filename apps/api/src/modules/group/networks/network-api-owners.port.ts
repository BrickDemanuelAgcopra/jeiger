/**
 * `NETWORK_API_OWNERS` — what the public API must ask about a Pro Network that
 * holds API applications (P100h · `NET-1`, `MON-3`; ADR-138).
 *
 * `networks` is this module's table and `monetization/public-api` may never
 * read it, so three facts leave, batched:
 *
 * - **its state** — only an `approved` network may hold or use credentials
 *   (a suspension is a Trust & Safety decision, and reach over the public API
 *   is reach like any other — q913's reason);
 * - **its founder** (`owner_user_id`) — whose organizer plan sells it
 *   `api.access`, the q917 arrangement for its sponsors (PRD §12 q922); `null`
 *   once that account was erased, which sells nothing;
 * - **its name** — what a billing notification calls it.
 *
 * Who may manage its applications is not here: it is `permission.network.manage`
 * at the network's scope, which `RbacService` already answers.
 */

import type { NetworkStatus } from '@jeiger/contracts';

export interface NetworkApiOwner {
  readonly status: NetworkStatus;
  readonly name: string;
  readonly ownerUserId: string | null;
}

export interface NetworkApiOwnersPort {
  /** An id that names no network is absent from the map. */
  describe(networkIds: readonly string[]): Promise<ReadonlyMap<string, NetworkApiOwner>>;
}

export const NETWORK_API_OWNERS = Symbol.for('jeiger:group:network-api-owners');
