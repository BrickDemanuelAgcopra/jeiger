import { Injectable } from '@nestjs/common';

import { GroupStore } from './group.store.js';
import type { OrganizerGroupsPort } from './organizer-groups.port.js';

/** TASK-092f · `ORGANIZER_GROUPS`, answered from this module's own table. */
@Injectable()
export class OrganizerGroupsProvider implements OrganizerGroupsPort {
  constructor(private readonly store: GroupStore) {}

  billableGroupCount(userId: string): Promise<number> {
    return this.store.countBillable(userId);
  }

  async primaryOrganizerOf(groupId: string): Promise<string | null> {
    return (await this.store.findById(groupId))?.primaryOrganizerId ?? null;
  }
}
