/**
 * Organizer reputation and group statistics — P50's acceptance criterion
 * **reputation score test** (`GRP-4`), over the real `OrganizerReputationService`,
 * `GroupStatisticsService` and `GroupSignalRegistry`, the real contributors'
 * arithmetic, and property tests of the pure score in `@jeiger/contracts`.
 *
 * | property | where |
 * |---|---|
 * | the score is an integer in [0, 100] for any signals and any valid weights | "the score, for any input" |
 * | more held events, a better rating, fewer cancellations never lower it | "the score, for any input" |
 * | a badge is awarded at the criteria, kept inside the hysteresis band, revoked below it | "recognition, end to end" |
 * | a suppressed organizer is never re-awarded by the nightly run | "revocation" |
 * | a signal source that throws leaves yesterday's row and badge alone | "a source that cannot answer" |
 */

import * as fc from 'fast-check';
import {
  configKey,
  decideRecognition,
  EMPTY_ORGANIZER_SIGNALS,
  scoreOrganizer,
  type OrganizerSignals,
  type ReputationScoring,
} from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import type {
  GroupStatisticsRow,
  OrganizerReputationRow,
} from '../../../src/modules/group/entities/group-discussion.entity.js';
import { GroupOrganizerSignalContributor } from '../../../src/modules/group/insights/group-organizer-signal.contributor.js';
import {
  GroupStatisticsService,
  StatisticsUnavailableError,
} from '../../../src/modules/group/insights/group-statistics.service.js';
import { OrganizerReputationService } from '../../../src/modules/group/insights/organizer-reputation.service.js';
import { GroupSignalRegistry } from '../../../src/modules/group/signals/group-signal.registry.js';
import { catalogueConfig } from '../event/support/comment-fakes.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-0000000000f1';
const ADMIN = 'aaaaaaaa-0000-4000-8000-0000000000f9';
const GROUP = 'bbbbbbbb-0000-4000-8000-0000000000f1';

const SCORING = configKey('group.reputation_scoring')?.default as ReputationScoring;

/* ------------------------------------------------------------ properties */

const signalsArbitrary: fc.Arbitrary<OrganizerSignals> = fc
  .record({
    eventsHeld: fc.nat({ max: 500 }),
    eventsCancelled: fc.nat({ max: 500 }),
    ratingCount: fc.nat({ max: 2_000 }),
    groupsRun: fc.nat({ max: 20 }),
    activeMembers: fc.nat({ max: 100_000 }),
    averageFraction: fc.double({ min: 0, max: 1, noNaN: true }),
  })
  .map(({ averageFraction, ...rest }) =>
    Object.assign(rest, { ratingFractionSum: averageFraction * rest.ratingCount }),
  );

const scoringArbitrary: fc.Arbitrary<ReputationScoring> = fc
  .record({
    rating: fc.integer({ min: 0, max: 100 }),
    activity: fc.integer({ min: 0, max: 100 }),
    reliability: fc.integer({ min: 0, max: 100 }),
    community: fc.integer({ min: 0, max: 100 }),
  })
  .filter((w) => w.rating + w.activity + w.reliability + w.community > 0)
  .chain((weights) =>
    fc.record({
      windowDays: fc.constant(365),
      weights: fc.constant(weights),
      targets: fc.record({
        eventsHeld: fc.integer({ min: 1, max: 100 }),
        activeMembers: fc.integer({ min: 1, max: 10_000 }),
      }),
      minRatings: fc.integer({ min: 1, max: 50 }),
    }),
  );

describe('the score, for any input', () => {
  it('is an integer between 0 and 100', () => {
    fc.assert(
      fc.property(signalsArbitrary, scoringArbitrary, (signals, scoring) => {
        const { score, components } = scoreOrganizer(signals, scoring);
        expect(Number.isInteger(score)).toBe(true);
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(100);
        for (const value of Object.values(components)) {
          if (value !== null) expect(value >= 0 && value <= 1).toBe(true);
        }
      }),
    );
  });

  it('never falls when an organizer holds one more event, cancels one fewer, or rates better', () => {
    fc.assert(
      fc.property(signalsArbitrary, fc.constant(SCORING), (signals, scoring) => {
        const base = scoreOrganizer(signals, scoring).score;
        // One more event held: activity up, reliability up — never down. A
        // rounding step of 1 is the only slack the integer score allows.
        expect(
          scoreOrganizer({ ...signals, eventsHeld: signals.eventsHeld + 1 }, scoring).score,
        ).toBeGreaterThanOrEqual(base - 1);
        if (signals.eventsCancelled > 0) {
          expect(
            scoreOrganizer({ ...signals, eventsCancelled: signals.eventsCancelled - 1 }, scoring)
              .score,
          ).toBeGreaterThanOrEqual(base);
        }
        if (signals.ratingCount > 0) {
          const better = Math.min(signals.ratingCount, signals.ratingFractionSum + 0.5);
          expect(
            scoreOrganizer({ ...signals, ratingFractionSum: better }, scoring).score,
          ).toBeGreaterThanOrEqual(base);
        }
      }),
    );
  });

  it('never recognises a suppressed organizer, and never features one below the threshold', () => {
    const criteria = {
      superOrganizer: configKey('group.super_organizer_criteria')?.default as never,
      featured: configKey('group.featured_organizer_criteria')?.default as never,
    };
    fc.assert(
      fc.property(signalsArbitrary, fc.boolean(), fc.boolean(), (signals, held, suppressed) => {
        const scored = scoreOrganizer(signals, SCORING);
        const decision = decideRecognition(scored, signals, criteria, {
          superOrganizer: held,
          featured: held,
          suppressed,
        });
        if (suppressed) expect(decision).toEqual({ superOrganizer: false, featured: false });
        if (decision.featured) expect(scored.score).toBeGreaterThanOrEqual(90);
        if (decision.superOrganizer && !held) {
          expect(signals.eventsHeld).toBeGreaterThanOrEqual(6);
          expect(signals.ratingCount).toBeGreaterThanOrEqual(10);
        }
      }),
    );
  });
});

/* ------------------------------------------------------- the service */

class FakeInsights {
  readonly reputations = new Map<string, OrganizerReputationRow>();
  readonly statistics = new Map<string, GroupStatisticsRow>();
  groupsRun: { id: string; memberCount: number }[] = [];

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }
  async reputationOf(userId: string) {
    return this.reputations.get(userId);
  }
  async lockReputation(userId: string) {
    return this.reputations.get(userId);
  }
  async saveReputation(
    row: Omit<
      OrganizerReputationRow,
      'suppressed' | 'suppressedReason' | 'suppressedBy' | 'suppressedAt' | 'updatedAt'
    >,
  ) {
    const existing = this.reputations.get(row.userId);
    this.reputations.set(row.userId, {
      suppressed: false,
      suppressedReason: null,
      suppressedBy: null,
      suppressedAt: null,
      ...existing,
      ...row,
      updatedAt: new Date(),
    });
  }
  async setSuppressed(userId: string, suppression: { reason: string; by: string } | null) {
    const existing =
      this.reputations.get(userId) ??
      ({
        userId,
        score: 0,
        components: {},
        eventsHeld: 0,
        eventsCancelled: 0,
        ratingCount: 0,
        groupsRun: 0,
        activeMembers: 0,
        computedAt: new Date(),
        updatedAt: new Date(),
      } as OrganizerReputationRow);
    this.reputations.set(userId, {
      ...existing,
      suppressed: suppression !== null,
      suppressedReason: suppression?.reason ?? null,
      suppressedBy: suppression?.by ?? null,
      suppressedAt: suppression === null ? null : new Date(),
      ...(suppression === null ? {} : { superOrganizer: false, featured: false }),
    });
  }
  async recognisedIds() {
    return [...this.reputations.values()]
      .filter((row) => row.superOrganizer || row.featured)
      .map((row) => row.userId);
  }
  async page() {
    return { rows: [...this.reputations.values()], total: this.reputations.size };
  }
  async featured() {
    return [...this.reputations.values()].filter((row) => row.featured);
  }
  async statisticsFor(groupId: string) {
    return this.statistics.get(groupId);
  }
  async saveStatistics(row: GroupStatisticsRow) {
    this.statistics.set(row.groupId, row);
  }
  async memberFigures() {
    return { active: 42, joined: 5, left: 2 };
  }
  async groupsRunBy() {
    return this.groupsRun;
  }
  async primaryOrganizerIds() {
    return this.groupsRun.length > 0 ? [ORGANIZER] : [];
  }
}

function reputationWorld() {
  const insights = new FakeInsights();
  const registry = new GroupSignalRegistry();
  let events: Partial<OrganizerSignals> | Error = {};
  registry.register({
    name: 'event',
    organizerSignals: async () => {
      if (events instanceof Error) throw events;
      return events;
    },
    organizerIds: async () => [ORGANIZER],
  });
  const badges = {
    setEarned: vi.fn(async () => 'unchanged' as const),
    heldAmong: vi.fn(async () => []),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new OrganizerReputationService(
    insights as never,
    registry,
    catalogueConfig() as never,
    audit as never,
    badges,
  );
  return {
    insights,
    service,
    badges,
    audit,
    setEvents: (next: Partial<OrganizerSignals> | Error) => {
      events = next;
    },
  };
}

/** Held events and ratings that score exactly `score` under the defaults, with no cancellations. */
function eventsScoring(
  eventsHeld: number,
  ratingFraction: number,
  ratingCount = 20,
): Partial<OrganizerSignals> {
  return { eventsHeld, ratingCount, ratingFractionSum: ratingFraction * ratingCount };
}

describe('recognition, end to end (P50 acceptance: reputation score)', () => {
  it('scores, stores the components, and awards Super Organizer through the earned-badge port', async () => {
    const { service, badges, setEvents } = reputationWorld();
    // rating 0.9, activity 1 (12/12), reliability 1, community 0 → (36+25+25+0)/100 = 86
    setEvents(eventsScoring(12, 0.9));

    const row = await service.recompute(ORGANIZER);

    expect(row).toMatchObject({
      score: 86,
      eventsHeld: 12,
      ratingCount: 20,
      superOrganizer: true,
      featured: false,
    });
    expect(row.components).toEqual({ rating: 0.9, activity: 1, reliability: 1, community: 0 });
    expect(badges.setEarned).toHaveBeenCalledWith(
      ORGANIZER,
      'super_organizer',
      true,
      expect.stringContaining('86'),
    );
  });

  it('features an organizer at 90 or above, and keeps the badge inside the hysteresis band', async () => {
    const { service, setEvents, badges } = reputationWorld();
    setEvents(eventsScoring(12, 1));
    expect(await service.recompute(ORGANIZER)).toMatchObject({
      score: 90,
      superOrganizer: true,
      featured: true,
    });

    // rating 0.5 → (20+25+25)/100 = 70: below the award threshold, at the revoke one.
    setEvents(eventsScoring(12, 0.5));
    expect(await service.recompute(ORGANIZER)).toMatchObject({
      score: 70,
      superOrganizer: true,
      featured: false,
    });

    // rating 0.45 → (18+50)/100 = 68: below 70, revoked.
    setEvents(eventsScoring(12, 0.45));
    expect(await service.recompute(ORGANIZER)).toMatchObject({ score: 68, superOrganizer: false });
    expect(badges.setEarned).toHaveBeenLastCalledWith(
      ORGANIZER,
      'super_organizer',
      false,
      expect.any(String),
    );
  });

  it('adds the group module’s own signals — groups run, members, group ratings', async () => {
    const { service, insights, setEvents } = reputationWorld();
    insights.groupsRun = [
      { id: GROUP, memberCount: 60 },
      { id: 'bbbbbbbb-0000-4000-8000-0000000000f2', memberCount: 40 },
    ];
    const registry = (service as unknown as { signals: GroupSignalRegistry }).signals;
    const reviews = {
      aggregateFor: vi.fn(),
      aggregatesFor: vi.fn(
        async () =>
          new Map([
            [GROUP, { rating: 4, reviewCount: 10, displayed: true }],
            [
              'bbbbbbbb-0000-4000-8000-0000000000f2',
              { rating: 5, reviewCount: 2, displayed: false },
            ],
          ]),
      ),
    };
    new GroupOrganizerSignalContributor(
      registry,
      insights as never,
      catalogueConfig() as never,
      reviews,
    ).onModuleInit();
    setEvents(eventsScoring(6, 0.8, 10));

    const row = await service.recompute(ORGANIZER);
    // ratings: events 0.8×10 + group (4/5)×10 = 16 over 20 → 0.8; activity 0.5; reliability 1; community 1
    // (32 + 12.5 + 25 + 10)/100 = 79.5 → 80
    expect(row).toMatchObject({
      groupsRun: 2,
      activeMembers: 100,
      ratingCount: 20,
      score: 80,
      superOrganizer: true,
    });
  });
});

describe('revocation (§10 "revocation")', () => {
  it('holds nothing while suppressed, whatever the nightly run finds, and rescores on restore', async () => {
    const { service, insights, audit, badges, setEvents } = reputationWorld();
    setEvents(eventsScoring(12, 1));
    await service.recompute(ORGANIZER);

    const suppressed = await service.suppress(ADMIN, ORGANIZER, 'Organizer under investigation');
    expect(suppressed).toMatchObject({ suppressed: true, superOrganizer: false, featured: false });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'group.reputation.suppress',
        actorId: ADMIN,
        entityId: ORGANIZER,
      }),
      expect.anything(),
    );
    expect(badges.setEarned).toHaveBeenLastCalledWith(
      ORGANIZER,
      'super_organizer',
      false,
      expect.any(String),
    );

    await service.recomputeAll();
    expect(insights.reputations.get(ORGANIZER)).toMatchObject({
      suppressed: true,
      superOrganizer: false,
      featured: false,
      score: 90,
    });

    const restored = await service.restore(ADMIN, ORGANIZER, 'Investigation closed');
    expect(restored).toMatchObject({ suppressed: false, superOrganizer: true, featured: true });
  });
});

describe('a source that cannot answer', () => {
  it('leaves yesterday’s row and badge alone rather than scoring an outage', async () => {
    const { service, insights, badges, setEvents } = reputationWorld();
    setEvents(eventsScoring(12, 1));
    await service.recompute(ORGANIZER);
    badges.setEarned.mockClear();

    setEvents(new Error('events store down'));
    await expect(service.recompute(ORGANIZER)).rejects.toThrow(/group signal source "event"/u);
    expect(await service.recomputeAll()).toEqual({ scored: 0, failed: 1 });

    expect(insights.reputations.get(ORGANIZER)).toMatchObject({ score: 90, superOrganizer: true });
    expect(badges.setEarned).not.toHaveBeenCalled();
  });

  it('serves stale statistics when a source fails, and refuses rather than inventing zeros when there are none', async () => {
    const insights = new FakeInsights();
    const registry = new GroupSignalRegistry();
    let broken = false;
    registry.register({
      name: 'event',
      groupSignals: async () => {
        if (broken) throw new Error('events store down');
        return { eventsUpcoming: 2, eventsPast: 7, eventsCancelled: 1 };
      },
    });
    registry.register({ name: 'rsvp', groupSignals: async () => ({ attendance: 55 }) });
    const reviews = {
      aggregateFor: vi.fn(async () => ({ rating: 4.5, reviewCount: 12, displayed: true })),
      aggregatesFor: vi.fn(),
    };
    const statistics = new GroupStatisticsService(
      insights as never,
      { countsFor: async () => ({ discussions: 3, replies: 9 }) } as never,
      { scanIds: vi.fn(async () => []) } as never,
      registry,
      catalogueConfig() as never,
      reviews,
    );
    const now = new Date('2026-09-14T12:00:00Z');

    expect(await statistics.statisticsFor(GROUP, now)).toEqual({
      groupId: GROUP,
      membersActive: 42,
      membersJoinedLast30Days: 5,
      membersLeftLast30Days: 2,
      discussions: 3,
      discussionReplies: 9,
      eventsUpcoming: 2,
      eventsPast: 7,
      eventsCancelled: 1,
      attendance: 55,
      rating: 4.5,
      reviewCount: 12,
      computedAt: now.toISOString(),
    });

    broken = true;
    const later = new Date(now.getTime() + 2 * 3_600_000);
    expect((await statistics.statisticsFor(GROUP, later)).computedAt).toBe(now.toISOString());

    insights.statistics.clear();
    await expect(statistics.statisticsFor(GROUP, later)).rejects.toBeInstanceOf(
      StatisticsUnavailableError,
    );
  });

  it('answers from the stored row while it is younger than group.statistics_max_age_minutes', async () => {
    const insights = new FakeInsights();
    const now = new Date('2026-09-14T12:00:00Z');
    insights.statistics.set(GROUP, {
      groupId: GROUP,
      membersActive: 1,
      membersJoined30d: 0,
      membersLeft30d: 0,
      discussions: 0,
      discussionReplies: 0,
      eventsUpcoming: 0,
      eventsPast: 0,
      eventsCancelled: 0,
      attendance: 0,
      rating: null,
      reviewCount: 0,
      computedAt: new Date(now.getTime() - 30 * 60_000),
    });
    const registry = new GroupSignalRegistry();
    const groupSignals = vi.fn(async () => ({}));
    registry.register({ name: 'event', groupSignals });
    const statistics = new GroupStatisticsService(
      insights as never,
      { countsFor: vi.fn() } as never,
      { scanIds: vi.fn() } as never,
      registry,
      catalogueConfig() as never,
      { aggregateFor: vi.fn(), aggregatesFor: vi.fn() },
    );
    expect((await statistics.statisticsFor(GROUP, now)).membersActive).toBe(1);
    expect(groupSignals).not.toHaveBeenCalled();
    expect(EMPTY_ORGANIZER_SIGNALS.eventsHeld).toBe(0);
  });
});
