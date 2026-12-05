/**
 * TASK-260 (`EVT-24`, PRD §12 q1486): a party's date poll. The host's options
 * clear old votes and set a provisional start; the invited vote; a pick
 * becomes the start and closes the poll; a closed poll takes no votes.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventGuestListRegistry } from '../../../src/modules/event/access/event-guest-list.registry.js';
import { EventDatePollService } from '../../../src/modules/event/date-poll/event-date-poll.service.js';
import { eventRow } from './support/event-fakes.js';

const HOST = '0b1c2d3e-4f50-4617-8829-3a4b5c6d7e80';
const GUEST = '1c2d3e4f-5061-4728-893a-4b5c6d7e8f90';
const STRANGER = '3e4f5061-7283-494a-ab5c-6d7e8f900112';
const ONE = '2027-03-06T18:00:00.000Z';
const TWO = '2027-03-07T18:00:00.000Z';

function build(picked: number | null = null) {
  const event = eventRow({ type: 'meetup', status: 'published' });
  const queries: string[] = [];
  const query = vi.fn(async (sql: string) => {
    queries.push(sql);
    if (sql.startsWith('SELECT options')) return [{ options: [ONE, TWO], picked }];
    if (sql.startsWith('SELECT voter_key')) return [{ voter_key: `u:${GUEST}`, options: [1] }];
    return [];
  });
  const dataSource = {
    query,
    transaction: vi.fn(async (work: (m: { query: typeof query }) => Promise<void>) =>
      work({ query }),
    ),
  };
  const access = {
    load: vi.fn(async () => event),
    loadVisible: vi.fn(async () => event),
    loadEditable: vi.fn(async (userId: string) => {
      if (userId !== HOST) throw new Error('not_found');
      return event;
    }),
    canEdit: vi.fn(async (userId: string) => userId === HOST),
  };
  const store = { participantsFor: vi.fn(async () => [{ userId: GUEST }]) };
  const lifecycle = { update: vi.fn(async () => event) };
  const service = new EventDatePollService(
    dataSource as never,
    access as never,
    store as never,
    lifecycle as never,
    new EventGuestListRegistry(),
  );
  const actor = { userId: HOST, entitlement: {} } as never;
  return { service, queries, lifecycle, actor };
}

describe('the date poll (TASK-260)', () => {
  it('sets the options, clears the votes and starts on the first for now', async () => {
    const { service, queries, lifecycle, actor } = build();
    const view = await service.set(actor, 'e', { options: [ONE, TWO] });
    expect(queries.some((sql) => sql.startsWith('DELETE FROM event_date_poll_votes'))).toBe(true);
    expect(lifecycle.update).toHaveBeenCalledWith(actor, 'e', { startsAt: ONE });
    expect(view.options.map((option) => option.votes)).toEqual([0, 1]);
    expect(view.mayPick).toBe(true);
  });

  it('takes a vote from somebody invited, never from a stranger', async () => {
    const { service } = build();
    const view = await service.vote(GUEST, 'e', { options: [0, 1, 1, 9] });
    expect(view.mayVote).toBe(true);
    await expect(build().service.vote(STRANGER, 'e', { options: [0] })).rejects.toThrow();
  });

  it('makes the pick the start, and a picked poll takes no votes', async () => {
    const { service, lifecycle, actor } = build();
    await service.pick(actor, 'e', { option: 1 });
    expect(lifecycle.update).toHaveBeenCalledWith(actor, 'e', { startsAt: TWO });
    await expect(build(1).service.vote(GUEST, 'e', { options: [0] })).rejects.toThrow(/closed/u);
  });
});
