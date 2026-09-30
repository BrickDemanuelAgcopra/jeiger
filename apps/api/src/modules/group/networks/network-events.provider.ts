/**
 * `NETWORK_EVENTS`, answered from `NetworkStore`. See the port for why these
 * questions and no others leave the module.
 */

import { Injectable } from '@nestjs/common';

import type { NetworkRow } from './network.entity.js';
import type { NetworkEventContext, NetworkEventsPort } from './network-events.port.js';
import { NetworkStore } from './network.store.js';

@Injectable()
export class NetworkEventsProvider implements NetworkEventsPort {
  constructor(private readonly store: NetworkStore) {}

  async contextFor(networkId: string): Promise<NetworkEventContext | undefined> {
    const row = await this.store.findById(networkId);
    return row === undefined ? undefined : toContext(row);
  }

  async contextsFor(
    networkIds: readonly string[],
  ): Promise<ReadonlyMap<string, NetworkEventContext>> {
    const rows = await this.store.findMany([...new Set(networkIds)]);
    return new Map([...rows].map(([id, row]) => [id, toContext(row)]));
  }

  async activeGroupIds(networkId: string): Promise<readonly string[]> {
    const memberships = await this.store.membershipsOf(networkId, ['active']);
    return memberships.map((membership) => membership.groupId);
  }
}

function toContext(row: NetworkRow): NetworkEventContext {
  return { status: row.status, name: row.name };
}
