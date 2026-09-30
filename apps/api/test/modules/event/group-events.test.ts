/**
 * `GET /groups/:groupId/events` — a group page's events (P51 · `GRP-1`).
 *
 * The visibility table is `EventAccess.canView`'s, applied to the group, and
 * every "no" is a 404. The store is asked for published pages only, with the
 * participant-only kinds excluded.
 */

import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UNINDEXED_EVENT_TYPES, type GroupStatus, type GroupVisibility } from '@jeiger/contracts';

import {
  GroupEventsController,
  GroupEventsQueryDto,
  toGroupEventSummary,
} from '../../../src/modules/event/group-events.controller.js';
import type { EventRow } from '../../../src/modules/event/entities/event.entity.js';

const GROUP = 'bbbbbbbb-0000-4000-8000-000000000001';
const VIEWER = 'aaaaaaaa-0000-4000-8000-000000000002';

const event = {
  id: 'cccccccc-0000-4000-8000-000000000001',
  type: 'standard',
  status: 'published',
  title: 'Sunday long run',
  startsAt: new Date('2026-10-04T08:00:00.000Z'),
  durationMin: 90,
  timezone: 'Europe/London',
  format: 'in_person',
  isPaid: false,
  description: 'Not on the summary',
} as unknown as EventRow;

function build(options: {
  readonly group?: { status: GroupStatus; visibility: GroupVisibility };
  readonly member?: boolean;
  readonly editor?: boolean;
  readonly items?: readonly EventRow[];
  readonly audiences?: ReadonlyMap<string, string>;
}) {
  const items = options.items ?? [event];
  const forGroup = vi.fn(async () => ({ items, total: items.length }));
  const controller = new GroupEventsController(
    { forGroup } as never,
    { can: vi.fn(async () => options.editor ?? false) } as never,
    {
      contextFor: async () =>
        options.group === undefined ? undefined : { ...options.group, name: 'G', slug: 'g' },
      isActiveMember: async () => options.member ?? false,
    } as never,
    { audiencesOf: vi.fn(async () => options.audiences ?? new Map()) } as never,
  );
  return { controller, forGroup };
}

const as = (id: string | null) => (id === null ? {} : { user: { id } }) as never;
const params = { groupId: GROUP };

describe('who sees the events of a group', () => {
  it('everybody, for an approved public group', async () => {
    const { controller } = build({ group: { status: 'approved', visibility: 'public' } });
    expect((await controller.list(as(null), params, {})).total).toBe(1);
  });

  it('active members and editors of a private one, and a 404 to anybody else', async () => {
    const group = { status: 'approved', visibility: 'private' } as const;

    await expect(build({ group }).controller.list(as(null), params, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(build({ group }).controller.list(as(VIEWER), params, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(
      (await build({ group, member: true }).controller.list(as(VIEWER), params, {})).total,
    ).toBe(1);
    expect(
      (await build({ group, editor: true }).controller.list(as(VIEWER), params, {})).total,
    ).toBe(1);
  });

  it('only editors of a group that is not approved; membership is not enough', async () => {
    const group = { status: 'suspended', visibility: 'public' } as const;

    await expect(
      build({ group, member: true }).controller.list(as(VIEWER), params, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(
      (await build({ group, editor: true }).controller.list(as(VIEWER), params, {})).total,
    ).toBe(1);
  });

  it('a 404, not an empty page, for a group that does not exist', async () => {
    await expect(build({}).controller.list(as(VIEWER), params, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('what the page asks the store for', () => {
  it('defaults to upcoming and excludes the participant-only kinds', async () => {
    const { controller, forGroup } = build({ group: { status: 'approved', visibility: 'public' } });
    await controller.list(as(null), params, { limit: 5, offset: 10 });

    expect(forGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: GROUP,
        window: 'upcoming',
        excludedTypes: UNINDEXED_EVENT_TYPES,
        limit: 5,
        offset: 10,
      }),
    );
  });

  it('refuses a window that is not upcoming or past', async () => {
    const dto = plainToInstance(GroupEventsQueryDto, { when: 'drafts' });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('presents a summary with nothing per-viewer on it', () => {
    expect(toGroupEventSummary(event)).toEqual({
      id: event.id,
      type: 'standard',
      status: 'published',
      title: 'Sunday long run',
      startsAt: '2026-10-04T08:00:00.000Z',
      durationMin: 90,
      timezone: 'Europe/London',
      format: 'in_person',
      isPaid: false,
    });
  });
});

describe('network events on a group’s list (P100b, ADR-136)', () => {
  const networkEvent = {
    ...event,
    id: 'cccccccc-0000-4000-8000-000000000002',
    type: 'network',
    networkId: 'dddddddd-0000-4000-8000-000000000001',
    networkGroupIds: ['bbbbbbbb-0000-4000-8000-000000000009', GROUP],
  } as unknown as EventRow;

  it('lists a network event the group takes part in, and drops one its network’s state hides', async () => {
    const group = { status: 'approved', visibility: 'public' } as const;
    const shown = build({
      group,
      items: [event, networkEvent],
      audiences: new Map([[networkEvent.id, 'members']]),
    });
    expect((await shown.controller.list(as(null), params, {})).items.map((i) => i.id)).toEqual([
      event.id,
      networkEvent.id,
    ]);

    const hidden = build({
      group,
      items: [event, networkEvent],
      audiences: new Map([[networkEvent.id, 'nobody']]),
    });
    expect((await hidden.controller.list(as(null), params, {})).items.map((i) => i.id)).toEqual([
      event.id,
    ]);
  });
});
