/**
 * "Which topics has this person joined?" — `modules/group`'s answer to
 * `SRCH-4`'s `interest` term (P83c; ADR-093).
 *
 * `GroupSearchContributor`'s sibling on the other contributor seam
 * `modules/search` exposes, and here for the same reason: `group_members` is
 * this module's table and `modules/search` may not read it.
 *
 * ## Only an active membership, and it is not a privacy decision
 *
 * A pending, left, removed or banned membership says nothing about what
 * somebody is interested in *now*, and a pending one says only that they asked.
 * `active` is the one status `GROUP_EVENTS.isActiveMember` answers `true` for,
 * so "a member" means one thing across the module.
 *
 * A **private** group's topics count exactly as much as a public one's, and
 * that is deliberate: nothing about this leaves the process. The topics are
 * hashed into a cursor signature and turned into a `terms` clause that lifts
 * *public* documents a little; no response ever says why a result ranked where
 * it did, and a reader cannot learn what somebody else is in by scrolling. The
 * index-side rule that a private group is not a directory entry
 * (`GroupSearchContributor`) is untouched.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import {
  ViewerAffinityRegistry,
  type ViewerAffinity,
} from '../../search/ranking/viewer-affinity.registry.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import { GroupStore } from '../group.store.js';

/**
 * How many groups one person's affinity is read from.
 *
 * A query bound rather than a product rule, as in the event contributor, and
 * the caller caps the topics again at sixty. Oldest first is what
 * `membershipsOf` returns and what this keeps: a long-standing membership is a
 * better statement of interest than the one somebody joined this morning.
 */
const AFFINITY_GROUP_LIMIT = 40;

@Injectable()
export class GroupAffinityContributor implements OnModuleInit {
  constructor(
    private readonly affinity: ViewerAffinityRegistry,
    private readonly store: GroupStore,
    private readonly topics: TopicService,
  ) {}

  onModuleInit(): void {
    this.affinity.register({
      name: 'group',
      affinityOf: async (userId) => this.affinityOf(userId),
    });
  }

  async affinityOf(userId: string): Promise<ViewerAffinity> {
    const memberships = await this.store.membershipsOf(userId);
    const groupIds = memberships
      .filter((row) => row.status === 'active')
      .map((row) => row.groupId)
      .slice(0, AFFINITY_GROUP_LIMIT);
    if (groupIds.length === 0) return { categoryIds: [], topicIds: [] };

    const assigned = await this.topics.assignedToMany('group', groupIds);
    const topicIds = new Set<string>();
    for (const topics of assigned.values()) {
      for (const topic of topics) topicIds.add(topic.id);
    }

    // No categories, for the reason `EventAffinityContributor` records: a
    // group's category is what kind of group it is, not what it is about.
    return { categoryIds: [], topicIds: [...topicIds] };
  }
}
