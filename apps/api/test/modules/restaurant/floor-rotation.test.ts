/**
 * The floor's rotation service (TASK-331 · `RST-8`). The ordering is a
 * contracts function with its own tests, and the SQL runs in the
 * all-migrations suites; here: the venue's own day, names as decoration, the
 * default rule, and whose section a duty change may touch.
 */

import { describe, expect, it, vi } from 'vitest';

import { FloorRotationService } from '../../../src/modules/restaurant/guest-manager/floor-rotation.service.js';
import type { SectionStandingRow } from '../../../src/modules/restaurant/guest-manager/floor-rotation.store.js';
import { RestaurantRejectedError } from '../../../src/modules/restaurant/restaurant.errors.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';
const ANA = '44444444-4444-4444-8444-444444444444';
const BEN = '55555555-5555-4555-8555-555555555555';
const HOST = '66666666-6666-4666-8666-666666666666';
// 23:30 in Manila on the 10th is 15:30 UTC.
const NOW = new Date('2026-12-10T15:30:00Z');

function row(
  sectionId: string,
  name: string,
  over: Partial<SectionStandingRow> = {},
): SectionStandingRow {
  return {
    sectionId,
    sectionName: name,
    staffUserId: null,
    onDuty: true,
    lastSeatedAt: null,
    currentCovers: 0,
    totalCovers: 0,
    ...over,
  };
}

function build(
  options: {
    rows?: SectionStandingRow[];
    rule?: 'last_seated' | 'current_covers' | 'total_covers' | null;
    timezone?: string | null;
    names?: Record<string, string> | 'down' | 'absent';
    holders?: string[];
  } = {},
) {
  const store = {
    ruleOf: vi.fn(async () => options.rule ?? null),
    setRule: vi.fn(async () => undefined),
    ownsSection: vi.fn(async (_business: string, sectionId: string) => sectionId === A),
    setDuty: vi.fn(async () => undefined),
    standings: vi.fn(async (_business: string, _from: Date, _to: Date) => options.rows ?? []),
  };
  const names =
    options.names === 'absent'
      ? undefined
      : {
          displayNamesOf: async (ids: readonly string[]) => {
            if (options.names === 'down') throw new Error('profile is down');
            return new Map(
              ids.flatMap((id) => {
                const name = (options.names as Record<string, string> | undefined)?.[id];
                return name === undefined ? [] : [[id, name] as const];
              }),
            );
          },
        };
  const service = new FloorRotationService(
    store as never,
    {
      facts: async (id: string) =>
        id === BUSINESS
          ? { timezone: options.timezone === undefined ? 'Asia/Manila' : options.timezone }
          : undefined,
    } as never,
    {
      assignmentsAt: async () => (options.holders ?? []).map((userId) => ({ userId })),
      can: async () => true,
    } as never,
    names as never,
  );
  return { service, store };
}

describe('the rotation a host reads', () => {
  it('counts the venue’s own day, not the server’s', async () => {
    const h = build();
    await h.service.view(BUSINESS, NOW);
    const [, from, to] = h.store.standings.mock.calls[0] ?? [];
    // The 10th in Manila runs from 16:00 UTC on the 9th to 16:00 UTC on the 10th.
    expect((from as Date).toISOString()).toBe('2026-12-09T16:00:00.000Z');
    expect((to as Date).toISOString()).toBe('2026-12-10T16:00:00.000Z');
  });

  it('orders by the default rule until the venue chooses, and names each server', async () => {
    const h = build({
      rows: [
        row(A, 'Patio', { staffUserId: ANA, lastSeatedAt: new Date('2026-12-10T12:00:00Z') }),
        row(B, 'Bar', { staffUserId: BEN }),
      ],
      names: { [ANA]: 'Ana', [BEN]: 'Ben' },
    });
    const view = await h.service.view(BUSINESS, NOW);
    expect(view.rule).toBe('last_seated');
    expect(view.nextSectionId).toBe(B);
    expect(view.sections.map((section) => section.serverName)).toEqual(['Ben', 'Ana']);
  });

  it('follows the rule the venue chose', async () => {
    const h = build({
      rule: 'current_covers',
      rows: [
        row(A, 'Patio', { staffUserId: ANA, currentCovers: 2 }),
        row(B, 'Bar', { staffUserId: BEN, currentCovers: 8 }),
      ],
    });
    expect((await h.service.view(BUSINESS, NOW)).nextSectionId).toBe(A);
  });

  it.each(['down', 'absent'] as const)(
    'still draws the floor when names cannot be read (%s)',
    async (names) => {
      const h = build({ rows: [row(A, 'Patio', { staffUserId: ANA })], names });
      const view = await h.service.view(BUSINESS, NOW);
      expect(view.sections[0]).toMatchObject({ staffUserId: ANA, serverName: null });
      expect(view.nextSectionId).toBe(A);
    },
  );

  it('is a 404 for a listing that does not exist, and says so when it has no time zone', async () => {
    const h = build();
    await expect(h.service.view('99999999-9999-4999-8999-999999999999', NOW)).rejects.toMatchObject(
      { reason: 'not_found' },
    );
    await expect(build({ timezone: null }).service.view(BUSINESS, NOW)).rejects.toMatchObject({
      reason: 'no_timezone',
    });
  });
});

describe('the two writes', () => {
  it('stores the rule with who chose it, and answers the rotation', async () => {
    const h = build();
    const view = await h.service.setRule(BUSINESS, 'total_covers', HOST, NOW);
    expect(h.store.setRule).toHaveBeenCalledWith(BUSINESS, 'total_covers', HOST);
    expect(view.sections).toEqual([]);
  });

  it('sends this venue’s server off or back, and refuses another venue’s section', async () => {
    const h = build();
    await h.service.setDuty(BUSINESS, A, false, HOST, NOW);
    expect(h.store.setDuty).toHaveBeenCalledWith(A, false, HOST);

    const refused = await h.service.setDuty(BUSINESS, B, false, HOST, NOW).catch((error) => error);
    expect(refused).toBeInstanceOf(RestaurantRejectedError);
    expect((refused as RestaurantRejectedError).reason).toBe('not_found');
    expect(h.store.setDuty).toHaveBeenCalledOnce();
  });
});

describe('who may be a section’s server', () => {
  it('lists the people who may work the floor, by name, the unnamed last', async () => {
    const h = build({ holders: [BEN, HOST, ANA], names: { [ANA]: 'Ana', [BEN]: 'Ben' } });
    expect(await h.service.servers(BUSINESS)).toEqual([
      { userId: ANA, name: 'Ana' },
      { userId: BEN, name: 'Ben' },
      { userId: HOST, name: null },
    ]);
  });
});
