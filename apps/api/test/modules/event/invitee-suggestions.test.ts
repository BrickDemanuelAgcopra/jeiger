/**
 * The invitee picker's read (TASK-170 · `EVT-11`; PRD §12 q1266).
 *
 * Over the real `InviteeSuggestionsService` and the real
 * `InviteeSourceRegistry`, with fakes for the access check, the store, the
 * flag, the config row, the names and the block list. What each case pins:
 * the flag and the Date Event close it; the caller, anybody already on the
 * list and anybody blocked either way are never suggested; an unreadable block
 * list suggests nobody; a throwing source costs only its own suggestions; a
 * duplicate source name replaces rather than throws; the typed words narrow by
 * display name, accents ignored; people named by more sources rank first; the
 * config row caps the answer; and nothing but an id, a name and the sources
 * leaves.
 */

import { describe, expect, it, vi } from 'vitest';
import type { FlagKey } from '@jeiger/contracts';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import type { EventStore } from '../../../src/modules/event/event.store.js';
import {
  InviteeSourceRegistry,
  type InviteeSourceQuery,
} from '../../../src/modules/event/invitees/invitee-source.registry.js';
import { InviteeSuggestionsService } from '../../../src/modules/event/invitees/invitee-suggestions.service.js';
import type { FlagsService } from '../../../src/modules/flags/flags.service.js';
import type { ProfileNameLookup } from '../../../src/modules/profile/directory/profile-names.port.js';
import type { SocialGraph } from '../../../src/modules/social/blocks/social-graph.port.js';

const EVENT = 'eeeeeeee-0000-4000-8000-0000000e1700';
const ME = 'aaaaaaaa-0000-4000-8000-0000000a1700';
const id = (n: number): string => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ANA, BEN, CHLOE, DAN, ERIN, FELIX] = [1, 2, 3, 4, 5, 6].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
];

const NAMES = new Map<string, string>([
  [ANA, 'Ana López'],
  [BEN, 'Ben Okafor'],
  [CHLOE, 'Chloé Martin'],
  [DAN, 'Dan Park'],
  [ERIN, 'Erin Walsh'],
  // FELIX has no display name and can never be suggested.
]);

interface Options {
  readonly flagOn?: boolean;
  readonly type?: 'meetup' | 'date';
  readonly onList?: readonly string[];
  readonly blocked?: readonly string[] | 'unreadable';
  readonly max?: number;
  readonly sources?: Record<
    string,
    { source: 'friends' | 'past_guests' | 'group_members'; ids: readonly string[] | 'throws' }
  >;
}

function build(options: Options = {}) {
  const registry = new InviteeSourceRegistry();
  const asked: InviteeSourceQuery[] = [];
  for (const [name, entry] of Object.entries(
    options.sources ?? {
      'social.friends': { source: 'friends', ids: [ANA, BEN, ME] },
      'event.participants': { source: 'past_guests', ids: [BEN, CHLOE] },
      'group.members': { source: 'group_members', ids: [BEN, DAN, FELIX] },
    },
  )) {
    registry.register({
      name,
      source: entry.source,
      suggest: async (query) => {
        asked.push(query);
        if (entry.ids === 'throws') throw new Error(`${name} is down`);
        return entry.ids;
      },
    });
  }
  const access = {
    loadEditable: vi.fn(async () => ({ id: EVENT, type: options.type ?? 'meetup' })),
  } as unknown as EventAccess;
  const store = {
    organizedEventIds: vi.fn(async () => ['old-1', 'old-2']),
    participantsFor: vi.fn(async () => [
      ...(options.onList ?? []).map((userId) => ({ userId })),
      { userId: null as string | null },
    ]),
  } as unknown as EventStore;
  const flagKeys: FlagKey[] = [];
  const flags = {
    isOn: vi.fn(async (key: FlagKey) => {
      flagKeys.push(key);
      return options.flagOn ?? true;
    }),
  } as unknown as FlagsService;
  const config = { get: vi.fn(async () => options.max ?? 20) } as unknown as ConfigStore;
  const names: ProfileNameLookup = {
    displayNamesOf: vi.fn(async (ids: readonly string[]) => {
      const answer = new Map<string, string>();
      for (const one of ids) {
        const name = NAMES.get(one);
        if (name !== undefined) answer.set(one, name);
      }
      return answer;
    }),
  };
  const graph = {
    blockedIdsFor: vi.fn(async () => {
      if (options.blocked === 'unreadable') throw new Error('redis down');
      return options.blocked ?? [];
    }),
  } as unknown as SocialGraph;
  const service = new InviteeSuggestionsService(
    access,
    store,
    registry,
    flags,
    config,
    names,
    graph,
  );
  const ask = (query?: string) =>
    service.suggest({
      userId: ME,
      eventId: EVENT,
      query,
      entitlement: { userId: ME, country: 'DE', audience: 'consumer' },
    });
  return { service, ask, asked, access, flags, flagKeys, names, registry };
}

describe('invitee suggestions (EVT-11, q1266)', () => {
  it('asks the editor check first, then the flag', async () => {
    const h = build();
    await h.ask();
    expect(h.access.loadEditable).toHaveBeenCalledWith(ME, EVENT);
    expect(h.flagKeys).toEqual(['event_invitee_picker']);
  });

  it('is closed while the flag is off, asking no source', async () => {
    const h = build({ flagOn: false });
    expect(await h.ask()).toEqual({ open: false, items: [] });
    expect(h.asked).toEqual([]);
  });

  it('is closed on a Date Event, whose invitee is a match', async () => {
    const h = build({ type: 'date' });
    expect(await h.ask()).toEqual({ open: false, items: [] });
    expect(h.asked).toEqual([]);
  });

  it('merges sources by account, ranks by how many name them, never the caller or a nameless account', async () => {
    const h = build();
    const answer = await h.ask();
    expect(answer.open).toBe(true);
    expect(answer.items).toEqual([
      {
        userId: BEN,
        displayName: 'Ben Okafor',
        sources: ['friends', 'past_guests', 'group_members'],
      },
      { userId: ANA, displayName: 'Ana López', sources: ['friends'] },
      { userId: CHLOE, displayName: 'Chloé Martin', sources: ['past_guests'] },
      { userId: DAN, displayName: 'Dan Park', sources: ['group_members'] },
    ]);
    // Only an id, a name and the sources leave — never a contact.
    for (const item of answer.items)
      expect(Object.keys(item).toSorted()).toEqual(['displayName', 'sources', 'userId']);
    // Every source is told the organizer's other events and the flag context.
    expect(h.asked[0]).toMatchObject({
      userId: ME,
      eventId: EVENT,
      organizedEventIds: ['old-1', 'old-2'],
      flags: { userId: ME, country: 'DE', userType: 'consumer' },
    });
  });

  it('leaves out people already on the list and anybody blocked either way', async () => {
    const h = build({ onList: [ANA], blocked: [BEN] });
    expect((await h.ask()).items.map((item) => item.userId)).toEqual([CHLOE, DAN]);
  });

  it('suggests nobody when the block list cannot be read', async () => {
    const h = build({ blocked: 'unreadable' });
    expect(await h.ask()).toEqual({ open: true, items: [] });
    expect(h.names.displayNamesOf).not.toHaveBeenCalled();
  });

  it('a source that throws costs only its own suggestions', async () => {
    const h = build({
      sources: {
        'social.friends': { source: 'friends', ids: 'throws' },
        'group.members': { source: 'group_members', ids: [DAN, ERIN] },
      },
    });
    expect((await h.ask()).items.map((item) => item.userId)).toEqual([DAN, ERIN]);
  });

  it('narrows by the typed words, accents and case ignored', async () => {
    const h = build();
    expect((await h.ask('  CHLOE ')).items.map((item) => item.userId)).toEqual([CHLOE]);
    expect((await h.ask('lóp')).items.map((item) => item.userId)).toEqual([ANA]);
    expect((await h.ask('nobody')).items).toEqual([]);
  });

  it('is capped by event.invitee_suggestions_max', async () => {
    const h = build({ max: 2 });
    expect((await h.ask()).items.map((item) => item.userId)).toEqual([BEN, ANA]);
  });

  it('replaces a source registered twice under one name instead of throwing', async () => {
    const registry = new InviteeSourceRegistry();
    registry.register({ name: 'social.friends', source: 'friends', suggest: async () => [ANA] });
    registry.register({ name: 'social.friends', source: 'friends', suggest: async () => [BEN] });
    const answers = await registry.collect({
      userId: ME,
      eventId: EVENT,
      organizedEventIds: [],
      flags: {},
      limit: 10,
    });
    expect(answers).toEqual([{ source: 'friends', ids: [BEN] }]);
  });
});
