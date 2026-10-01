/**
 * The small read ports this module offers others, each a thin projection over
 * `GroupStore`: `GROUP_EVENTS` (context, batched and deduplicated; active
 * membership), `ORGANIZER_GROUPS`, the viewer-affinity contributor (active
 * memberships only, topics only, never categories) and the analytics source
 * (four metrics from four grouped counts, with a zero count dropped).
 */

import { describe, expect, it, vi } from 'vitest';

import { GroupAnalyticsSource } from '../../../src/modules/group/analytics/group-analytics.source.js';
import { GroupEventsProvider } from '../../../src/modules/group/group-events.provider.js';
import { OrganizerGroupsProvider } from '../../../src/modules/group/organizer-groups.provider.js';
import { GroupAffinityContributor } from '../../../src/modules/group/search/group-affinity.contributor.js';
import {
  GROUP,
  MEMBER,
  ORGANIZER,
  OTHER_GROUP,
  groupRow,
  memberRow,
} from './support/group-fakes.js';

describe('GroupEventsProvider', () => {
  it('projects one group, or nothing for a miss', async () => {
    const provider = new GroupEventsProvider({
      findById: async (id: string) => (id === GROUP ? groupRow() : undefined),
    } as never);
    expect(await provider.contextFor(GROUP)).toEqual({
      status: 'approved',
      visibility: 'public',
      name: 'Tuesday Bakers',
      slug: 'tuesday-bakers',
    });
    expect(await provider.contextFor(OTHER_GROUP)).toBeUndefined();
  });

  it('asks for a batch once per id', async () => {
    const findMany = vi.fn(async () => new Map([[GROUP, groupRow()]]));
    const provider = new GroupEventsProvider({ findMany } as never);
    const contexts = await provider.contextsFor([GROUP, GROUP, OTHER_GROUP]);
    expect(findMany).toHaveBeenCalledWith([GROUP, OTHER_GROUP]);
    expect([...contexts.keys()]).toEqual([GROUP]);
  });

  it('answers active membership', async () => {
    const provider = new GroupEventsProvider({
      activeMemberIds: async () => [MEMBER],
      member: async (_group: string, userId: string) =>
        userId === MEMBER
          ? memberRow()
          : userId === ORGANIZER
            ? memberRow({ status: 'pending' })
            : undefined,
    } as never);
    expect(await provider.activeMemberIds(GROUP)).toEqual([MEMBER]);
    expect(await provider.isActiveMember(GROUP, MEMBER)).toBe(true);
    expect(await provider.isActiveMember(GROUP, ORGANIZER)).toBe(false);
    expect(await provider.isActiveMember(GROUP, 'nobody')).toBe(false);
  });
});

describe('OrganizerGroupsProvider', () => {
  it('counts billable groups and names the primary organizer', async () => {
    const provider = new OrganizerGroupsProvider({
      countBillable: async () => 2,
      findById: async (id: string) =>
        id === GROUP
          ? groupRow()
          : id === OTHER_GROUP
            ? groupRow({ primaryOrganizerId: null })
            : undefined,
    } as never);
    expect(await provider.billableGroupCount(ORGANIZER)).toBe(2);
    expect(await provider.primaryOrganizerOf(GROUP)).toBe(ORGANIZER);
    expect(await provider.primaryOrganizerOf(OTHER_GROUP)).toBeNull();
    expect(await provider.primaryOrganizerOf('missing')).toBeNull();
  });
});

describe('GroupAffinityContributor', () => {
  it('registers itself and answers the topics of active groups only', async () => {
    const registry = { register: vi.fn() };
    const assignedToMany = vi.fn(
      async () =>
        new Map([
          [GROUP, [{ id: 't1' }, { id: 't2' }]],
          [OTHER_GROUP, [{ id: 't2' }]],
        ]),
    );
    const contributor = new GroupAffinityContributor(
      registry as never,
      {
        membershipsOf: async () => [
          memberRow({ groupId: GROUP }),
          memberRow({ groupId: OTHER_GROUP }),
          memberRow({ groupId: 'left', status: 'left' }),
        ],
      } as never,
      { assignedToMany } as never,
    );
    contributor.onModuleInit();
    const registered = registry.register.mock.calls[0]?.[0] as {
      name: string;
      affinityOf: (userId: string) => Promise<unknown>;
    };
    expect(registered.name).toBe('group');

    expect(await registered.affinityOf(MEMBER)).toEqual({
      categoryIds: [],
      topicIds: ['t1', 't2'],
    });
    expect(assignedToMany).toHaveBeenCalledWith('group', [GROUP, OTHER_GROUP]);
  });

  it('asks nothing for somebody in no group', async () => {
    const assignedToMany = vi.fn();
    const contributor = new GroupAffinityContributor(
      { register: vi.fn() } as never,
      { membershipsOf: async () => [memberRow({ status: 'pending' })] } as never,
      { assignedToMany } as never,
    );
    expect(await contributor.affinityOf(MEMBER)).toEqual({ categoryIds: [], topicIds: [] });
    expect(assignedToMany).not.toHaveBeenCalled();
  });
});

describe('GroupAnalyticsSource', () => {
  it('registers, and turns four counts into facts, dropping zeros', async () => {
    const answers = [
      [{ value: '3' }],
      [
        { group_id: GROUP, value: '2' },
        { group_id: OTHER_GROUP, value: '0' },
      ],
      [{ group_id: GROUP, value: '1' }],
      [{ group_id: GROUP, value: '9' }],
      [{ network_id: 'n', members: '5', joined: '2', left_count: '0' }],
      [{ network_id: 'n', value: '2' }],
    ];
    const query = vi.fn(async (_sql: string, _values: unknown[]) => answers.shift());
    const registry = { register: vi.fn() };
    const source = new GroupAnalyticsSource(registry as never, { query } as never);
    source.onModuleInit();
    const registered = registry.register.mock.calls[0]?.[0] as {
      name: string;
      factsFor: (from: Date, until: Date) => Promise<{ metric: string; value: number }[]>;
    };
    expect(registered.name).toBe('group');

    const from = new Date('2026-09-01T00:00:00Z');
    const until = new Date('2026-09-02T00:00:00Z');
    const facts = await registered.factsFor(from, until);

    const byMetric = new Map<string, number[]>();
    for (const fact of facts) {
      byMetric.set(fact.metric, [...(byMetric.get(fact.metric) ?? []), fact.value]);
    }
    expect(byMetric.get('groups.created')).toContain(3);
    expect(byMetric.get('group.members_joined')).toEqual(expect.arrayContaining([2]));
    expect(byMetric.get('group.members_joined')).not.toContain(0);
    expect(byMetric.get('group.members_left')).toContain(1);
    expect(byMetric.get('group.members')).toContain(9);
    expect(byMetric.get('network.members')).toEqual([5]);
    expect(byMetric.get('network.members_left')).toBeUndefined();
    // The levels are as of the end of the window, so they bind `until` alone.
    expect(query.mock.calls[3]?.[1]).toEqual([until]);
    expect(query.mock.calls[5]?.[1]).toEqual([until]);
  });
});
