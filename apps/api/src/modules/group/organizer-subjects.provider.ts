/** `ORGANIZER_SUBJECTS`, answered from `GroupStore` and `NetworkStore`. See the port for why these two facts. */

import { Injectable } from '@nestjs/common';

import type { OrganizerSubjectsPort } from '../entitlement/can/organizer-subject.js';
import { GroupStore } from './group.store.js';
import { NetworkStore } from './networks/network.store.js';

@Injectable()
export class OrganizerSubjectsProvider implements OrganizerSubjectsPort {
  constructor(
    private readonly groups: GroupStore,
    private readonly networks: NetworkStore,
  ) {}

  async primaryOrganizerOf(groupId: string): Promise<string | null | undefined> {
    const row = await this.groups.findById(groupId);
    return row === undefined ? undefined : row.primaryOrganizerId;
  }

  async founderOf(networkId: string): Promise<string | null | undefined> {
    const row = await this.networks.findById(networkId);
    return row === undefined ? undefined : row.ownerUserId;
  }
}
