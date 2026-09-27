/* oxlint-disable no-await-in-loop -- each case runs in turn against one fake. */
/**
 * The Trust & Safety removal listener's refusals and defaults, and the admin
 * console's organizer-roles read and filter pass-through.
 *
 * - `DiscussionEnforcementListener` ignores every action but `remove_content`
 *   on a `discussion`, refuses a payload with no id, defaults the reason and the
 *   moderator, and logs rather than rethrows a failure.
 * - `AdminGroupsController.roles` checks the group exists before listing, and
 *   `list` forwards only the filters it was given.
 */

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AdminGroupsController } from '../../../src/modules/group/admin-groups.controller.js';
import { DiscussionEnforcementListener } from '../../../src/modules/group/discussions/discussion-enforcement.listener.js';
import { GroupRejectedError } from '../../../src/modules/group/listing/group.service.js';
import { GROUP, ORGANIZER, groupRow } from './support/group-fakes.js';

const envelope = (payload: unknown) => ({ payload }) as never;

describe('DiscussionEnforcementListener', () => {
  it('ignores anything that is not a removal of a discussion post', async () => {
    const applyRemoval = vi.fn();
    const listener = new DiscussionEnforcementListener({ applyRemoval } as never);
    await listener.handle(envelope(undefined));
    await listener.handle(envelope({ action: 'warn', targetType: 'discussion', targetId: 'p' }));
    await listener.handle(envelope({ action: 'remove_content', targetType: 'review' }));
    await listener.handle(envelope({ action: 'remove_content', targetType: 'discussion' }));
    expect(applyRemoval).not.toHaveBeenCalled();
  });

  it('defaults the reason and the moderator, and reports an already-removed post', async () => {
    const applyRemoval = vi.fn(async () => false);
    const listener = new DiscussionEnforcementListener({ applyRemoval } as never);
    await listener.handle(
      envelope({ action: 'remove_content', targetType: 'discussion', targetId: 'p', actorId: 7 }),
    );
    expect(applyRemoval).toHaveBeenCalledWith('p', null, 'Trust & Safety decision');
  });

  it('logs a failed removal rather than rethrowing it, whatever was thrown', async () => {
    for (const failure of [new Error('db'), 'odd']) {
      const listener = new DiscussionEnforcementListener({
        applyRemoval: async () => {
          throw failure;
        },
      } as never);
      await expect(
        listener.handle(
          envelope({
            action: 'remove_content',
            targetType: 'discussion',
            targetId: 'p',
            actorId: ORGANIZER,
            reason: 'hate',
          }),
        ),
      ).resolves.toBeUndefined();
    }
  });
});

function controller(groups: Record<string, unknown>) {
  const store = { list: vi.fn(async () => ({ items: [groupRow()], total: 1 })) };
  const rbac = { assignmentsAt: vi.fn(async () => [{ id: 'a', userId: ORGANIZER }]) };
  return {
    controller: new AdminGroupsController(
      groups as never,
      {} as never,
      store as never,
      rbac as never,
    ),
    store,
    rbac,
  };
}

describe('AdminGroupsController', () => {
  it('lists the organizer roles of a group that exists', async () => {
    const { controller: admin, rbac } = controller({ get: vi.fn(async () => groupRow()) });
    expect(await admin.roles({ groupId: GROUP })).toEqual([{ id: 'a', userId: ORGANIZER }]);
    expect(rbac.assignmentsAt).toHaveBeenCalledWith(GROUP);
  });

  it('404s the roles of a group that does not', async () => {
    const { controller: admin, rbac } = controller({
      get: async () => {
        throw new GroupRejectedError('not_found', 'No such group.');
      },
    });
    await expect(admin.roles({ groupId: GROUP })).rejects.toThrow(NotFoundException);
    expect(rbac.assignmentsAt).not.toHaveBeenCalled();
  });

  it('forwards only the filters given', async () => {
    const { controller: admin, store } = controller({});
    await admin.list({} as never);
    await admin.list({
      status: ['pending'],
      visibility: ['private'],
      q: 'bake',
      limit: 5,
      offset: 10,
    } as never);
    expect(store.list.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      { limit: 25, offset: 0 },
      { statuses: ['pending'], visibilities: ['private'], query: 'bake', limit: 5, offset: 10 },
    ]);
  });
});
