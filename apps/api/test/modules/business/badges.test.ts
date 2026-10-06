/**
 * `BusinessBadgeService` — feature map §7's badge row, and the one placeholder
 * in it.
 *
 * The rule itself (`computeBusinessBadges`) is asserted in
 * `packages/contracts/test/business.test.ts`. What is asserted here is the two
 * `ConfigStore` reads in front of it, and the property that makes the whole
 * design work: **nothing is stored**, so a badge cannot outlive the fact it
 * stood for.
 *
 * The response-quality badge is the honest half. Its thresholds exist; its
 * *inputs* are P24's business inbox, and until then no listing has a reply rate
 * at all. Absent is the answer — not zero, which would withhold it from
 * everybody, and not a hundred, which would award it to everybody.
 */

import { describe, expect, it } from 'vitest';

import { BusinessBadgeService } from '../../../src/modules/business/badges/business-badge.service.js';
import { fakeConfig } from './support/fakes.js';

const CREATED = new Date('2026-06-01T00:00:00Z');
const INSIDE_WINDOW = new Date('2026-07-01T00:00:00Z');
const OUTSIDE_WINDOW = new Date('2026-11-01T00:00:00Z');

const fresh = {
  createdAt: CREATED,
  claimedAt: null,
  verifiedAt: null,
  licenseVerifiedAt: null,
};

describe('derived badges', () => {
  it('reads the window from business.hot_and_new_days', async () => {
    const badges = new BusinessBadgeService(fakeConfig());
    expect(await badges.badgesOf(fresh, {}, INSIDE_WINDOW)).toEqual(['hot_and_new']);
    expect(await badges.badgesOf(fresh, {}, OUTSIDE_WINDOW)).toEqual([]);
  });

  it('honours a region override of the window', async () => {
    const badges = new BusinessBadgeService(fakeConfig({ 'business.hot_and_new_days': 7 }));
    expect(await badges.badgesOf(fresh, { region: 'GB' }, INSIDE_WINDOW)).toEqual([]);
  });

  it('derives claimed, verified and licensed from the row', async () => {
    const badges = new BusinessBadgeService(fakeConfig());
    expect(
      await badges.badgesOf(
        {
          createdAt: CREATED,
          claimedAt: CREATED,
          verifiedAt: CREATED,
          licenseVerifiedAt: CREATED,
        },
        {},
        OUTSIDE_WINDOW,
      ),
    ).toEqual(['claimed', 'verified', 'verified_license']);
  });

  it('awards no response-quality badge while P24 supplies nothing', async () => {
    const badges = new BusinessBadgeService(fakeConfig());
    expect(await badges.badgesOf(fresh, {}, OUTSIDE_WINDOW)).not.toContain('response_quality');
  });
});

describe('a page of listings', () => {
  it('reads the config once and answers for every row', async () => {
    const badges = new BusinessBadgeService(fakeConfig());
    const rows = [
      fresh,
      { ...fresh, claimedAt: CREATED },
      { ...fresh, createdAt: new Date('2020-01-01T00:00:00Z') },
    ];

    expect(await badges.badgesForMany(rows, {}, INSIDE_WINDOW)).toEqual([
      ['hot_and_new'],
      ['hot_and_new', 'claimed'],
      [],
    ]);
  });

  it('answers an empty page with an empty list', async () => {
    const badges = new BusinessBadgeService(fakeConfig());
    expect(await badges.badgesForMany([], {})).toEqual([]);
  });
});

const PROGRAM = 'c0000000-0000-4000-8000-000000000001';

/** A `CERTIFIED_BUSINESSES` stand-in that records what it was asked. */
function portAnswering(certified: readonly string[]) {
  const asked: string[][] = [];
  return {
    asked,
    port: {
      async certifiedAmong(ids: readonly string[]) {
        asked.push([...ids]);
        return new Set(ids.filter((id) => certified.includes(id)));
      },
      async certifiedProgramsAmong(ids: readonly string[]) {
        asked.push([...ids]);
        return new Map(
          ids
            .filter((id) => certified.includes(id))
            .map((id) => [id, [{ programId: PROGRAM, badgeLabel: 'RepairPal Certified' }]]),
        );
      },
    },
  };
}

/*
 * TASK-106a · `MON-3`. `certified` is the one badge not derived from the row:
 * it is asked of the Certified Partner Program through `CERTIFIED_BUSINESSES`,
 * per request, for subjects that carry their id — and a root without the port
 * gives no such badge.
 */
describe('the certified badge', () => {
  const PLUMBER = 'b0000000-0000-4000-8000-000000000001';
  const BAKERY = 'b0000000-0000-4000-8000-000000000002';
  const old = { ...fresh, createdAt: new Date('2020-01-01T00:00:00Z') };

  it('awards it to a listing the program says is certified, and to nobody else', async () => {
    const { port } = portAnswering([PLUMBER]);
    const badges = new BusinessBadgeService(fakeConfig(), port);
    expect(await badges.badgesOf({ ...old, id: PLUMBER }, {}, INSIDE_WINDOW)).toEqual([
      'certified',
    ]);
    expect(await badges.badgesOf({ ...old, id: BAKERY }, {}, INSIDE_WINDOW)).toEqual([]);
  });

  it('asks once for a page, and only about rows that carry an id', async () => {
    const { port, asked } = portAnswering([BAKERY]);
    const badges = new BusinessBadgeService(fakeConfig(), port);
    expect(
      await badges.badgesForMany(
        [{ ...old, id: PLUMBER }, { ...old, id: BAKERY }, old],
        {},
        INSIDE_WINDOW,
      ),
    ).toEqual([[], ['certified'], []]);
    expect(asked).toEqual([[PLUMBER, BAKERY]]);
  });

  it('gives no such badge without the port, and does not ask about a subject with no id', async () => {
    expect(
      await new BusinessBadgeService(fakeConfig()).badgesOf({ ...old, id: PLUMBER }, {}),
    ).toEqual([]);
    const { port, asked } = portAnswering([PLUMBER]);
    expect(await new BusinessBadgeService(fakeConfig(), port).badgesOf(old, {})).toEqual([]);
    expect(asked).toEqual([]);
  });

  // TASK-106o · q1101: the page shows the program's own label and reads its ranges by id.
  it('names the programs a listing holds the badge in, and none without the port', async () => {
    const { port } = portAnswering([PLUMBER]);
    const badges = new BusinessBadgeService(fakeConfig(), port);
    expect(await badges.certifiedProgramsOf(PLUMBER)).toEqual([
      { programId: PROGRAM, badgeLabel: 'RepairPal Certified' },
    ]);
    expect(await badges.certifiedProgramsOf(BAKERY)).toEqual([]);
    expect(await new BusinessBadgeService(fakeConfig()).certifiedProgramsOf(PLUMBER)).toEqual([]);
  });
});
