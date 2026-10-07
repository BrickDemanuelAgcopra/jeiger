/**
 * Syndication networks and email inventory — the pure vocabulary (TASK-106n ·
 * `MON-3`). Every control is swept against the contracts' tables in both
 * directions; the frequency cap has one home; both pages are held to the two
 * controllers' permissions and sit under a built §40 node.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AD_NETWORK_STATUSES,
  CONFIG_KEYS,
  EMAIL_AD_BOOKING_STATUSES,
  EMAIL_AD_SLOT_STATUSES,
  canTransitionAdNetwork,
  canTransitionEmailBooking,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { AD_CONSOLES } from '@/lib/ad-consoles';
import {
  AD_INVENTORY_OUTCOMES,
  EMAIL_ADS_PATH,
  OUTCOME_OF_DECISION,
  OUTCOME_OF_NETWORK_MOVE,
  OUTCOME_OF_SLOT_MOVE,
  PLACEMENTS_PATH,
  SLOT_MOVE_TARGET,
  SYNDICATION_PATH,
  adInventoryOutcomeOf,
  bookingDecisionsFor,
  bookingFilterOf,
  decisionNeedsNote,
  fillRateText,
  networkEditable,
  networkMovesToDraw,
  reportWindowOf,
  slotMovesFor,
  slotTotals,
} from '@/lib/ad-inventory-consoles';
import { NAV_NODES } from '@/lib/nav';
import { SYNDICATION_PATH as COMMISSIONS_SYNDICATION_LINK } from '@/lib/partner-consoles';

const SLOT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-10-06T15:00:00.000Z');

describe('networks', () => {
  it('draws the machine’s moves, activate only with the adapter installed', () => {
    for (const status of AD_NETWORK_STATUSES) {
      for (const adapterRegistered of [true, false]) {
        const { moves, activateWaits } = networkMovesToDraw({ status, adapterRegistered });
        expect(moves.includes('retire'), `${status} retire`).toBe(
          canTransitionAdNetwork(status, 'retired'),
        );
        expect(moves.includes('activate'), `${status} ${adapterRegistered}`).toBe(
          canTransitionAdNetwork(status, 'active') && adapterRegistered,
        );
        expect(activateWaits).toBe(canTransitionAdNetwork(status, 'active') && !adapterRegistered);
      }
    }
  });

  it('edits a name until retired and an adapter only while a draft', () => {
    expect(AD_NETWORK_STATUSES.map((status) => [status, networkEditable(status)])).toEqual([
      ['draft', { name: true, adapter: true }],
      ['active', { name: true, adapter: false }],
      ['retired', { name: false, adapter: false }],
    ]);
  });
});

describe('slots', () => {
  it('offers one move from every status, each landing on a status and an outcome', () => {
    for (const status of EMAIL_AD_SLOT_STATUSES) {
      const moves = slotMovesFor(status);
      expect(moves.length, status).toBe(1);
      for (const move of moves) {
        expect(SLOT_MOVE_TARGET[move]).not.toBe(status);
        expect(SLOT_MOVE_TARGET[move]).not.toBe('draft');
        expect(Object.hasOwn(AD_INVENTORY_OUTCOMES, OUTCOME_OF_SLOT_MOVE[move])).toBe(true);
      }
    }
  });
});

describe('bookings', () => {
  it('draws approve and reject exactly where the machine allows them', () => {
    for (const status of EMAIL_AD_BOOKING_STATUSES) {
      const decisions = bookingDecisionsFor(status);
      expect(decisions.includes('approve'), status).toBe(
        canTransitionEmailBooking(status, 'approved'),
      );
      expect(decisions.includes('reject'), status).toBe(
        canTransitionEmailBooking(status, 'rejected'),
      );
    }
    expect(bookingDecisionsFor('in_review')).toEqual(['approve', 'reject']);
  });

  it('asks a note to reject, read from the write schema', () => {
    expect(decisionNeedsNote('reject')).toBe(true);
    expect(decisionNeedsNote('approve')).toBe(false);
  });

  it('lands every move on an outcome of the closed list', () => {
    for (const outcome of [
      ...Object.values(OUTCOME_OF_DECISION),
      ...Object.values(OUTCOME_OF_NETWORK_MOVE),
    ]) {
      expect(Object.hasOwn(AD_INVENTORY_OUTCOMES, outcome)).toBe(true);
    }
    expect(adInventoryOutcomeOf('approved')).toBe('approved');
    expect(adInventoryOutcomeOf('__proto__')).toBeUndefined();
  });

  it('reads the status filter and the offset, dropping the rest', () => {
    expect(bookingFilterOf({ status: 'in_review', offset: '25' })).toEqual({
      status: 'in_review',
      offset: 25,
    });
    expect(bookingFilterOf({ status: 'pending', offset: '-1' })).toEqual({ offset: 0 });
  });
});

describe('reports', () => {
  it('reads a window, or says it fell back to the last 30 days', () => {
    expect(reportWindowOf(undefined, undefined, NOW)).toEqual({
      from: '2026-09-07',
      to: '2026-10-06',
      adjusted: false,
    });
    expect(reportWindowOf('2026-01-01', '2026-01-31', NOW)).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
      adjusted: false,
    });
    for (const [from, to] of [
      ['2026-02-01', '2026-01-01'],
      ['2026-02-30', '2026-03-01'],
      ['2024-01-01', '2025-01-02'],
      ['yesterday', '2026-01-01'],
      ['2026-01-01', undefined],
    ] as const) {
      expect(reportWindowOf(from, to, NOW).adjusted, `${from}…${to}`).toBe(true);
    }
    expect(reportWindowOf('2025-01-01', '2026-01-01', NOW).adjusted).toBe(false);
  });

  it('sums one slot’s days and draws an unmeasured rate as a dash', () => {
    const day = (slotId: string, considered: number, filled: number) => ({
      slotId,
      day: '2026-10-01',
      considered,
      filled,
      suppressedPremium: considered - filled,
      capped: 0,
      unfilled: 0,
      clicks: 1,
    });
    const totals = slotTotals([day(SLOT, 100, 40), day(OTHER, 50, 50), day(SLOT, 100, 60)], SLOT);
    expect(totals).toEqual({
      considered: 200,
      filled: 100,
      suppressedPremium: 100,
      capped: 0,
      unfilled: 0,
      clicks: 2,
    });
    expect(fillRateText(totals)).toBe('50.0%');
    expect(fillRateText({ considered: 0, filled: 0 })).toBe('—');
  });
});

describe('homes and permissions', () => {
  it('homes the frequency cap once, on the email page', () => {
    expect(AD_CONSOLES.email.keys).toEqual(['ads.email.frequency_cap']);
    expect(CONFIG_KEYS.some((entry) => entry.key === 'ads.email.frequency_cap')).toBe(true);
    const others = Object.entries(AD_CONSOLES)
      .filter(([name]) => name !== 'email')
      .flatMap(([, entry]) => [...entry.keys] as string[]);
    expect(others).not.toContain('ads.email.frequency_cap');
  });

  it('puts both pages under the built Placements node, which asks the ads read', () => {
    const node = NAV_NODES.find((candidate) => candidate.path === PLACEMENTS_PATH);
    expect(node?.built).toBe(true);
    expect(node?.permission).toBe('permission.ad.read');
    for (const path of [SYNDICATION_PATH, EMAIL_ADS_PATH])
      expect(path.startsWith(`${PLACEMENTS_PATH}/`)).toBe(true);
    // Commissions & Rev-Share links a network row to the same page.
    expect(COMMISSIONS_SYNDICATION_LINK).toBe(SYNDICATION_PATH);
  });

  it.each([
    ['syndication/admin-ad-networks.controller.ts', 6],
    ['email/admin-email-ads.controller.ts', 7],
  ])('%s: every GET is permission.ad.read, every write permission.ad.manage', (file, count) => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../../../api/src/modules/ads', file),
      'utf8',
    );
    expect(source).toContain("const READ = 'permission.ad.read';");
    expect(source).toContain("const MANAGE = 'permission.ad.manage';");
    const routes = [
      ...source.matchAll(
        /@(Get|Post|Put|Delete|Patch)\('[^']*'\)\s*\n(?:\s*@[^\n]*\n)*?\s*@RequiresPermission\((READ|MANAGE)\)/gu,
      ),
    ].map((match) => [match[1], match[2]]);
    expect(routes.length).toBe(
      [...source.matchAll(/^\s*@(Get|Post|Put|Delete|Patch)\(/gmu)].length,
    );
    expect(routes.length).toBe(count);
    for (const [method, key] of routes) expect(key).toBe(method === 'Get' ? 'READ' : 'MANAGE');
    expect(/^\s*@Requires\(/mu.test(source)).toBe(false);
  });
});
