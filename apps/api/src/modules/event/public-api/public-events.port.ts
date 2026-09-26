/**
 * `PUBLIC_EVENTS` — the events the public Events API may read (P91 · `INT-1`,
 * `MON-3`; ADR-118 §6).
 *
 * "Public" is the answer `EventAccess.canView` gives an **anonymous** viewer:
 * not a draft, not an unindexed kind (a Date Event is two people's business),
 * and — when it belongs to a group — an approved, public group. This module
 * owns that rule; the public API only masks what it is handed.
 *
 * The record never carries the online link (P49: lists never carry it, and one
 * decision service decides who may see it), the organizer or anything about
 * who is going. `cancelled` events are included so a copy an integrator keeps
 * can learn that an event it holds will not happen; `archived` ones are not.
 */

import type { PublicApiEvent } from '@jeiger/contracts';

export const PUBLIC_EVENTS = Symbol.for('jeiger:event:public-events');

export interface PublicEventsQuery {
  readonly after: string | null;
  readonly limit: number;
  readonly categoryId?: string | undefined;
  readonly locationId?: string | undefined;
}

export interface PublicEventsPage {
  readonly items: readonly PublicApiEvent[];
  /** Keyset for the next page; `null` on the last one. */
  readonly nextAfter: string | null;
}

export interface PublicEventsPort {
  /** An event an anonymous viewer may see, or `null`. */
  get(id: string): Promise<PublicApiEvent | null>;
  /**
   * A page. Rows a group's visibility hides are dropped after the keyset read,
   * so a page may be shorter than `limit` while `nextAfter` is not `null`.
   */
  list(query: PublicEventsQuery): Promise<PublicEventsPage>;
}
