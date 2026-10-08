/**
 * Partnerships/Affiliates and Commissions & Rev-Share — the pure vocabulary
 * (TASK-106l · `MON-4`, `MON-3`). Every control the console draws is swept
 * against the contracts' own tables in both directions, so a button exists
 * exactly where the service would accept the press; the nodes are held to
 * the controller's own permissions.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AFFILIATE_PAYOUT_STATUSES,
  ORDERING_STATEMENT_OUTCOMES,
  AFFILIATE_CONVERSION_STATES,
  AFFILIATE_REFUSAL_REASONS,
  FEE_STREAMS,
  LINKING_PARTNER_KINDS,
  PARTNER_ACTIONS,
  PARTNER_CONTRACT_ACTIONS,
  PARTNER_CONTRACT_STATES,
  PARTNER_KINDS,
  PARTNER_STATES,
  partnerActionNeedsReason,
  partnerContractTransition,
  partnerTransition,
  type Partner,
  type PartnerContract,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { NAV_NODES } from '@/lib/nav';
import {
  PAYOUT_STATUS_TEXT,
  PAYOUT_STATUS_TONES,
  STATEMENT_OUTCOME_LABELS,
  payoutFilterOf,
  statementFilterOf,
  statementLinesOf,
  AFFILIATES_PATH,
  COMMISSIONS_PATH,
  COMMISSION_STREAMS,
  CONVERSION_STATE_LABELS,
  OUTCOME_OF_CONTRACT_ACTION,
  OUTCOME_OF_PARTNER_ACTION,
  PARTNER_OUTCOMES,
  REFUSAL_REASON_TEXT,
  contractActionsFor,
  contractsWritable,
  conversionFilterOf,
  droppedPartnerId,
  feeRowText,
  linkMaking,
  partnerActionsFor,
  partnerFilterOf,
  partnerIdHref,
  partnerOutcomeOf,
  partnerPath,
  reasonNeededFor,
} from '@/lib/partner-consoles';

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-10-06T12:00:00.000Z');

function contract(overrides: Partial<PartnerContract> = {}): PartnerContract {
  return {
    id: ID,
    partnerId: ID,
    state: 'active',
    startsAt: '2026-10-01T00:00:00.000Z',
    endsAt: null,
    cookieWindowDays: 30,
    attributionModel: 'last_click',
    terms: null,
    activatedAt: '2026-10-01T00:00:00.000Z',
    endedAt: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('partner standing', () => {
  it('offers exactly the moves partnerTransition allows, from every state', () => {
    for (const state of PARTNER_STATES) {
      for (const action of PARTNER_ACTIONS) {
        expect(partnerActionsFor(state).includes(action), `${state} × ${action}`).toBe(
          partnerTransition(state, action) !== null,
        );
      }
    }
    expect(partnerActionsFor('terminated')).toEqual([]);
  });

  it('asks a reason exactly where the service refuses one missing', () => {
    for (const state of PARTNER_STATES) {
      const offered = partnerActionsFor(state);
      expect(reasonNeededFor(offered)).toEqual(
        offered.filter((action) => partnerActionNeedsReason(action)),
      );
    }
    expect(reasonNeededFor(['activate'])).toEqual([]);
    expect(reasonNeededFor(['suspend', 'terminate'])).toEqual(['suspend', 'terminate']);
  });

  it('lands every action on an outcome of the closed list', () => {
    for (const action of PARTNER_ACTIONS) {
      expect(Object.hasOwn(PARTNER_OUTCOMES, OUTCOME_OF_PARTNER_ACTION[action])).toBe(true);
    }
    for (const action of PARTNER_CONTRACT_ACTIONS) {
      expect(Object.hasOwn(PARTNER_OUTCOMES, OUTCOME_OF_CONTRACT_ACTION[action])).toBe(true);
    }
    expect(partnerOutcomeOf('linked')).toBe('linked');
    expect(partnerOutcomeOf('toString')).toBeUndefined();
    expect(partnerOutcomeOf(['linked'])).toBeUndefined();
  });
});

describe('contracts', () => {
  it('offers exactly the moves partnerContractTransition allows', () => {
    for (const state of PARTNER_CONTRACT_STATES) {
      for (const action of PARTNER_CONTRACT_ACTIONS) {
        expect(contractActionsFor(state).includes(action), `${state} × ${action}`).toBe(
          partnerContractTransition(state, action) !== null,
        );
      }
    }
  });

  it('takes a contract from any partner but a terminated one (the service’s not_active)', () => {
    expect(PARTNER_STATES.filter((state) => !contractsWritable(state))).toEqual(['terminated']);
  });
});

describe('making a link', () => {
  it('is drawn only for a linking kind that is active with a contract in force', () => {
    const contracts: readonly (PartnerContract | null)[] = [
      null,
      contract(),
      contract({ startsAt: '2026-11-01T00:00:00.000Z' }),
      contract({ endsAt: '2026-10-05T00:00:00.000Z' }),
      contract({ endsAt: NOW.toISOString() }),
      contract({ state: 'draft' }),
      contract({ state: 'ended' }),
    ];
    for (const kind of PARTNER_KINDS) {
      for (const state of PARTNER_STATES) {
        for (const held of contracts) {
          const partner: Pick<Partner, 'kind' | 'state' | 'contract'> = {
            kind,
            state,
            contract: held,
          };
          // The service's own order: not_linking, then not_active (state, then contract).
          const inForce =
            held !== null &&
            held.state === 'active' &&
            Date.parse(held.startsAt) <= NOW.getTime() &&
            (held.endsAt === null || NOW.getTime() < Date.parse(held.endsAt));
          const expected = LINKING_PARTNER_KINDS.includes(kind) && state === 'active' && inForce;
          const verdict = linkMaking(partner, NOW);
          expect(verdict.allowed, `${kind} ${state} ${JSON.stringify(held)}`).toBe(expected);
          if (!verdict.allowed) expect(verdict.why.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('says an integration carries no links before anything else', () => {
    const verdict = linkMaking({ kind: 'integration', state: 'pending', contract: null }, NOW);
    expect(verdict).toEqual({ allowed: false, why: 'An integration partner carries no links.' });
  });
});

describe('conversions', () => {
  it('words every state and every refusal reason', () => {
    expect(Object.keys(CONVERSION_STATE_LABELS).toSorted()).toEqual(
      [...AFFILIATE_CONVERSION_STATES].toSorted(),
    );
    expect(Object.keys(REFUSAL_REASON_TEXT).toSorted()).toEqual(
      [...AFFILIATE_REFUSAL_REASONS].toSorted(),
    );
  });
});

describe('list filters', () => {
  it('keeps what the API reads and drops the rest, never sending it', () => {
    expect(partnerFilterOf({ state: 'active', kind: 'brand', after: ID })).toEqual({
      state: 'active',
      kind: 'brand',
      after: ID,
    });
    expect(partnerFilterOf({ state: 'gone', kind: ['brand'], after: 'nope' })).toEqual({});
    expect(conversionFilterOf({ partnerId: ID, state: 'refused' })).toEqual({
      partnerId: ID,
      state: 'refused',
    });
    expect(conversionFilterOf({ partnerId: 'abc', state: 'pending' })).toEqual({});
  });

  it('says when a typed partner id was dropped', () => {
    expect(droppedPartnerId({ partnerId: 'abc' })).toBe(true);
    expect(droppedPartnerId({ partnerId: ID })).toBe(false);
    expect(droppedPartnerId({ partnerId: '  ' })).toBe(false);
    expect(droppedPartnerId({})).toBe(false);
  });
});

describe('commission streams', () => {
  it('names only streams the fee schedule has, each once', () => {
    const streams = COMMISSION_STREAMS.map((entry) => entry.stream);
    expect(new Set(streams).size).toBe(streams.length);
    for (const stream of streams) expect(FEE_STREAMS).toContain(stream);
  });

  it('leads a row’s partner id to the console of what it names', () => {
    expect(partnerIdHref('partner', ID)).toBe(partnerPath(ID));
    expect(partnerIdHref('program', ID)).toBe(
      `/monetization/certified-partner-program/programs/${ID}`,
    );
    expect(partnerIdHref('network', ID)).toBe('/advertising/placements/syndication');
    expect(partnerIdHref(null, ID)).toBeNull();
  });

  it('writes a rate as a percentage, a fixed fee or a ladder', () => {
    expect(feeRowText({ feeType: 'pct', value: 1250, currency: 'CAD', tiers: null })).toBe(
      '12.50%',
    );
    expect(feeRowText({ feeType: 'fixed', value: 500, currency: 'JPY', tiers: null })).toContain(
      '500',
    );
    expect(
      feeRowText({
        feeType: 'tiered',
        value: null,
        currency: 'USD',
        tiers: [
          { upTo: 1000, bps: 100, fixed: 0 },
          { upTo: null, bps: 50, fixed: 0 },
        ],
      }),
    ).toBe('tiered, 2 rungs');
  });
});

describe('the nodes ask what their routes ask', () => {
  const controller = readFileSync(
    resolve(
      import.meta.dirname,
      '../../../api/src/modules/monetization/affiliates/admin-partners.controller.ts',
    ),
    'utf8',
  );

  it('every GET is permission.plan.read and every write permission.finance.manage', () => {
    expect(controller).toContain("const READ = 'permission.plan.read' as const;");
    expect(controller).toContain("const WRITE = 'permission.finance.manage' as const;");
    const routes = [
      ...controller.matchAll(
        /@(Get|Post|Put|Delete|Patch)\('[^']*'\)\s*\n(?:\s*@[^\n]*\n)*?\s*@RequiresPermission\((READ|WRITE)\)/gu,
      ),
    ].map((match) => [match[1], match[2]]);
    // Every route decorator was matched with its key — none left unread.
    expect(routes.length).toBe(
      [...controller.matchAll(/^\s*@(Get|Post|Put|Delete|Patch)\(/gmu)].length,
    );
    // TASK-106i added the payouts' list, read and retry.
    expect(routes.length).toBe(16);
    for (const [method, key] of routes) expect(key).toBe(method === 'Get' ? 'READ' : 'WRITE');
    expect(/^\s*@Requires\(/mu.test(controller)).toBe(false);
  });

  it('draws both nodes on the read key', () => {
    for (const path of [AFFILIATES_PATH, COMMISSIONS_PATH]) {
      const node = NAV_NODES.find((candidate) => candidate.path === path);
      expect(node?.permission, path).toBe('permission.plan.read');
      expect(node?.built, path).toBe(true);
    }
  });
});

describe('payouts and ordering statements (TASK-106u)', () => {
  const NL = String.fromCharCode(10);

  it('words and tones every payout status and every statement outcome', () => {
    for (const status of AFFILIATE_PAYOUT_STATUSES) {
      expect(PAYOUT_STATUS_TONES[status]).toBeDefined();
      expect(PAYOUT_STATUS_TEXT[status].length).toBeGreaterThan(10);
    }
    expect(Object.keys(STATEMENT_OUTCOME_LABELS).toSorted()).toEqual(
      [...ORDERING_STATEMENT_OUTCOMES].toSorted(),
    );
  });

  it('reads the payout and statement filters as the API does', () => {
    expect(payoutFilterOf({ partnerId: ID, status: 'failed', after: ID })).toEqual({
      partnerId: ID,
      status: 'failed',
      after: ID,
    });
    expect(payoutFilterOf({ partnerId: 'x', status: 'lost' })).toEqual({});
    expect(statementFilterOf({ provider: 'ubereats' })).toEqual({ provider: 'ubereats' });
    expect(statementFilterOf({ provider: 'Uber Eats', after: 'x' })).toEqual({});
  });

  it('reads a commission in its own line’s currency exponent', () => {
    const read = statementLinesOf(
      [
        'a | accepted | 12.5 | GBP',
        'b | accepted | 7 | JPY',
        'c | rejected | 1.234 | BHD | why',
      ].join(NL),
    );
    expect(read).toEqual({
      ok: true,
      lines: [
        {
          providerOrderId: 'a',
          verdict: 'accepted',
          commissionMinor: 1250,
          currency: 'GBP',
          note: null,
        },
        {
          providerOrderId: 'b',
          verdict: 'accepted',
          commissionMinor: 7,
          currency: 'JPY',
          note: null,
        },
        {
          providerOrderId: 'c',
          verdict: 'rejected',
          commissionMinor: 1234,
          currency: 'BHD',
          note: 'why',
        },
      ],
    });
    expect(statementLinesOf('a | accepted | 1.5 | JPY')).toEqual({
      ok: false,
      problems: ['Line 1: “1.5” is not an amount in JPY (e.g. 12.50).'],
    });
  });

  it('refuses an empty statement and one longer than the API takes', () => {
    expect(statementLinesOf(`  ${NL} `)).toEqual({
      ok: false,
      problems: ['Enter at least one order.'],
    });
    const many = Array.from(
      { length: 501 },
      (_, index) => `o${String(index)} | accepted | 1 | GBP`,
    );
    expect(statementLinesOf(many.join(NL)).ok).toBe(false);
    expect(statementLinesOf(many.slice(0, 500).join(NL)).ok).toBe(true);
  });

  it('no longer tells an operator that payouts or reconciliation are unbuilt', () => {
    for (const entry of COMMISSION_STREAMS) {
      expect(entry.reconciled, entry.stream).not.toMatch(/not built|TASK-106i/u);
    }
  });

  it('holds the ordering statements console to its controller’s keys', () => {
    const controller = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../api/src/modules/restaurant/ordering/admin-ordering-statements.controller.ts',
      ),
      'utf8',
    );
    expect(controller).toContain("const READ = 'permission.plan.read' as const;");
    expect(controller).toContain("const WRITE = 'permission.finance.manage' as const;");
    const keys = [...controller.matchAll(/@RequiresPermission\((READ|WRITE)\)/gu)].map(
      (match) => match[1],
    );
    const methods = [...controller.matchAll(/^\s*@(Get|Post|Put|Delete|Patch)\(/gmu)].map(
      (match) => match[1],
    );
    expect(methods).toEqual(['Get', 'Post', 'Get']);
    expect(keys).toEqual(['READ', 'WRITE', 'READ']);
  });
});
