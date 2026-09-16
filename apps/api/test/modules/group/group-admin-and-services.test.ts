/**
 * The organizer and administrator consoles, the duplicate detector, the scoped
 * activity read and the one domain event (`GRP-1`, `GRP-3`, `CFG-2`).
 *
 * Five files, and each carries one decision worth pinning:
 *
 *  - **`GroupListingController` is thin on purpose.** Every handler is a
 *    permission, a service call and a presenter — so what this asserts is that
 *    the *right* service call is made: `close` and `restore` are two directions
 *    of one machine, and `DELETE` is soft.
 *  - **`AdminGroupsController` presents the reviewer's evidence** and the
 *    consumer routes do not, because which group the platform thought yours was
 *    a copy of is a moderation posture.
 *  - **`GroupDuplicateService` scores name *and* proximity**, resolves one
 *    centroid per distinct place, and answers "no finding" rather than throwing
 *    — an advisory feature must not be able to refuse a group creation.
 *  - **`GroupActivityService` never hands `AuditService` a free query**: it
 *    assembles the exact `(type, id)` pairs that belong to this group, so a bug
 *    cannot widen into "every row in the table".
 *  - **`GroupEvents` never throws**, because the write is already committed by
 *    the time it runs and a lost event costs a stale index entry.
 */

import { describe, expect, it, vi } from 'vitest';

import { GroupActivityService } from '../../../src/modules/group/activity/group-activity.service.js';
import { AdminGroupsController } from '../../../src/modules/group/admin-groups.controller.js';
import { GroupDuplicateService } from '../../../src/modules/group/approval/group-duplicate.service.js';
import { GroupEvents } from '../../../src/modules/group/group.events.js';
import { GroupListingController } from '../../../src/modules/group/group-listing.controller.js';
import {
  fakeConfig,
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  memberRow,
  ORGANIZER,
  OTHER_GROUP,
} from './support/group-fakes.js';

const ADMIN = 'aaaaaaaa-0000-4000-8000-0000000000aa';
const principal = (id: string) => ({ id }) as never;

function buildListing() {
  const groups = {
    update: vi.fn(async () => groupRow()),
    setTopics: vi.fn(async () => []),
    setPrivacy: vi.fn(async () => groupRow({ visibility: 'private', privacyLocked: true })),
    setStatus: vi.fn(async (_id: string, status: string) => groupRow({ status } as never)),
    transfer: vi.fn(async () => groupRow({ primaryOrganizerId: MEMBER })),
    get: vi.fn(async () => groupRow()),
    topicsOf: vi.fn(async () => []),
  };
  const activity = { page: vi.fn(async () => ({ items: [], nextCursor: null })) };
  return {
    controller: new GroupListingController(groups as never, activity as never),
    groups,
    activity,
  };
}

describe('GroupListingController', () => {
  it('edits through the service and presents as the organizer', async () => {
    const { controller, groups } = buildListing();
    const view = await controller.update(principal(ORGANIZER), { groupId: GROUP }, { name: 'x' });

    expect(groups.update).toHaveBeenCalledWith(GROUP, { name: 'x' }, ORGANIZER);
    // Presented at `organizer`, so nothing is blanked for the person editing it.
    expect(view.hiddenForViewer).toEqual([]);
  });

  it('replaces topics and re-reads the group so the response carries them', async () => {
    const { controller, groups } = buildListing();
    await controller.setTopics(principal(ORGANIZER), { groupId: GROUP }, { topicIds: ['t1'] });

    expect(groups.setTopics).toHaveBeenCalledWith(GROUP, ['t1'], ORGANIZER);
    expect(groups.get).toHaveBeenCalledWith(GROUP);
  });

  it('sets privacy and reports the lock back', async () => {
    const { controller, groups } = buildListing();
    const view = await controller.setPrivacy(
      principal(ORGANIZER),
      { groupId: GROUP },
      {
        visibility: 'private',
        hidden: [],
      },
    );

    expect(groups.setPrivacy).toHaveBeenCalledWith(
      GROUP,
      { visibility: 'private', hidden: [] },
      ORGANIZER,
    );
    expect(view.privacyLocked).toBe(true);
  });

  it.each([
    ['close', 'closed'],
    ['restore', 'approved'],
  ] as const)('%s moves the group to %s', async (handler, status) => {
    // Two directions of one machine, both under `permission.group.close`.
    const { controller, groups } = buildListing();
    await controller[handler](principal(ORGANIZER), { groupId: GROUP });
    expect(groups.setStatus).toHaveBeenCalledWith(GROUP, status, ORGANIZER);
  });

  it('deletes softly and answers no content', async () => {
    const { controller, groups } = buildListing();
    expect(await controller.remove(principal(ORGANIZER), { groupId: GROUP })).toBeUndefined();
    expect(groups.setStatus).toHaveBeenCalledWith(GROUP, 'deleted', ORGANIZER);
  });

  it('transfers without claiming an administrator did it', async () => {
    const { controller, groups } = buildListing();
    await controller.transfer(principal(ORGANIZER), { groupId: GROUP }, { userId: MEMBER });
    expect(groups.transfer).toHaveBeenCalledWith(GROUP, MEMBER, ORGANIZER, false);
  });

  it('pages the activity trail, passing the cursor through as given', async () => {
    const { controller, activity } = buildListing();
    await controller.activityLog({ groupId: GROUP }, 'c1', '10');
    expect(activity.page).toHaveBeenCalledWith(GROUP, { cursor: 'c1', limit: 10 });

    await controller.activityLog({ groupId: GROUP });
    expect(activity.page).toHaveBeenCalledWith(GROUP, {});
  });
});

function buildAdmin(store: FakeGroupStore) {
  const groups = {
    get: vi.fn(async () => (await store.findById(GROUP)) ?? groupRow()),
    topicsOf: vi.fn(async () => []),
    setStatus: vi.fn(async (_id: string, status: string) => groupRow({ status } as never)),
    transfer: vi.fn(async () => groupRow({ primaryOrganizerId: MEMBER })),
  };
  const approvals = { decide: vi.fn(async () => groupRow({ status: 'approved' })) };
  // P55's fourth collaborator: `RbacService`, for `GET :groupId/roles` — the
  // same `assignmentsAt` the organizers' own route reads.
  const rbac = { assignmentsAt: vi.fn(async () => []) };
  return {
    controller: new AdminGroupsController(
      groups as never,
      approvals as never,
      store as never,
      rbac as never,
    ),
    groups,
    approvals,
    rbac,
  };
}

describe('AdminGroupsController', () => {
  it('lists the approval queue', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));
    store.seedGroup(groupRow({ id: OTHER_GROUP, slug: 'x', status: 'approved' }));

    const page = await buildAdmin(store).controller.list({ status: ['pending'] });
    expect(page.total).toBe(1);
  });

  it('shows the reviewer what the scan and the detector found', async () => {
    // The consumer presenter carries none of this; see
    // `group-privacy-and-registries.test.ts`.
    const store = new FakeGroupStore();
    store.seedGroup(
      groupRow({
        status: 'pending',
        duplicateOfId: OTHER_GROUP,
        duplicateScore: 0.94,
        policyFindings: [
          { kind: 'prohibited_term', field: 'name', excerpt: 'scam', confidence: 1 },
        ],
        decisionNote: null,
      }),
    );

    const view = await buildAdmin(store).controller.read({ groupId: GROUP });
    expect(view).toMatchObject({
      duplicateOfId: OTHER_GROUP,
      duplicateScore: 0.94,
      policyFindings: [expect.objectContaining({ kind: 'prohibited_term' })],
    });
  });

  it('decides through the approval service', async () => {
    const { controller, approvals } = buildAdmin(new FakeGroupStore());
    await controller.decide(
      principal(ADMIN),
      { groupId: GROUP },
      {
        decision: 'approve',
        note: 'Fine',
      },
    );
    expect(approvals.decide).toHaveBeenCalledWith(GROUP, 'approve', ADMIN, 'Fine');
  });

  it('moves the status as an administrator, which the audit row records', async () => {
    const { controller, groups } = buildAdmin(new FakeGroupStore());
    await controller.setStatus(principal(ADMIN), { groupId: GROUP }, { status: 'suspended' });

    expect(groups.setStatus).toHaveBeenCalledWith(GROUP, 'suspended', ADMIN, {
      note: null,
      byAdmin: true,
    });
  });

  it('force-transfers, and says it was forced', async () => {
    const { controller, groups } = buildAdmin(new FakeGroupStore());
    await controller.transfer(principal(ADMIN), { groupId: GROUP }, { userId: MEMBER });
    expect(groups.transfer).toHaveBeenCalledWith(GROUP, MEMBER, ADMIN, true);
  });
});

const BERLIN = { latitude: 52.52, longitude: 13.405 };
const NEAR = { latitude: 52.6, longitude: 13.5 };
const TOKYO = { latitude: 35.68, longitude: 139.69 };

function buildDuplicates(
  candidates: { id: string; name: string; locationId: string | null }[],
  centroids: Record<string, { latitude: number; longitude: number } | null>,
) {
  const store = new FakeGroupStore();
  store.duplicates = candidates;
  const locations = {
    get: vi.fn(async (id: string) => {
      if (!(id in centroids)) throw new Error('no such location');
      return { id, centroid: centroids[id] };
    }),
  };
  return {
    service: new GroupDuplicateService(store as never, locations as never, fakeConfig() as never),
    locations,
  };
}

describe('GroupDuplicateService (feature map §10)', () => {
  it('finds a near-identical name in the same catchment', async () => {
    const { service } = buildDuplicates(
      [{ id: OTHER_GROUP, name: 'Tuesday Bakers', locationId: 'l2' }],
      {
        l1: BERLIN,
        l2: NEAR,
      },
    );

    expect(await service.check({ name: 'Tuesday Bakers', locationId: 'l1' })).toMatchObject({
      groupId: OTHER_GROUP,
      score: { verdict: 'review' },
    });
  });

  it('does not find the same name in another country', async () => {
    const { service } = buildDuplicates(
      [{ id: OTHER_GROUP, name: 'Tuesday Bakers', locationId: 'l2' }],
      {
        l1: BERLIN,
        l2: TOKYO,
      },
    );

    expect(await service.check({ name: 'Tuesday Bakers', locationId: 'l1' })).toBeUndefined();
  });

  it('resolves one centroid per distinct place, not one per candidate', async () => {
    const { service, locations } = buildDuplicates(
      [
        { id: 'b1', name: 'Tuesday Bakers', locationId: 'l2' },
        { id: 'b2', name: 'Tuesday Bakers', locationId: 'l2' },
        { id: 'b3', name: 'Tuesday Bakers', locationId: 'l2' },
      ],
      { l1: BERLIN, l2: NEAR },
    );

    await service.check({ name: 'Tuesday Bakers', locationId: 'l1' });
    // "Book Club" in one city returns two hundred candidates pinned to a
    // handful of places.
    expect(locations.get).toHaveBeenCalledTimes(2);
  });

  it('answers nothing when the query returned nothing', async () => {
    const { service } = buildDuplicates([], {});
    expect(await service.check({ name: 'Tuesday Bakers', locationId: null })).toBeUndefined();
  });

  it('treats a location that has gone as unknown rather than as near', async () => {
    const { service } = buildDuplicates(
      [{ id: OTHER_GROUP, name: 'Tuesday Bakers', locationId: 'gone' }],
      {
        l1: BERLIN,
      },
    );

    expect(await service.check({ name: 'Tuesday Bakers', locationId: 'l1' })).toBeUndefined();
  });

  it('never refuses a group because it could not run', async () => {
    // An advisory feature that could take a create down would be an outage
    // caused by something whose whole job is to be helpful.
    const store = new FakeGroupStore();
    store.duplicateCandidates = vi.fn(async () => {
      throw new Error('database unavailable');
    }) as never;

    const service = new GroupDuplicateService(
      store as never,
      { get: vi.fn() } as never,
      fakeConfig() as never,
    );

    expect(await service.check({ name: 'Tuesday Bakers', locationId: null })).toBeUndefined();
  });
});

describe('GroupActivityService', () => {
  it('asks only for the rows that belong to this group', async () => {
    const store = new FakeGroupStore();
    store.seedMember(memberRow({ id: 'm1' }));
    const audit = { page: vi.fn(async () => ({ items: [], nextCursor: null })) };
    const rbac = { assignmentsAt: vi.fn(async () => [{ id: 'g1', userId: ORGANIZER }]) };

    await new GroupActivityService(store as never, rbac as never, audit as never).page(GROUP);

    // `AuditQuery.entityRefs` refuses an empty list by answering nothing rather
    // than dropping the filter, so a bug here cannot widen into "every row".
    expect(audit.page).toHaveBeenCalledWith({
      entityRefs: [
        { entityType: 'group', entityId: GROUP },
        { entityType: 'group_member', entityId: 'm1' },
        { entityType: 'role_assignment', entityId: 'g1' },
      ],
    });
  });

  it('passes a cursor and a limit through when it is given them', async () => {
    const audit = { page: vi.fn(async () => ({ items: [], nextCursor: null })) };
    const service = new GroupActivityService(
      new FakeGroupStore() as never,
      { assignmentsAt: vi.fn(async () => []) } as never,
      audit as never,
    );

    await service.page(GROUP, { cursor: 'c1', limit: 5 });
    expect(audit.page).toHaveBeenCalledWith({
      entityRefs: [{ entityType: 'group', entityId: GROUP }],
      cursor: 'c1',
      limit: 5,
    });
  });
});

describe('GroupEvents', () => {
  it('publishes `group.updated` with the change and no group content', async () => {
    const publisher = { publish: vi.fn(async () => undefined) };
    await new GroupEvents(publisher as never).updated({
      groupId: GROUP,
      change: 'privacy',
      actorId: ORGANIZER,
    });

    expect(publisher.publish).toHaveBeenCalledWith({
      name: 'group.updated',
      actor: { type: 'user', id: ORGANIZER },
      subject: { type: 'group', id: GROUP },
      // Not the name, not the description, not who joined: a private group's
      // membership is exactly the thing §10 hides.
      payload: { groupId: GROUP, change: 'privacy' },
    });
  });

  it('attributes an administrator’s change and a system one correctly', async () => {
    const publisher = { publish: vi.fn(async () => undefined) };
    const events = new GroupEvents(publisher as never);

    await events.updated({ groupId: GROUP, change: 'status', actorId: ADMIN, byAdmin: true });
    expect(publisher.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ actor: { type: 'admin', id: ADMIN } }),
    );

    await events.updated({ groupId: GROUP, change: 'status', actorId: null });
    expect(publisher.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ actor: { type: 'system' } }),
    );
  });

  it('never throws — the write is already committed by the time it runs', async () => {
    const publisher = {
      publish: vi.fn(async () => {
        throw new Error('redis unavailable');
      }),
    };

    // A lost event costs a stale index entry until the next reindex, not a
    // wrong group.
    await expect(
      new GroupEvents(publisher as never).updated({ groupId: GROUP, change: 'group' }),
    ).resolves.toBeUndefined();
  });
});
