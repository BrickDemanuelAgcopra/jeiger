/**
 * `NETWORK_EVENTS` — what `modules/event` must ask about a Pro Network to run
 * a network event (P100b · `NET-1`, `EVT-1`; ADR-136).
 *
 * `GROUP_EVENTS`' twin, and for the same reason: `networks` and
 * `network_groups` are this module's tables, and the event module may never
 * read them. Two questions leave:
 *
 * - **"what state is this network in, and what is it called"** — an event of a
 *   network that is not approved is visible to its editors alone (the group
 *   rule: a suspension is a Trust & Safety decision), and the announcement
 *   names the network;
 * - **"which groups are active in it"** — a network event may run only in the
 *   network's own groups, checked when it is created and again when it is
 *   published.
 *
 * Whether somebody may create or edit a network event is not here: it is
 * `permission.event.create` / `.edit` at the network's scope, which
 * `RbacService` already answers.
 */

import type { NetworkStatus } from '@jeiger/contracts';

export interface NetworkEventContext {
  readonly status: NetworkStatus;
  readonly name: string;
}

export interface NetworkEventsPort {
  /** The network's state, or `undefined` for an id that names no network. */
  contextFor(networkId: string): Promise<NetworkEventContext | undefined>;
  /** Batched, for the indexer. An unknown id is absent from the map. */
  contextsFor(networkIds: readonly string[]): Promise<ReadonlyMap<string, NetworkEventContext>>;
  /** The groups `active` in the network now, whatever their own status. */
  activeGroupIds(networkId: string): Promise<readonly string[]>;
}

export const NETWORK_EVENTS = Symbol.for('jeiger:group:network-events');
