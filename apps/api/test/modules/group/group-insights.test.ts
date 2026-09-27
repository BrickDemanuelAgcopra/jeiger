/**
 * Group statistics and organizer reputation — `GroupInsightsStore` over a
 * recording manager, and the three insights controllers over fake services.
 *
 * The store half pins the mapping (snake_case rows to the figures the services
 * read, a zero row when a count comes back empty) and the two shapes of
 * `setSuppressed` — lifting a revocation is an `UPDATE`, imposing one is an
 * upsert, because an organizer never scored may still be revoked. The
 * controller half pins the paging defaults and the error mapping.
 */

import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  AdminOrganizerReputationController,
  GroupStatisticsController,
  OrganizerRecognitionController,
} from '../../../src/modules/group/insights/group-insights.controller.js';
import { GroupInsightsStore } from '../../../src/modules/group/insights/group-insights.store.js';
import { StatisticsUnavailableError } from '../../../src/modules/group/insights/group-statistics.service.js';
import { ReputationNotFoundError } from '../../../src/modules/group/insights/organizer-reputation.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { GROUP, MEMBER, ORGANIZER } from './support/group-fakes.js';
import { recordingManager, type RecordingOptions } from '../business/support/recording-manager.js';

function store(options: RecordingOptions = {}) {
  const harness = recordingManager(options);
  return { ...harness, store: new GroupInsightsStore(harness.dataSource) };
}

describe('GroupInsightsStore', () => {
  it('reads and upserts a group’s statistics', async () => {
    const miss = store();
    expect(await miss.store.statisticsFor(GROUP)).toBeUndefined();

    const row = { groupId: GROUP };
    const h = store({ answers: { findOne: row } });
    expect(await h.store.statisticsFor(GROUP)).toBe(row);
    await h.store.saveStatistics(row as never);
    expect(h.callsOf('upsert')[0]?.args[1]).toEqual(['groupId']);
    expect(await h.store.transaction(async () => 'done')).toBe('done');
  });

  it('reads member figures, and zeros when no row came back', async () => {
    const h = store({ query: [[{ active: 4, joined: 1, left: 2 }], []] });
    expect(await h.store.memberFigures(GROUP, new Date(0))).toEqual({
      active: 4,
      joined: 1,
      left: 2,
    });
    expect(await h.store.memberFigures(GROUP, new Date(0))).toEqual({
      active: 0,
      joined: 0,
      left: 0,
    });
  });

  it('maps the organizer reads', async () => {
    const h = store({
      query: [[{ id: GROUP, member_count: 12 }], [{ id: ORGANIZER }], [{ user_id: MEMBER }]],
    });
    expect(await h.store.groupsRunBy(ORGANIZER)).toEqual([{ id: GROUP, memberCount: 12 }]);
    expect(await h.store.primaryOrganizerIds()).toEqual([ORGANIZER]);
    expect(await h.store.recognisedIds()).toEqual([MEMBER]);
  });

  it('reads and locks a reputation', async () => {
    const miss = store();
    expect(await miss.store.reputationOf(ORGANIZER)).toBeUndefined();
    expect(await miss.store.lockReputation(ORGANIZER, miss.manager)).toBeUndefined();

    const row = { userId: ORGANIZER };
    const h = store({ answers: { findOne: row, getOne: row } });
    expect(await h.store.reputationOf(ORGANIZER, h.manager)).toBe(row);
    expect(await h.store.lockReputation(ORGANIZER, h.manager)).toBe(row);
  });

  it('upserts the computed columns without suppression', async () => {
    const h = store();
    await h.store.saveReputation({ userId: ORGANIZER } as never, h.manager);
    const columns = h.callsOf('orUpdate')[0]?.args[0] as string[];
    expect(columns).toContain('score');
    expect(columns).not.toContain('suppressed');
  });

  it('lifts a revocation with an update, and imposes one with an upsert', async () => {
    const h = store();
    await h.store.setSuppressed(ORGANIZER, null, h.manager);
    expect(h.callsOf('update')[0]?.args).toEqual([
      { userId: ORGANIZER },
      { suppressed: false, suppressedReason: null, suppressedBy: null, suppressedAt: null },
    ]);
    expect(h.callsOf('insert')).toHaveLength(0);

    await h.store.setSuppressed(ORGANIZER, { reason: 'fraud', by: MEMBER }, h.manager);
    expect(h.callsOf('values')[0]?.args[0]).toMatchObject({
      userId: ORGANIZER,
      suppressed: true,
      suppressedReason: 'fraud',
      suppressedBy: MEMBER,
      superOrganizer: false,
      featured: false,
    });
  });

  it('pages, lists featured organizers and deletes a reputation', async () => {
    const h = store({ answers: { findAndCount: [[{ userId: ORGANIZER }], 1] } });
    expect(await h.store.page(10, 0)).toEqual({ rows: [{ userId: ORGANIZER }], total: 1 });
    expect(await h.store.featured(3)).toEqual([]);
    expect(await h.store.deleteReputation(ORGANIZER, h.manager)).toBe(1);

    const none = store({ answers: { delete: {} } });
    expect(await none.store.deleteReputation(ORGANIZER, none.manager)).toBe(0);
  });
});

describe('the insights controllers', () => {
  const principal = { id: MEMBER } as Principal;

  it('reads statistics, and a failed computation is a 503', async () => {
    const figures = { groupId: GROUP };
    const ok = new GroupStatisticsController({ statisticsFor: async () => figures } as never);
    expect(await ok.read({ groupId: GROUP })).toBe(figures);

    const failing = new GroupStatisticsController({
      statisticsFor: async () => {
        throw new StatisticsUnavailableError(GROUP, new Error('db'));
      },
    } as never);
    await expect(failing.read({ groupId: GROUP })).rejects.toThrow(ServiceUnavailableException);

    const boom = new Error('boom');
    const other = new GroupStatisticsController({
      statisticsFor: async () => {
        throw boom;
      },
    } as never);
    await expect(other.read({ groupId: GROUP })).rejects.toBe(boom);
  });

  it('answers the public recognition reads', async () => {
    const controller = new OrganizerRecognitionController({
      featuredOrganizers: async () => [{ userId: ORGANIZER }],
      recognitionOf: async (userId: string) => ({ userId, superOrganizer: true }),
    } as never);
    expect(await controller.featured()).toEqual({ items: [{ userId: ORGANIZER }] });
    expect(await controller.recognition({ userId: ORGANIZER })).toEqual({
      userId: ORGANIZER,
      superOrganizer: true,
    });
  });

  it('pages with defaults and passes the actor to suppress and restore', async () => {
    const calls: unknown[][] = [];
    const controller = new AdminOrganizerReputationController({
      adminPage: async (...args: unknown[]) => {
        calls.push(['adminPage', ...args]);
        return { items: [], total: 0 };
      },
      adminView: async () => {
        throw new ReputationNotFoundError(ORGANIZER);
      },
      suppress: async (...args: unknown[]) => {
        calls.push(['suppress', ...args]);
        return {};
      },
      restore: async (...args: unknown[]) => {
        calls.push(['restore', ...args]);
        return {};
      },
    } as never);

    await controller.list({} as never);
    await controller.list({ limit: 5, offset: 10 } as never);
    await controller.suppress(principal, { userId: ORGANIZER }, { reason: 'r' } as never);
    await controller.restore(principal, { userId: ORGANIZER }, { reason: 'ok' } as never);
    await expect(controller.read({ userId: ORGANIZER })).rejects.toThrow(NotFoundException);

    expect(calls).toEqual([
      ['adminPage', 25, 0],
      ['adminPage', 5, 10],
      ['suppress', MEMBER, ORGANIZER, 'r'],
      ['restore', MEMBER, ORGANIZER, 'ok'],
    ]);
  });
});
