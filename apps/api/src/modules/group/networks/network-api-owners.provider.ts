/** `NETWORK_API_OWNERS`, answered from `NetworkStore`. See the port for why these facts and no others leave. */

import { Injectable } from '@nestjs/common';

import type { NetworkApiOwner, NetworkApiOwnersPort } from './network-api-owners.port.js';
import { NetworkStore } from './network.store.js';

@Injectable()
export class NetworkApiOwnersProvider implements NetworkApiOwnersPort {
  constructor(private readonly store: NetworkStore) {}

  async describe(networkIds: readonly string[]): Promise<ReadonlyMap<string, NetworkApiOwner>> {
    const rows = await this.store.findMany([...new Set(networkIds)]);
    return new Map(
      [...rows].map(([id, row]) => [
        id,
        { status: row.status, name: row.name, ownerUserId: row.ownerUserId },
      ]),
    );
  }
}
