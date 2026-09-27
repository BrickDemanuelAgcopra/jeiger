/**
 * The membership and organizer routes that `group.controllers.test.ts` does not
 * already walk: join, leave, the questions, a decision, a status change and a
 * custom title — each presented with the roles held and, on an organizer's
 * action, the answers — and the organizer grants with their error mapping.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { RoleGrantRejectedError } from '../../../src/modules/config/rbac/rbac.types.js';
import { GroupMembersController } from '../../../src/modules/group/group-members.controller.js';
import { GroupOrganizersController } from '../../../src/modules/group/group-organizers.controller.js';
import { MembershipRejectedError } from '../../../src/modules/group/membership/group-membership.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { GROUP, MEMBER, ORGANIZER, memberRow } from './support/group-fakes.js';

const principal = (id: string) => ({ id }) as Principal;
const QUESTION = 'cccccccc-1111-4000-8000-000000000001';

function membersController(overrides: Record<string, unknown> = {}) {
  const row = memberRow({ answers: { [QUESTION]: 'Because', stale: 'gone' } } as never);
  const membership = {
    join: vi.fn(async () => row),
    leave: vi.fn(async () => row),
    setQuestions: vi.fn(async () => [
      { id: QUESTION, position: 0, prompt: 'Why?', required: true, groupId: GROUP },
    ]),
    decide: vi.fn(async () => row),
    setMemberStatus: vi.fn(async () => row),
    setCustomTitle: vi.fn(async () => row),
    rolesAt: vi.fn(async () => ['group.member']),
    namesOf: vi.fn(async () => new Map([[MEMBER, 'Ada']])),
    ...overrides,
  };
  const store = { questionsFor: vi.fn(async () => [{ id: QUESTION }]) };
  const controller = new GroupMembersController(
    membership as never,
    {} as never,
    store as never,
    {} as never,
  );
  return { controller, membership, store };
}

describe('GroupMembersController actions', () => {
  it('joins with the answers given, or none, and presents without answers', async () => {
    const { controller, membership, store } = membersController();

    const joined = await controller.join(principal(MEMBER), { groupId: GROUP }, {
      answers: { [QUESTION]: 'Because' },
    } as never);
    await controller.join(principal(MEMBER), { groupId: GROUP }, {} as never);

    expect(membership.join.mock.calls).toEqual([
      [GROUP, MEMBER, { [QUESTION]: 'Because' }],
      [GROUP, MEMBER, {}],
    ]);
    expect(joined).toMatchObject({ userId: MEMBER, displayName: 'Ada', roles: ['group.member'] });
    expect(joined.answers).toBeUndefined();
    expect(store.questionsFor).not.toHaveBeenCalled();
  });

  it('leaves', async () => {
    const { controller, membership } = membersController();
    expect(await controller.leave(principal(MEMBER), { groupId: GROUP })).toMatchObject({
      status: 'active',
    });
    expect(membership.leave).toHaveBeenCalledWith(GROUP, MEMBER);
  });

  it('replaces the questions and answers them in the response shape', async () => {
    const { controller, membership } = membersController();
    const body = { questions: [{ prompt: 'Why?', required: true }] };
    expect(
      await controller.setQuestions(principal(ORGANIZER), { groupId: GROUP }, body as never),
    ).toEqual([{ id: QUESTION, position: 0, prompt: 'Why?', required: true }]);
    expect(membership.setQuestions).toHaveBeenCalledWith(GROUP, body.questions, ORGANIZER);
  });

  it('decides, sets a status and a title, presenting answers to current questions only', async () => {
    const { controller, membership } = membersController();
    const params = { groupId: GROUP, userId: MEMBER };

    const approved = await controller.decide(principal(ORGANIZER), params, {
      decision: 'approve',
    } as never);
    await controller.decide(principal(ORGANIZER), params, {
      decision: 'reject',
      note: 'No.',
    } as never);
    await controller.setStatus(principal(ORGANIZER), params, { status: 'banned' } as never);
    await controller.setStatus(principal(ORGANIZER), params, {
      status: 'removed',
      note: 'Spam.',
    } as never);
    await controller.setTitle(principal(ORGANIZER), params, {} as never);
    await controller.setTitle(principal(ORGANIZER), params, { customTitle: 'Host' } as never);

    expect(approved.answers).toEqual({ [QUESTION]: 'Because' });
    expect(membership.decide.mock.calls).toEqual([
      [GROUP, MEMBER, true, ORGANIZER, null],
      [GROUP, MEMBER, false, ORGANIZER, 'No.'],
    ]);
    expect(membership.setMemberStatus.mock.calls).toEqual([
      [GROUP, MEMBER, 'banned', ORGANIZER, null],
      [GROUP, MEMBER, 'removed', ORGANIZER, 'Spam.'],
    ]);
    expect(membership.setCustomTitle.mock.calls).toEqual([
      [GROUP, MEMBER, null, ORGANIZER],
      [GROUP, MEMBER, 'Host', ORGANIZER],
    ]);
  });

  it('presents a member with no name as null', async () => {
    const { controller } = membersController({ namesOf: vi.fn(async () => new Map()) });
    expect((await controller.leave(principal(MEMBER), { groupId: GROUP })).displayName).toBeNull();
  });

  it.each([
    ['not_joinable', NotFoundException],
    ['banned', ForbiddenException],
    ['already_member', ConflictException],
    ['answers_missing', BadRequestException],
  ] as const)('maps a %s refusal', async (reason, type) => {
    const { controller } = membersController({
      join: vi.fn(async () => {
        throw new MembershipRejectedError(reason, 'No.', { missing: [QUESTION] });
      }),
    });
    await expect(
      controller.join(principal(MEMBER), { groupId: GROUP }, {} as never),
    ).rejects.toThrow(type);
  });

  it('carries a 400’s details through', async () => {
    const { controller } = membersController({
      join: vi.fn(async () => {
        throw new MembershipRejectedError('answers_missing', 'Answer them.', {
          missing: [QUESTION],
        });
      }),
    });
    const failure = (await controller
      .join(principal(MEMBER), { groupId: GROUP }, {} as never)
      .catch((error: unknown) => error)) as BadRequestException;
    expect(failure.getResponse()).toMatchObject({
      reason: 'answers_missing',
      missing: [QUESTION],
    });
  });
});

function organizers(rbac: Record<string, unknown>) {
  const groups = { get: vi.fn(async () => ({ id: GROUP })) };
  const events = { updated: vi.fn(async () => undefined) };
  return {
    controller: new GroupOrganizersController(rbac as never, groups as never, events as never),
    groups,
    events,
  };
}

describe('GroupOrganizersController', () => {
  it('checks the group exists before listing its grants', async () => {
    const { controller, groups } = organizers({ assignmentsAt: async () => [{ id: 'a' }] });
    expect(await controller.list({ groupId: GROUP })).toEqual([{ id: 'a' }]);
    expect(groups.get).toHaveBeenCalledWith(GROUP);
  });

  it('refuses the primary role and anything not assignable, with different words', async () => {
    const { controller } = organizers({ grant: vi.fn() });
    await expect(
      controller.grant(principal(ORGANIZER), { groupId: GROUP }, {
        userId: MEMBER,
        role: 'group.primary_organizer',
      } as never),
    ).rejects.toThrow(/Use the transfer route/u);
    await expect(
      controller.grant(principal(ORGANIZER), { groupId: GROUP }, {
        userId: MEMBER,
        role: 'platform.super_admin',
      } as never),
    ).rejects.toThrow(/not a role a group may assign/u);
  });

  it.each([
    ['not_found', NotFoundException],
    ['already_granted', ConflictException],
    ['unknown_role', BadRequestException],
  ] as const)('maps a %s grant refusal', async (reason, type) => {
    const { controller, events } = organizers({
      revoke: async () => {
        throw new RoleGrantRejectedError(reason as never, 'No.');
      },
    });
    await expect(
      controller.revoke(principal(ORGANIZER), { groupId: GROUP, assignmentId: 'a' }),
    ).rejects.toThrow(type);
    expect(events.updated).not.toHaveBeenCalled();
  });

  it('passes an unrelated failure through', async () => {
    const boom = new Error('boom');
    const { controller } = organizers({
      revoke: async () => {
        throw boom;
      },
    });
    await expect(
      controller.revoke(principal(ORGANIZER), { groupId: GROUP, assignmentId: 'a' }),
    ).rejects.toBe(boom);
  });

  it('revokes and announces the change', async () => {
    const revoke = vi.fn(async () => undefined);
    const { controller, events } = organizers({ revoke });
    await controller.revoke(principal(ORGANIZER), { groupId: GROUP, assignmentId: 'a' });
    expect(revoke).toHaveBeenCalledWith('a', ORGANIZER, GROUP);
    expect(events.updated).toHaveBeenCalledWith({
      groupId: GROUP,
      change: 'organizers',
      actorId: ORGANIZER,
    });
  });
});
