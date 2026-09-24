/**
 * `EventAttendanceRegistry`'s two questions (P48, and P87c's optional hook).
 *
 * They fail in opposite directions, and that is the point worth a test: an
 * empty diary is a thin page, while an empty attendee list is a refusal that
 * reads as "you are not on the list" to somebody standing in the room.
 */

import { describe, expect, it } from 'vitest';

import {
  EventAttendanceRegistry,
  type EventAttendanceContributor,
} from '../../../src/modules/event/calendar/event-attendance.registry.js';

const EVENT = '11111111-0000-4000-8000-000000000001';
const ALICE = 'bbbbbbbb-0000-4000-8000-000000000002';
const BOB = 'cccccccc-0000-4000-8000-000000000003';

function contributor(
  name: string,
  overrides: Partial<EventAttendanceContributor> = {},
): EventAttendanceContributor {
  return {
    name,
    eventIdsFor: async () => [EVENT],
    ...overrides,
  };
}

describe('eventIdsFor', () => {
  it('de-duplicates across sources and leaves a throwing one out', () => {
    const registry = new EventAttendanceRegistry();
    registry.register(contributor('rsvp'));
    registry.register(
      contributor('broken', {
        eventIdsFor: async () => {
          throw new Error('down');
        },
      }),
    );
    return expect(registry.eventIdsFor(ALICE)).resolves.toEqual([EVENT]);
  });

  it('refuses a duplicate name', () => {
    const registry = new EventAttendanceRegistry();
    registry.register(contributor('rsvp'));
    expect(() => registry.register(contributor('rsvp'))).toThrow(/already registered/u);
  });
});

describe('attendingAmong', () => {
  it('answers only the ids it was asked about', async () => {
    const registry = new EventAttendanceRegistry();
    registry.register(
      contributor('rsvp', { attendingAmong: async () => [ALICE, 'somebody-else'] }),
    );
    expect([...(await registry.attendingAmong(EVENT, [ALICE, BOB]))]).toEqual([ALICE]);
  });

  it('claims nobody for a contributor that does not implement the hook', async () => {
    const registry = new EventAttendanceRegistry();
    registry.register(contributor('rsvp'));
    expect((await registry.attendingAmong(EVENT, [ALICE, BOB])).size).toBe(0);
  });

  it('answers nobody with no contributor at all, and asks nothing for an empty list', async () => {
    const registry = new EventAttendanceRegistry();
    expect((await registry.attendingAmong(EVENT, [ALICE])).size).toBe(0);
    expect((await registry.attendingAmong(EVENT, [])).size).toBe(0);
  });

  it('rejects when a source throws — unlike the calendar, which carries on', async () => {
    const registry = new EventAttendanceRegistry();
    registry.register(contributor('rsvp', { attendingAmong: async () => [ALICE] }));
    registry.register(
      contributor('broken', {
        attendingAmong: async () => {
          throw new Error('rsvps are down');
        },
      }),
    );
    await expect(registry.attendingAmong(EVENT, [ALICE, BOB])).rejects.toThrow(/down/u);
    // And the same registry still renders a diary.
    await expect(registry.eventIdsFor(ALICE)).resolves.toEqual([EVENT]);
  });
});
