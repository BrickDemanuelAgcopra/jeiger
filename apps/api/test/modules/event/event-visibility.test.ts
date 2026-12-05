/**
 * TASK-258b (`EVT-24`, PRD §12 q1486): public, unlisted, private.
 *
 * - A private event opens to its editors, its participants and the guests on
 *   its list (by account or by guest pass), and is a 404 to everybody else.
 * - An unlisted or public event opens as it always did.
 * - A guest list that throws keeps the event closed.
 */

import { describe, expect, it, vi } from 'vitest';
import type { EventVisibility } from '@jeiger/contracts';

import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { EventGuestListRegistry } from '../../../src/modules/event/access/event-guest-list.registry.js';
import { eventRow } from './support/event-fakes.js';

const ORGANIZER = '0b1c2d3e-4f50-4617-8829-3a4b5c6d7e80';
const PARTICIPANT = '1c2d3e4f-5061-4728-893a-4b5c6d7e8f90';
const GUEST = '2d3e4f50-6172-4839-9a4b-5c6d7e8f9001';
const STRANGER = '3e4f5061-7283-494a-ab5c-6d7e8f900112';

function build(visibility: EventVisibility, guestList?: EventGuestListRegistry) {
  const event = eventRow({ status: 'published', organizerUserId: ORGANIZER, groupId: null });
  const store = {
    findById: vi.fn(async () => event),
    isHost: vi.fn(async () => false),
    participantsFor: vi.fn(async () => [{ userId: PARTICIPANT }]),
  };
  const registry = guestList ?? new EventGuestListRegistry();
  if (guestList === undefined) {
    registry.register({
      includes: async (_eventId, viewer) =>
        (viewer.kind === 'user' && viewer.userId === GUEST) ||
        (viewer.kind === 'pass' && viewer.pass === 'guest-pass'),
    });
  }
  const access = new EventAccess(
    store as never,
    { can: async () => false } as never,
    {} as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
    { of: async () => visibility } as never,
    registry,
  );
  return { access, event };
}

describe('a private event (TASK-258b)', () => {
  it('opens to its organizer, a participant and a guest on its list', async () => {
    const { access, event } = build('private');
    expect(await access.canView(ORGANIZER, event)).toBe(true);
    expect(await access.canView(PARTICIPANT, event)).toBe(true);
    expect(await access.canView(GUEST, event)).toBe(true);
    expect(await access.canView(null, event, 'guest-pass')).toBe(true);
  });

  it('is a 404 to everybody else, signed in or not', async () => {
    const { access, event } = build('private');
    expect(await access.canView(STRANGER, event)).toBe(false);
    expect(await access.canView(null, event)).toBe(false);
    expect(await access.canView(null, event, 'someone-elses-pass')).toBe(false);
    await expect(access.loadVisible(STRANGER, event.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('stays closed when the guest list fails', async () => {
    const failing = new EventGuestListRegistry();
    failing.register({
      includes: async () => {
        throw new Error('down');
      },
    });
    const { access, event } = build('private', failing);
    expect(await access.canView(GUEST, event)).toBe(false);
    expect(await access.canView(PARTICIPANT, event)).toBe(true);
  });
});

describe('a public or unlisted event (TASK-258b)', () => {
  it.each(['public', 'unlisted'] as const)(
    '%s opens to anybody holding the link',
    async (visibility) => {
      const { access, event } = build(visibility);
      expect(await access.canView(STRANGER, event)).toBe(true);
      expect(await access.canView(null, event)).toBe(true);
    },
  );
});
