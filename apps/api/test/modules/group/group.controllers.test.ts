/**
 * The four group controllers, and the five decisions they make that no service
 * makes for them (`GRP-1`..`GRP-3`).
 *
 *  - **`POST /groups` reads the ceiling off the guard's own decision.** The
 *    `masonry.featured.buy` shape: the route carries `@Requires('groups.max')`,
 *    the guard resolves the limit, and the controller passes it down so nothing
 *    resolves the capability twice. A controller that ignored the decision
 *    would let every plan create groups without limit.
 *  - **A group nobody may see is a 404, never a 403.** A pending, closed,
 *    suspended or deleted group must not be distinguishable from an id that was
 *    never real, or the route becomes a way to enumerate them.
 *  - **A private group's member directory is a 404 to an outsider**, not an
 *    empty page — which would read as "nobody has joined".
 *  - **Join answers reach only somebody who may manage membership.** They are
 *    what somebody wrote to persuade an organizer, and the directory is
 *    readable by every member.
 *  - **The organizer route refuses `group.primary_organizer`**, because there
 *    is exactly one and moving it is the transfer route.
 *
 * Plus `translateGroupError`, which is where every service rejection becomes a
 * status — and where a missing case would answer 400 to something that is a
 * 404.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { GroupsController } from '../../../src/modules/group/groups.controller.js';
import { GroupMembersController } from '../../../src/modules/group/group-members.controller.js';
import { GroupOrganizersController } from '../../../src/modules/group/group-organizers.controller.js';
import { GroupViewerService } from '../../../src/modules/group/group-viewer.service.js';
import { translateGroupError } from '../../../src/modules/group/group-errors.js';
import { GroupRejectedError } from '../../../src/modules/group/listing/group.service.js';
import { MembershipRejectedError } from '../../../src/modules/group/membership/group-membership.service.js';
import {
  GrantOrganizerRoleDto,
  MemberListQueryDto,
} from '../../../src/modules/group/dto/group-member.dto.js';
import { CreateGroupDto, SetGroupPrivacyDto } from '../../../src/modules/group/dto/group.dto.js';
import {
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  memberRow,
  ORGANIZER,
  OUTSIDER,
} from './support/group-fakes.js';

const principal = (id: string) => ({ id }) as never;

/** A `GroupService` with only what a controller asks of it. */
const fakeGroups = (store: FakeGroupStore) => ({
  findByIdOrSlug: async (idOrSlug: string) =>
    (await store.findById(idOrSlug)) ?? (await store.findBySlug(idOrSlug)),
  get: async (id: string) => {
    const row = await store.findById(id);
    if (row === undefined) throw new GroupRejectedError('not_found', 'No such group.');
    return row;
  },
  topicsOf: async () => [],
});

const viewerService = (store: FakeGroupStore, isOrganizer: boolean) =>
  new GroupViewerService(
    fakeGroups(store) as never,
    store as never,
    { can: vi.fn(async () => isOrganizer) } as never,
  );

describe('POST /groups', () => {
  it('is gated on `groups.max`, an organizer-audience limit', () => {
    // §10's Consumer column is "Join, browse"; the Business/Organizer column is
    // "Create/edit; transfer; close". A `consumer` account is refused with
    // reason `plan`, and the staging sweep asserts the audience.
    expect(Reflect.getMetadata(REQUIRES_KEY, GroupsController.prototype.create)).toBe('groups.max');
  });

  it('passes the guard’s resolved ceiling to the service', async () => {
    const store = new FakeGroupStore();
    const approvals = { submit: vi.fn(async () => groupRow()) };
    const controller = new GroupsController(
      fakeGroups(store) as never,
      approvals as never,
      store as never,
      viewerService(store, true),
      {} as never,
      {} as never,
    );

    await controller.create(
      principal(ORGANIZER),
      { allowed: true, entitlement: { limit: 3 } } as never,
      { name: 'Tuesday Bakers' } as CreateGroupDto,
    );

    expect(approvals.submit).toHaveBeenCalledWith({ name: 'Tuesday Bakers' }, ORGANIZER, 3);
  });

  it('treats a grant with no limit as unmetered rather than as zero', async () => {
    const store = new FakeGroupStore();
    const approvals = { submit: vi.fn(async () => groupRow()) };
    const controller = new GroupsController(
      fakeGroups(store) as never,
      approvals as never,
      store as never,
      viewerService(store, true),
      {} as never,
      {} as never,
    );

    await controller.create(
      principal(ORGANIZER),
      { allowed: true, entitlement: {} } as never,
      { name: 'Tuesday Bakers' } as CreateGroupDto,
    );

    expect(approvals.submit).toHaveBeenCalledWith(expect.anything(), ORGANIZER, null);
  });
});

describe('reading a group', () => {
  /*
   * P82b: the read resolves §25's two upgrades on the primary organizer's plan
   * and pages the approved sponsors. Both are faked to "nothing bought", which
   * is the state of every group these tests seed — and which is why the
   * projection they assert is unchanged.
   */
  const noUpgrades = {
    upgradesFor: vi.fn(async () => ({ branding: false, sponsors: false })),
    brandingFor: vi.fn(() => ({ logoMediaId: null, websiteUrl: null })),
  };
  const noSponsors = { listPublic: vi.fn(async () => []) };

  const build = (store: FakeGroupStore, isOrganizer = false) =>
    new GroupsController(
      fakeGroups(store) as never,
      { submit: vi.fn() } as never,
      store as never,
      viewerService(store, isOrganizer),
      noUpgrades as never,
      noSponsors as never,
    );

  it('reads by slug as well as by id', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();

    expect((await build(store).read({} as never, { idOrSlug: 'tuesday-bakers' })).id).toBe(GROUP);
    expect((await build(store).read({} as never, { idOrSlug: GROUP })).id).toBe(GROUP);
  });

  it('is a 404 for a group that is not approved, and not a 403', async () => {
    // A pending group must not be distinguishable from an id that was never
    // real, or the route becomes a way to enumerate them.
    for (const status of ['pending', 'rejected', 'closed', 'suspended', 'deleted'] as const) {
      const store = new FakeGroupStore();
      store.seedGroup(groupRow({ status }));

      // oxlint-disable-next-line no-await-in-loop -- one case per status
      await expect(build(store).read({} as never, { idOrSlug: GROUP })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    }
  });

  it('shows an organizer their own pending group', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));
    const controller = build(store, true);

    const view = await controller.read({ user: principal(ORGANIZER) } as never, {
      idOrSlug: GROUP,
    });
    expect(view.status).toBe('pending');
  });

  it('blanks a private group’s description for an anonymous reader', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', hiddenSections: ['descriptions'] }));

    const view = await build(store).read({} as never, { idOrSlug: GROUP });
    expect(view.description).toBeNull();
    expect(view.hiddenForViewer).toEqual(['descriptions']);
  });

  it('serves the join questions from a group anybody may see', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    await store.setQuestions(GROUP, [{ prompt: 'Why?', required: true }]);

    const questions = await build(store).questions({} as never, { idOrSlug: GROUP });
    expect(questions).toEqual([
      expect.objectContaining({ prompt: 'Why?', required: true, position: 0 }),
    ]);
  });
});

describe('the member directory', () => {
  const build = (
    store: FakeGroupStore,
    options: { organizer?: boolean; manage?: boolean } = {},
  ) => {
    const membership = {
      list: async (groupId: string) => store.members({ groupId, limit: 25, offset: 0 }),
      rolesAt: async () => ['group.co_organizer'],
      namesOf: async (ids: readonly string[]) =>
        new Map(ids.filter((id) => id === MEMBER).map((id) => [id, 'Ada Member'] as const)),
      membershipOf: async (groupId: string, userId: string) => store.member(groupId, userId),
    };
    const rbac = { can: vi.fn(async () => options.manage ?? false) };

    return new GroupMembersController(
      membership as never,
      viewerService(store, options.organizer ?? false),
      store as never,
      rbac as never,
    );
  };

  it('names each member through PROFILE_NAMES, and says null for somebody without a name (P51)', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'active' }));
    store.seedMember(memberRow({ id: OUTSIDER, userId: OUTSIDER, status: 'active' }));

    const page = await build(store).list(
      { user: principal(MEMBER) } as never,
      { groupId: GROUP },
      {},
    );
    const byUser = new Map(page.items.map((item) => [item.userId, item.displayName]));
    expect(byUser.get(MEMBER)).toBe('Ada Member');
    expect(byUser.get(OUTSIDER)).toBeNull();
  });

  it('GET members/me tells a pending request from never having asked (P51)', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'pending' }));

    const pending = await build(store).mine(principal(MEMBER), { groupId: GROUP });
    expect(pending.relation).toBe('outsider');
    expect(pending.membership?.status).toBe('pending');
    // Their own answers are not echoed back.
    expect(pending.membership?.answers).toBeUndefined();

    const stranger = await build(store).mine(principal(OUTSIDER), { groupId: GROUP });
    expect(stranger).toEqual({ relation: 'outsider', membership: null });
  });

  it('GET members/me is the same 404 for a group this viewer may not see (P51)', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));

    await expect(build(store).mine(principal(OUTSIDER), { groupId: GROUP })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('is a 404 to an outsider when the group hides its member list', async () => {
    // Not an empty page, which would read as "nobody has joined".
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', hiddenSections: ['member_list'] }));
    store.seedMember();

    await expect(build(store).list({} as never, { groupId: GROUP }, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('serves it to a member of that same group', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ visibility: 'private', hiddenSections: ['member_list'] }));
    store.seedMember(memberRow({ status: 'active' }));

    const page = await build(store).list(
      { user: principal(MEMBER) } as never,
      { groupId: GROUP },
      {},
    );
    expect(page.total).toBe(1);
  });

  it('withholds the join answers from somebody who cannot manage membership', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ answers: { q1: 'Because bread' } }));

    const page = await build(store, { manage: false }).list(
      { user: principal(MEMBER) } as never,
      { groupId: GROUP },
      {},
    );
    expect(page.items[0]?.answers).toBeUndefined();
  });

  it('shows them to somebody who can, filtered to the live questions', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const [question] = await store.setQuestions(GROUP, [{ prompt: 'Why?', required: false }]);
    store.seedMember(
      memberRow({ answers: { [question!.id]: 'Because bread', stale: 'to a deleted question' } }),
    );

    const page = await build(store, { manage: true, organizer: true }).list(
      { user: principal(ORGANIZER) } as never,
      { groupId: GROUP },
      {},
    );

    // An answer keyed by a question nobody can see would be a reply with no
    // prompt.
    expect(page.items[0]?.answers).toEqual({ [question!.id]: 'Because bread' });
  });

  it('carries the organizer roles each member holds', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember();

    const page = await build(store).list(
      { user: principal(MEMBER) } as never,
      { groupId: GROUP },
      {},
    );
    expect(page.items[0]?.roles).toEqual(['group.co_organizer']);
  });
});

describe('granting an organizer role', () => {
  const build = (store: FakeGroupStore) => {
    const rbac = {
      grant: vi.fn(async () => ({ id: 'g1' })),
      revoke: vi.fn(async () => ({ id: 'g1' })),
      assignmentsAt: vi.fn(async () => []),
    };
    const events = { updated: vi.fn(async () => undefined) };
    return {
      controller: new GroupOrganizersController(
        rbac as never,
        fakeGroups(store) as never,
        events as never,
      ),
      rbac,
      events,
    };
  };

  it('refuses `group.primary_organizer`, whatever the DTO let through', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { controller, rbac } = build(store);

    await expect(
      controller.grant(principal(ORGANIZER), { groupId: GROUP }, {
        userId: OUTSIDER,
        role: 'group.primary_organizer',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(rbac.grant).not.toHaveBeenCalled();
  });

  it('refuses the same role at the DTO, before any code runs', async () => {
    const dto = plainToInstance(GrantOrganizerRoleDto, {
      userId: OUTSIDER,
      role: 'group.primary_organizer',
    });
    expect(await validate(dto)).not.toEqual([]);
  });

  it('grants one of the four assignable roles and announces it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { controller, rbac, events } = build(store);

    await controller.grant(principal(ORGANIZER), { groupId: GROUP }, {
      userId: OUTSIDER,
      role: 'group.co_organizer',
    } as never);

    expect(rbac.grant).toHaveBeenCalledWith(
      { userId: OUTSIDER, role: 'group.co_organizer', scopeId: GROUP },
      ORGANIZER,
    );
    expect(events.updated).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: GROUP, change: 'organizers' }),
    );
  });

  it('is a 404 when the group does not exist, rather than granting at a made-up scope', async () => {
    const { controller } = build(new FakeGroupStore());

    await expect(
      controller.grant(principal(ORGANIZER), { groupId: GROUP }, {
        userId: OUTSIDER,
        role: 'group.co_organizer',
      } as never),
    ).rejects.toBeInstanceOf(GroupRejectedError);
  });

  it('passes the group id to `revoke` as a guard', async () => {
    // A grant belonging to another group is reported as not found rather than
    // removed.
    const store = new FakeGroupStore();
    store.seedGroup();
    const { controller, rbac } = build(store);

    await controller.revoke(principal(ORGANIZER), { groupId: GROUP, assignmentId: 'g1' });
    expect(rbac.revoke).toHaveBeenCalledWith('g1', ORGANIZER, GROUP);
  });
});

/** A run function that rejects with exactly this. */
const thrown = (error: unknown) => async () => {
  throw error;
};

describe('translateGroupError', () => {
  it.each([
    ['not_found', NotFoundException],
    // A group somebody may not join must not be distinguishable from one that
    // does not exist: the join route is reachable by anybody authenticated.
    ['not_joinable', NotFoundException],
    ['slug_taken', ConflictException],
    ['illegal_transition', ConflictException],
    ['privacy_locked', ForbiddenException],
    ['invalid', BadRequestException],
    ['link_refused', BadRequestException],
  ] as const)('maps %s', async (reason, expected) => {
    await expect(
      translateGroupError(thrown(new GroupRejectedError(reason as never, 'x'))),
    ).rejects.toBeInstanceOf(expected);
  });

  it.each([
    ['already_member', ConflictException],
    // Named rather than hidden: somebody banned from a group is entitled to
    // know that is why.
    ['banned', ForbiddenException],
    ['photo_required', BadRequestException],
    ['answers_missing', BadRequestException],
    ['too_many_questions', BadRequestException],
  ] as const)('maps the membership family’s %s', async (reason, expected) => {
    await expect(
      translateGroupError(thrown(new MembershipRejectedError(reason as never, 'x'))),
    ).rejects.toBeInstanceOf(expected);
  });

  it('puts the service’s details in front of the client', async () => {
    // `AllExceptionsFilter` lifts everything beyond Nest's own keys into
    // `details`, which is what a client renders as a field error.
    try {
      await translateGroupError(
        thrown(
          new MembershipRejectedError('answers_missing', 'Answer first.', { missing: ['Why?'] }),
        ),
      );
      expect.unreachable();
    } catch (error) {
      expect((error as BadRequestException).getResponse()).toMatchObject({
        reason: 'answers_missing',
        missing: ['Why?'],
      });
    }
  });

  it('lets anything that is not a group rejection through untouched', async () => {
    const boom = new TypeError('something else entirely');
    await expect(translateGroupError(thrown(boom))).rejects.toBe(boom);
  });

  it('returns the value when nothing was thrown', async () => {
    expect(await translateGroupError(async () => 'ok')).toBe('ok');
  });
});

describe('the DTOs', () => {
  it('refuses a hide option nobody renders', async () => {
    const dto = plainToInstance(SetGroupPrivacyDto, {
      visibility: 'private',
      hidden: ['everything'],
    });
    expect(await validate(dto)).not.toEqual([]);
  });

  it('accepts §10’s five', async () => {
    const dto = plainToInstance(SetGroupPrivacyDto, {
      visibility: 'private',
      hidden: ['member_list', 'descriptions', 'locations', 'discussions', 'albums'],
    });
    expect(await validate(dto)).toEqual([]);
  });

  it('refuses a social link with no scheme', async () => {
    const dto = plainToInstance(CreateGroupDto, {
      name: 'Tuesday Bakers',
      socialLinks: [{ label: 'Site', url: 'example.test' }],
    });
    expect(await validate(dto)).not.toEqual([]);
  });
});

describe('the member directory query (P51)', () => {
  it('accepts one status as a plain query value, the way a page sends it', async () => {
    // `?status=pending` reaches the DTO as a string; it was a 400 before P51.
    const single = plainToInstance(MemberListQueryDto, { status: 'pending' });
    expect(await validate(single)).toHaveLength(0);
    expect(single.status).toEqual(['pending']);

    const several = plainToInstance(MemberListQueryDto, { status: ['removed', 'banned'] });
    expect(await validate(several)).toHaveLength(0);

    const wrong = plainToInstance(MemberListQueryDto, { status: 'invited' });
    expect(await validate(wrong)).not.toHaveLength(0);
  });
});
