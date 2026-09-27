/* oxlint-disable no-await-in-loop -- each case runs in turn against one fake. */
/**
 * The corners of `OrganizerReputationService` and `GroupStatisticsService` that
 * `organizer-reputation.test.ts` leaves: the public and admin reads, a
 * suppression of somebody never scored, a restore of nobody, a restore whose
 * rescore fails, a badge port that is absent or fails, and the nightly
 * statistics walk across pages with one group failing.
 */

import { describe, expect, it, vi } from 'vitest';

import type { OrganizerReputationRow } from '../../../src/modules/group/entities/group-discussion.entity.js';
import { GroupStatisticsService } from '../../../src/modules/group/insights/group-statistics.service.js';
import {
  OrganizerReputationService,
  ReputationNotFoundError,
} from '../../../src/modules/group/insights/organizer-reputation.service.js';
import { GroupSignalRegistry } from '../../../src/modules/group/signals/group-signal.registry.js';
import { catalogueConfig } from '../event/support/comment-fakes.js';
import { GROUP, MEMBER, ORGANIZER } from './support/group-fakes.js';

const computedAt = new Date('2026-09-01T00:00:00.000Z');

function reputation(overrides: Partial<OrganizerReputationRow> = {}): OrganizerReputationRow {
  return {
    userId: ORGANIZER,
    score: 72,
    components: { rating: 0.9, activity: 0.5, reliability: 'n/a', community: null },
    eventsHeld: 4,
    eventsCancelled: 0,
    ratingCount: 10,
    groupsRun: 1,
    activeMembers: 30,
    superOrganizer: true,
    featured: false,
    suppressed: false,
    suppressedReason: null,
    suppressedBy: null,
    suppressedAt: null,
    computedAt,
    updatedAt: computedAt,
    ...overrides,
  } as OrganizerReputationRow;
}

function world(
  row: OrganizerReputationRow | undefined,
  badges?: { setEarned: ReturnType<typeof vi.fn> },
  signals?: GroupSignalRegistry,
) {
  const insights = {
    transaction: async <T>(work: (manager: unknown) => Promise<T>) => work({}),
    reputationOf: vi.fn(async () => row),
    lockReputation: vi.fn(async () => row),
    setSuppressed: vi.fn(async () => undefined),
    saveReputation: vi.fn(async () => undefined),
    featured: vi.fn(async () => [row, reputation({ userId: MEMBER, featured: true })]),
    page: vi.fn(async () => ({ rows: row === undefined ? [] : [row], total: row ? 1 : 0 })),
    recognisedIds: vi.fn(async () => []),
  };
  const audit = { record: vi.fn(async (_entry: unknown) => undefined) };
  const service = new OrganizerReputationService(
    insights as never,
    signals ?? new GroupSignalRegistry(),
    catalogueConfig() as never,
    audit as never,
    badges as never,
  );
  return { service, insights, audit };
}

describe('OrganizerReputationService reads', () => {
  it('answers a recognition, and nothing for an unscored account', async () => {
    expect(await world(reputation()).service.recognitionOf(ORGANIZER)).toEqual({
      userId: ORGANIZER,
      superOrganizer: true,
      featured: false,
    });
    expect(await world(undefined).service.recognitionOf(MEMBER)).toEqual({
      userId: MEMBER,
      superOrganizer: false,
      featured: false,
    });
  });

  it('lists featured organizers without the score', async () => {
    const featured = await world(reputation()).service.featuredOrganizers();
    expect(featured[1]).toEqual({ userId: MEMBER, superOrganizer: true, featured: true });
    expect(featured[0]).not.toHaveProperty('score');
  });

  it('pages the admin view, reading a non-numeric component as null', async () => {
    const { items, total } = await world(reputation()).service.adminPage(10, 0);
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      score: 72,
      components: { rating: 0.9, activity: 0.5, reliability: null, community: null },
      computedAt: computedAt.toISOString(),
    });
  });

  it('refuses an admin view of nobody', async () => {
    await expect(world(undefined).service.adminView(MEMBER)).rejects.toBeInstanceOf(
      ReputationNotFoundError,
    );
  });
});

describe('OrganizerReputationService revocation', () => {
  it('suppresses somebody never scored, auditing a null before and revoking the badge', async () => {
    const badges = { setEarned: vi.fn(async (..._args: unknown[]) => 'revoked') };
    const { service, insights, audit } = world(undefined, badges);
    // Nothing to lock before; the upsert wrote the row the answer reads.
    insights.reputationOf.mockImplementation(async () =>
      reputation({ userId: MEMBER, suppressed: true, superOrganizer: false }),
    );

    expect(await service.suppress(ORGANIZER, MEMBER, 'fraud')).toMatchObject({
      userId: MEMBER,
      suppressed: true,
    });
    expect(audit.record.mock.calls[0]?.[0]).toMatchObject({ before: null });
    expect(badges.setEarned).toHaveBeenCalledWith(
      MEMBER,
      'super_organizer',
      false,
      'Recognition revoked by an administrator: fraud',
    );
  });

  it('suppresses a scored organizer, auditing what they held', async () => {
    const { service, audit, insights } = world(reputation());
    await service.suppress(MEMBER, ORGANIZER, 'fraud');
    expect(insights.setSuppressed).toHaveBeenCalledWith(
      ORGANIZER,
      { reason: 'fraud', by: MEMBER },
      {},
    );
    expect(audit.record.mock.calls[0]?.[0]).toMatchObject({
      before: { superOrganizer: true, featured: false, suppressed: false },
      after: { suppressed: true, reason: 'fraud' },
    });
  });

  it('refuses to restore somebody with no row', async () => {
    const { service, insights } = world(undefined);
    await expect(service.restore(ORGANIZER, MEMBER, 'ok')).rejects.toBeInstanceOf(
      ReputationNotFoundError,
    );
    expect(insights.setSuppressed).not.toHaveBeenCalled();
  });

  it('restores even when the rescore cannot run, leaving it to the nightly pass', async () => {
    const signals = new GroupSignalRegistry();
    signals.register({
      name: 'event',
      organizerSignals: async () => {
        throw new Error('down');
      },
    });
    const { service, insights } = world(reputation({ suppressed: true }), undefined, signals);
    expect(await service.restore(MEMBER, ORGANIZER, 'appeal upheld')).toMatchObject({
      userId: ORGANIZER,
    });
    expect(insights.setSuppressed).toHaveBeenCalledWith(ORGANIZER, null, {});
  });

  it('keeps a score when the badge port fails, whatever it threw', async () => {
    for (const failure of [new Error('badge store down'), 'weird']) {
      const badges = {
        setEarned: vi.fn(async (..._args: unknown[]) => {
          throw failure;
        }),
      };
      const { service } = world(reputation({ superOrganizer: false }), badges);
      expect((await service.recompute(ORGANIZER)).userId).toBe(ORGANIZER);
      expect(badges.setEarned.mock.calls[0]?.[3]).toMatch(/no longer meets/u);
    }
  });
});

describe('GroupStatisticsService.refreshAll', () => {
  it('walks every page, counting the groups that failed', async () => {
    const pageOne = Array.from({ length: 200 }, (_, index) => `g${index}`);
    const scanIds = vi.fn(async (cursor: string | null) =>
      cursor === null ? pageOne : cursor === 'g199' ? [GROUP] : [],
    );
    const registry = new GroupSignalRegistry();
    registry.register({
      name: 'event',
      groupSignals: async (groupId: string) => {
        if (groupId === 'g7') throw new Error('down');
        return {};
      },
    });
    const saved: unknown[] = [];
    const insights = {
      memberFigures: async () => ({ active: 1, joined: 0, left: 0 }),
      saveStatistics: async (row: unknown) => {
        saved.push(row);
      },
    };
    const service = new GroupStatisticsService(
      insights as never,
      { countsFor: async () => ({ discussions: 0, replies: 0 }) } as never,
      { scanIds } as never,
      registry,
      catalogueConfig() as never,
      {
        aggregateFor: vi.fn(async () => ({ rating: 3.1, reviewCount: 1, displayed: false })),
        aggregatesFor: vi.fn(),
      },
    );

    expect(await service.refreshAll(new Date('2026-09-14T00:00:00Z'))).toEqual({
      refreshed: 200,
      failed: 1,
    });
    expect(scanIds.mock.calls.map((call) => call[0])).toEqual([null, 'g199']);
    // A rating the aggregate says not to display is stored as none.
    expect(saved[0]).toMatchObject({ rating: null, reviewCount: 1 });
  });

  it('stops at once when there is nothing to scan', async () => {
    const service = new GroupStatisticsService(
      {} as never,
      {} as never,
      { scanIds: async () => [] } as never,
      new GroupSignalRegistry(),
      catalogueConfig() as never,
      { aggregateFor: vi.fn(), aggregatesFor: vi.fn() },
    );
    expect(await service.refreshAll()).toEqual({ refreshed: 0, failed: 0 });
  });
});
