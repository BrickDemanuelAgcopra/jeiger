/**
 * Privacy as the API applies it, and the four registrations this module makes
 * into other modules (`GRP-1`, `GRP-2`, `AUTH-6`, `TS-2`, `MED-1`).
 *
 * `packages/contracts/test/group.test.ts` pins `groupVisibilityFor` as a pure
 * function. This pins the three places it is *used*, which is where a leak
 * would happen:
 *
 *  - **the presenter blanks what §10 says to hide**, and nulls the member count
 *    rather than zeroing it — zero is a claim about the group, and telling an
 *    outsider that a hidden community has no members is a lie rather than a
 *    withholding;
 *  - **the media contributor asks about albums**, which is the one hide option
 *    that changes who may see a file rather than a field;
 *  - **going private is one-way**, refused by the service as well as by the
 *    database CHECK.
 *
 * And the three contributors, each of which fills a seam that has been
 * answering "nothing" since P17, P21 or P25:
 *
 *  - **erasure deletes memberships and *releases* groups**, because a group is
 *    a community with other people in it and deleting somebody's account must
 *    not delete the walking club forty people belong to;
 *  - **`trust.action` finally lands**, so `suspend_group` stops being recorded
 *    and never carried out;
 *  - **the queue joins §31's board** under the permission that opens it.
 */

import { describe, expect, it, vi } from 'vitest';
import { GROUP_HIDDEN_SECTIONS } from '@jeiger/contracts';

import { GroupDataRightsContributor } from '../../../src/modules/group/group-data-rights.contributor.js';
import { GroupQueueContributor } from '../../../src/modules/group/approval/group-queue.contributor.js';
import { toGroupResponse } from '../../../src/modules/group/dto/group-response.dto.js';
import { GroupMediaOwnerContributor } from '../../../src/modules/group/media/group-media-owner.contributor.js';
import { GroupEnforcementListener } from '../../../src/modules/group/trust/group-enforcement.listener.js';
import {
  GroupRejectedError,
  GroupService,
} from '../../../src/modules/group/listing/group.service.js';
import {
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  memberRow,
  ORGANIZER,
  OUTSIDER,
} from './support/group-fakes.js';

const ADMIN = 'aaaaaaaa-0000-4000-8000-0000000000aa';

/** A `trust.action` envelope, as the bus delivers it. */
const envelope = (payload: Record<string, unknown>) =>
  ({
    id: 'e1',
    version: 1,
    occurredAt: new Date().toISOString(),
    name: 'trust.action',
    actor: { type: 'admin', id: ADMIN },
    subject: { type: 'group', id: GROUP },
    payload,
  }) as never;

function groupService(store: FakeGroupStore) {
  return new GroupService(
    fakeDataSource(),
    store as never,
    fakeConfig() as never,
    { grant: vi.fn(), revoke: vi.fn(), assignmentsAt: vi.fn(async () => []) } as never,
    fakeAudit() as never,
    { updated: vi.fn(async () => undefined) } as never,
    { get: vi.fn() } as never,
    { assign: vi.fn(), assignedTo: vi.fn(async () => []) } as never,
    { ancestors: vi.fn(async () => []), get: vi.fn() } as never,
  );
}

/** A `GroupMediaOwnerContributor` whose RBAC answers `may` to everything. */
function buildMediaOwner(store: FakeGroupStore, may: boolean, memberOf = false) {
  const registry = { register: vi.fn() };
  const rbac = { can: vi.fn(async () => may) };
  const contributor = new GroupMediaOwnerContributor(
    registry as never,
    rbac as never,
    store as never,
  );
  if (memberOf) store.seedMember(memberRow({ status: 'active' }));
  return { contributor, registry, rbac };
}

function buildDataRights(store: FakeGroupStore) {
  const registry = { register: vi.fn() };
  const contributor = new GroupDataRightsContributor(
    fakeDataSource(),
    store as never,
    registry as never,
  );
  return { contributor, registry };
}

function buildListener(store: FakeGroupStore) {
  const service = groupService(store);
  return { listener: new GroupEnforcementListener(service), service };
}

/**
 * What a registry was actually handed, or a loud failure.
 *
 * A `calls[0]?.[0] as T` would resolve to `undefined` and then throw a
 * `TypeError` several lines later, naming the wrong thing.
 */
function registered<T>(registry: { register: { mock: { calls: unknown[][] } } }): T {
  const first = registry.register.mock.calls[0]?.[0];
  if (first === undefined) throw new Error('nothing was registered');
  return first as T;
}

describe('the presenter applies §10’s hide options', () => {
  const privateAll = groupRow({
    visibility: 'private',
    privacyLocked: true,
    hiddenSections: [...GROUP_HIDDEN_SECTIONS],
    memberCount: 12,
  });

  it('blanks the description, the location and the member count for an outsider', () => {
    const view = toGroupResponse(
      groupRow({ ...privateAll, locationId: 'l1' } as never),
      'outsider',
    );

    expect(view.description).toBeNull();
    expect(view.locationId).toBeNull();
    // Null, not zero. Zero is a claim about the group.
    expect(view.memberCount).toBeNull();
    expect(view.hiddenForViewer).toEqual([...GROUP_HIDDEN_SECTIONS]);
  });

  it('shows a member everything, because a member is inside the group', () => {
    const view = toGroupResponse(privateAll, 'member');

    expect(view.description).toBe(privateAll.description);
    expect(view.memberCount).toBe(12);
    expect(view.hiddenForViewer).toEqual([]);
  });

  it('sends the configured hide options to an organizer only (P51)', () => {
    // An organizer's `hiddenForViewer` is always empty, so the console needs
    // the configuration itself to show which options are set.
    expect(toGroupResponse(privateAll, 'organizer').hiddenSections).toEqual([
      ...GROUP_HIDDEN_SECTIONS,
    ]);
    expect(toGroupResponse(privateAll, 'member')).not.toHaveProperty('hiddenSections');
    expect(toGroupResponse(privateAll, 'outsider')).not.toHaveProperty('hiddenSections');
  });

  it('reports the hidden sections even while blanking them', () => {
    // So a client renders "the organizers have hidden this" rather than an
    // empty section that looks broken.
    const view = toGroupResponse(
      groupRow({ visibility: 'private', hiddenSections: ['discussions'] }),
      'outsider',
    );
    expect(view.hiddenForViewer).toEqual(['discussions']);
  });

  it('never carries the reviewer’s evidence to a consumer', () => {
    // Which group the platform thought yours was a copy of, and which words a
    // scan flagged, are a moderation posture.
    const view = toGroupResponse(
      groupRow({ duplicateOfId: 'b9', duplicateScore: 0.99, decisionNote: 'Too similar' }),
      'organizer',
    );

    expect(JSON.stringify(view)).not.toContain('duplicate');
    expect(JSON.stringify(view)).not.toContain('Too similar');
  });
});

describe('going private is one-way (§10, "permanent privacy change")', () => {
  it('locks the group as it narrows', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'public', privacyLocked: false }));
    const service = groupService(store);

    const row = await service.setPrivacy(GROUP, { visibility: 'private', hidden: [] }, ORGANIZER);
    expect(row).toMatchObject({ visibility: 'private', privacyLocked: true });
  });

  it('refuses the way back', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', privacyLocked: true }));
    const service = groupService(store);

    await expect(
      service.setPrivacy(GROUP, { visibility: 'public', hidden: [] }, ORGANIZER),
    ).rejects.toMatchObject({ reason: 'privacy_locked' });
  });

  it('still lets the hide options change in either direction', async () => {
    // The settings of privacy are not privacy itself; only the public→private
    // step is permanent.
    const store = new FakeGroupStore();
    store.seedGroup(
      groupRow({ visibility: 'private', privacyLocked: true, hiddenSections: ['albums'] }),
    );
    const service = groupService(store);

    const row = await service.setPrivacy(
      GROUP,
      { visibility: 'private', hidden: ['member_list'] },
      ORGANIZER,
    );
    expect(row.hiddenSections).toEqual(['member_list']);
  });
});

describe('GroupMediaOwnerContributor (MED-1)', () => {
  it('claims the `group` owner type, which has 403’d every upload since P17', () => {
    const { contributor, registry } = buildMediaOwner(new FakeGroupStore(), true);
    contributor.onModuleInit();

    expect(registry.register).toHaveBeenCalledWith(expect.objectContaining({ ownerType: 'group' }));
  });

  it('refuses an upload against a group that does not exist', async () => {
    const { contributor } = buildMediaOwner(new FakeGroupStore(), true);
    expect(await contributor.canManage({ id: ORGANIZER } as never, GROUP)).toBe(false);
  });

  it('lets anybody holding `permission.group.edit` manage the gallery', async () => {
    // Not "is this the primary organizer": §10 gives Co-Organizers the group's
    // content, and an assistant uploading last Saturday's walk is the ordinary
    // case.
    const store = new FakeGroupStore();
    store.seedGroup();
    const { contributor, rbac } = buildMediaOwner(store, true);

    expect(await contributor.canManage({ id: ORGANIZER } as never, GROUP)).toBe(true);
    expect(rbac.can).toHaveBeenCalledWith(ORGANIZER, 'permission.group.edit', GROUP);
  });

  it('hides a private group’s albums from an outsider and shows them to a member', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', hiddenSections: ['albums'] }));

    const outsider = buildMediaOwner(store, false);
    expect(await outsider.contributor.isVisible({ id: OUTSIDER } as never, GROUP)).toBe(false);

    const member = buildMediaOwner(store, false, true);
    expect(await member.contributor.isVisible({ id: MEMBER } as never, GROUP)).toBe(true);
  });

  it('never treats an anonymous viewer as a member', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', hiddenSections: ['albums'] }));
    const { contributor } = buildMediaOwner(store, false);

    expect(await contributor.isVisible(null, GROUP)).toBe(false);
  });

  it('shows a public group’s albums to anybody, signed in or not', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'public' }));
    const { contributor } = buildMediaOwner(store, false);

    expect(await contributor.isVisible(null, GROUP)).toBe(true);
  });

  it('hides everything about a group that is not approved', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));
    const { contributor } = buildMediaOwner(store, false);

    expect(await contributor.isVisible({ id: OUTSIDER } as never, GROUP)).toBe(false);
  });
});

describe('GroupDataRightsContributor (AUTH-6)', () => {
  it('registers under `group` with both halves of the obligation', () => {
    const { contributor, registry } = buildDataRights(new FakeGroupStore());
    contributor.onModuleInit();

    const contract = registered<Record<string, unknown>>(registry);
    expect(contract['name']).toBe('group');
    expect(typeof contract['erase']).toBe('function');
    expect(typeof contract['exportFor']).toBe('function');
  });

  it('deletes memberships and releases groups rather than deleting them', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: MEMBER, memberCount: 3 }));
    store.seedMember(memberRow({ status: 'active' }));
    const { contributor, registry } = buildDataRights(store);
    contributor.onModuleInit();

    const { erase } = registered<{ erase: (id: string) => Promise<unknown> }>(registry);
    const outcome = (await erase(MEMBER)) as {
      removed: Record<string, number>;
      retained: Record<string, number>;
    };

    // A group is a community with other people in it.
    expect(outcome).toEqual({ removed: { group_members: 1 }, retained: { groups: 1 } });
    const group = await store.findById(GROUP);
    expect(group).toMatchObject({ status: 'approved', primaryOrganizerId: null, createdBy: null });
  });

  it('decrements the member count for every active row it removes', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ memberCount: 3 }));
    store.seedMember(memberRow({ status: 'active' }));
    const { contributor, registry } = buildDataRights(store);
    contributor.onModuleInit();

    await registered<{ erase: (id: string) => Promise<unknown> }>(registry).erase(MEMBER);

    expect((await store.findById(GROUP))?.memberCount).toBe(2);
  });

  it('leaves the count alone for a membership that was not active', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ memberCount: 3 }));
    store.seedMember(memberRow({ status: 'banned' }));
    const { contributor, registry } = buildDataRights(store);
    contributor.onModuleInit();

    await registered<{ erase: (id: string) => Promise<unknown> }>(registry).erase(MEMBER);

    expect((await store.findById(GROUP))?.memberCount).toBe(3);
  });

  it('is idempotent — a redelivered erasure finds nothing left to do', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ memberCount: 1 }));
    store.seedMember(memberRow({ status: 'active' }));
    const { contributor, registry } = buildDataRights(store);
    contributor.onModuleInit();
    const { erase } = registered<{ erase: (id: string) => Promise<unknown> }>(registry);

    await erase(MEMBER);
    expect(await erase(MEMBER)).toEqual({
      removed: { group_members: 0 },
      retained: { groups: 0 },
    });
    // And the count did not go negative on the second pass.
    expect((await store.findById(GROUP))?.memberCount).toBe(0);
  });

  it('exports the answers somebody gave and the groups they run', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: MEMBER }));
    store.seedMember(memberRow({ answers: { q1: 'Because bread' }, customTitle: 'Founder' }));
    const { contributor, registry } = buildDataRights(store);
    contributor.onModuleInit();

    const section = (await registered<{ exportFor: (id: string) => Promise<unknown> }>(
      registry,
    ).exportFor(MEMBER)) as { memberships: unknown[]; organizedGroups: unknown[] };

    expect(section.memberships[0]).toMatchObject({
      groupId: GROUP,
      customTitle: 'Founder',
      answers: { q1: 'Because bread' },
    });
    expect(section.organizedGroups[0]).toMatchObject({ groupId: GROUP, slug: 'tuesday-bakers' });
  });
});

describe('GroupEnforcementListener (TS-2)', () => {
  it('suspends and closes, and ignores every other action', async () => {
    for (const [action, status] of [
      ['suspend_group', 'suspended'],
      ['close_group', 'closed'],
    ] as const) {
      const store = new FakeGroupStore();
      store.seedGroup(groupRow({ status: 'approved' }));
      const { listener } = buildListener(store);

      // oxlint-disable-next-line no-await-in-loop -- two independent cases
      await listener.handle(
        envelope({ action, targetType: 'group', targetId: GROUP, actorId: ADMIN, reason: 'Spam' }),
      );
      // oxlint-disable-next-line no-await-in-loop
      expect((await store.findById(GROUP))?.status).toBe(status);
    }
  });

  it('leaves a group alone for an action that is not its own', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'approved' }));
    const { listener } = buildListener(store);

    await listener.handle(
      envelope({ action: 'ban_user', targetType: 'group', targetId: GROUP, actorId: ADMIN }),
    );
    expect((await store.findById(GROUP))?.status).toBe('approved');
  });

  it('refuses an action that named something other than a group', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'approved' }));
    const { listener } = buildListener(store);

    await listener.handle(
      envelope({ action: 'suspend_group', targetType: 'user', targetId: GROUP, actorId: ADMIN }),
    );
    expect((await store.findById(GROUP))?.status).toBe('approved');
  });

  it('refuses an enforcement attributed to nobody', async () => {
    // `setStatus` writes an `admin_audit` row naming who decided.
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'approved' }));
    const { listener } = buildListener(store);

    await listener.handle(
      envelope({ action: 'suspend_group', targetType: 'group', targetId: GROUP }),
    );
    expect((await store.findById(GROUP))?.status).toBe('approved');
  });

  it('swallows a redelivery rather than leaving the message unacknowledged', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'approved' }));
    const { listener } = buildListener(store);
    const message = envelope({
      action: 'suspend_group',
      targetType: 'group',
      targetId: GROUP,
      actorId: ADMIN,
    });

    await listener.handle(message);
    // A throw here would leave the message redelivered for ever behind a
    // failure that will not change.
    await expect(listener.handle(message)).resolves.toBeUndefined();
    expect((await store.findById(GROUP))?.status).toBe('suspended');
  });

  it('does not throw when the group has gone', async () => {
    const { listener } = buildListener(new FakeGroupStore());

    await expect(
      listener.handle(
        envelope({
          action: 'close_group',
          targetType: 'group',
          targetId: GROUP,
          actorId: ADMIN,
        }),
      ),
    ).resolves.toBeUndefined();
  });
});

describe('GroupQueueContributor (feature map §31 row 5)', () => {
  it('registers §10’s queue under the permission that opens it', () => {
    const registry = { register: vi.fn() };
    const approvals = { pendingCount: vi.fn(async () => 4) };
    new GroupQueueContributor(registry as never, approvals as never).onModuleInit();

    expect(registry.register).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: 'group_approvals',
        // Not `permission.case.work`: a count is a disclosure of how much work
        // exists on a desk a Content Moderator has no business looking at.
        permission: 'permission.community.manage',
      }),
    );
  });

  it('is inert in a process with no moderation board', () => {
    // `TrustModule` is absent from the `indexer` root, and a required
    // dependency would make that process fail to boot for want of a board it
    // could never render.
    const approvals = { pendingCount: vi.fn() };
    expect(() =>
      new GroupQueueContributor(undefined, approvals as never).onModuleInit(),
    ).not.toThrow();
    expect(approvals.pendingCount).not.toHaveBeenCalled();
  });
});

describe('the service’s own refusals', () => {
  it('is a 404 for a group that does not exist', async () => {
    const service = groupService(new FakeGroupStore());
    await expect(service.get(GROUP)).rejects.toBeInstanceOf(GroupRejectedError);
  });
});
