/**
 * API Plans & Metering ▸ SDK licences — the pure vocabulary (TASK-107j ·
 * `MON-4`). Every control the console draws is swept against the contracts'
 * own tables in both directions, so a button exists exactly where the service
 * would accept the press; the licensee precondition and the licensee rule are
 * held to the service's source; and the page is held to the controllers' own
 * permissions — the API Plans node's.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  PARTNER_KINDS,
  PARTNER_STATES,
  SDK_BILLING_STATUSES,
  SDK_ENGINES,
  SDK_INVOICE_KINDS,
  SDK_INVOICE_STATUSES,
  SDK_KEY_STATUSES,
  SDK_LICENCE_ACTIONS,
  SDK_LICENCE_STATES,
  sdkLicenceActionNeedsReason,
  sdkLicenceTransition,
  sdkUsageRollup,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { API_PLANS_PATH } from '@/lib/api-plans';
import { NAV_NODES } from '@/lib/nav';
import {
  OPENING_SDK_LICENCE_ACTIONS,
  OUTCOME_OF_SDK_ACTION,
  SDK_BILLING_STATUS_TEXT,
  SDK_BILLING_STATUS_TONES,
  SDK_ENGINE_LABELS,
  SDK_INVOICE_ERROR_TEXT,
  SDK_INVOICE_KIND_LABELS,
  SDK_INVOICE_STATUS_TEXT,
  SDK_INVOICE_STATUS_TONES,
  SDK_INVOICES_PATH,
  SDK_KEY_STATUS_TONES,
  SDK_LICENCE_ACTION_LABELS,
  SDK_LICENCE_STATE_TEXT,
  SDK_LICENCE_STATE_TONES,
  SDK_LICENCES_PATH,
  SDK_OUTCOMES,
  droppedLicenceId,
  enginesOf,
  mayHoldSdkLicence,
  sdkInvoiceBaseText,
  sdkInvoiceErrorText,
  sdkInvoiceFilterOf,
  sdkInvoicePath,
  sdkKeyRevocable,
  sdkLicenceActionsFor,
  sdkLicenceFilterOf,
  sdkLicenceMovesToDraw,
  sdkLicencePath,
  sdkLicenceReasonNeededFor,
  sdkLicenceWritable,
  sdkOutcomeOf,
  sdkServingText,
  sdkUsageGrid,
  sdkUsageMonthOf,
} from '@/lib/sdk-licences';

const SDK_SOURCE = resolve(import.meta.dirname, '../../../api/src/modules/monetization/sdk');
const read = (file: string): string => readFileSync(resolve(SDK_SOURCE, file), 'utf8');

const ID = '11111111-1111-4111-8111-111111111111';

describe('the standing a licence is offered', () => {
  it('offers exactly the moves sdkLicenceTransition allows, both ways', () => {
    for (const state of SDK_LICENCE_STATES) {
      const offered = sdkLicenceActionsFor(state);
      for (const action of SDK_LICENCE_ACTIONS) {
        expect(offered.includes(action), `${state} → ${action}`).toBe(
          sdkLicenceTransition(state, action) !== null,
        );
      }
    }
    expect(sdkLicenceActionsFor('ended')).toEqual([]);
  });

  it('asks a reason exactly for the moves the contracts say need one', () => {
    for (const state of SDK_LICENCE_STATES) {
      const offered = sdkLicenceActionsFor(state);
      expect(sdkLicenceReasonNeededFor(offered)).toEqual(
        offered.filter((action) => sdkLicenceActionNeedsReason(action)),
      );
    }
    expect(sdkLicenceReasonNeededFor(['suspend', 'end'])).toEqual(['suspend', 'end']);
  });

  it('withholds the opening moves exactly while the licensee partner is not active', () => {
    for (const state of SDK_LICENCE_STATES) {
      for (const licensee of [...PARTNER_STATES, undefined]) {
        const { draw, waits } = sdkLicenceMovesToDraw(state, licensee);
        const allowed = sdkLicenceActionsFor(state);
        const open = licensee === undefined || licensee === 'active';
        for (const action of allowed) {
          const opening = OPENING_SDK_LICENCE_ACTIONS.includes(action);
          expect(draw.includes(action), `${state}/${String(licensee)} → ${action}`).toBe(
            open || !opening,
          );
        }
        expect(draw.every((action) => allowed.includes(action))).toBe(true);
        const withheld = allowed.filter((action) => !draw.includes(action));
        expect(waits === null, `${state}/${String(licensee)}`).toBe(withheld.length === 0);
        if (waits !== null) expect(waits).toContain(`is ${String(licensee)}`);
      }
    }
    expect(sdkLicenceMovesToDraw('draft', 'pending')).toEqual({
      draw: ['end'],
      waits:
        'The licensee partner is pending, so the licence cannot activate until the partner is active.',
    });
    expect(sdkLicenceMovesToDraw('suspended', 'suspended').draw).toEqual(['end']);
    expect(sdkLicenceMovesToDraw('active', 'terminated').draw).toEqual(['suspend', 'end']);
  });

  it('withholds the same moves the service checks the licensee for', () => {
    const service = read('sdk-licences.service.ts');
    expect(service).toContain("input.action === 'activate' || input.action === 'reinstate'");
    expect(service).toContain("partner.state !== 'active'");
    expect([...OPENING_SDK_LICENCE_ACTIONS].sort()).toEqual(['activate', 'reinstate']);
  });

  it('offers to issue to exactly the partners the service would issue to', () => {
    const service = read('sdk-licences.service.ts');
    expect(service).toContain("partner.kind === 'integration'");
    expect(service).toContain('partner.businessId !== null');
    expect(service).toContain("partner.state !== 'terminated'");
    for (const kind of PARTNER_KINDS) {
      for (const state of PARTNER_STATES) {
        for (const businessId of [ID, null]) {
          expect(mayHoldSdkLicence({ kind, state, businessId }), `${kind}/${state}`).toBe(
            kind === 'integration' && businessId !== null && state !== 'terminated',
          );
        }
      }
    }
  });

  it('labels every action, state and engine', () => {
    expect(Object.keys(SDK_LICENCE_ACTION_LABELS).sort()).toEqual([...SDK_LICENCE_ACTIONS].sort());
    expect(Object.keys(SDK_LICENCE_STATE_TONES).sort()).toEqual([...SDK_LICENCE_STATES].sort());
    expect(Object.keys(SDK_LICENCE_STATE_TEXT).sort()).toEqual([...SDK_LICENCE_STATES].sort());
    expect(Object.keys(SDK_ENGINE_LABELS).sort()).toEqual([...SDK_ENGINES].sort());
    for (const action of SDK_LICENCE_ACTIONS) {
      expect(SDK_OUTCOMES[OUTCOME_OF_SDK_ACTION[action]]).toBeTruthy();
    }
  });

  it('names each engine by the route the engine controller serves', () => {
    const controller = read('sdk-engines.controller.ts');
    for (const engine of SDK_ENGINES) {
      const path = SDK_ENGINE_LABELS[engine].route.replace('POST /public/engines/', '');
      expect(controller, engine).toContain(`'${path}'`);
    }
  });

  it('changes nothing on an ended licence, and revokes only a live key', () => {
    for (const state of SDK_LICENCE_STATES)
      expect(sdkLicenceWritable(state)).toBe(state !== 'ended');
    for (const status of SDK_KEY_STATUSES) {
      expect(sdkKeyRevocable(status)).toBe(status === 'active');
    }
    expect(Object.keys(SDK_KEY_STATUS_TONES).sort()).toEqual([...SDK_KEY_STATUSES].sort());
  });

  it('says why the keys are refused today in the gateway’s order', () => {
    for (const state of SDK_LICENCE_STATES) {
      for (const inForce of [true, false]) {
        for (const billingStatus of SDK_BILLING_STATUSES) {
          const text = sdkServingText({ state, inForce, billingStatus });
          const served = state === 'active' && inForce && billingStatus === 'current';
          expect(text.startsWith('Served'), `${state}/${String(inForce)}/${billingStatus}`).toBe(
            served,
          );
        }
      }
    }
    expect(sdkServingText({ state: 'active', inForce: false, billingStatus: 'past_due' })).toBe(
      'Refused: today is outside its term.',
    );
    expect(sdkServingText({ state: 'active', inForce: true, billingStatus: 'past_due' })).toMatch(
      /402/u,
    );
  });
});

describe('bills', () => {
  it('labels and colours every kind, status and billing standing', () => {
    expect(Object.keys(SDK_INVOICE_KIND_LABELS).sort()).toEqual([...SDK_INVOICE_KINDS].sort());
    expect(Object.keys(SDK_INVOICE_STATUS_TONES).sort()).toEqual([...SDK_INVOICE_STATUSES].sort());
    expect(Object.keys(SDK_INVOICE_STATUS_TEXT).sort()).toEqual([...SDK_INVOICE_STATUSES].sort());
    expect(Object.keys(SDK_BILLING_STATUS_TONES).sort()).toEqual([...SDK_BILLING_STATUSES].sort());
    expect(Object.keys(SDK_BILLING_STATUS_TEXT).sort()).toEqual([...SDK_BILLING_STATUSES].sort());
  });

  it('words the failure reasons the service writes, and passes a card’s own through', () => {
    const service = read('billing/sdk-invoices.service.ts');
    for (const reason of Object.keys(SDK_INVOICE_ERROR_TEXT)) {
      expect(service, reason).toContain(`'${reason}'`);
      expect(sdkInvoiceErrorText(reason)).toMatch(new RegExp(`^${reason} — `, 'u'));
    }
    expect(sdkInvoiceErrorText('card_declined')).toBe('card_declined');
    expect(sdkInvoiceErrorText(null)).toBe('—');
  });

  it('says what each kind is priced on', () => {
    expect(sdkInvoiceBaseText({ kind: 'licence', calls: 12_345 })).toBe(
      '12,345 metered calls (sdk_licence)',
    );
    expect(sdkInvoiceBaseText({ kind: 'rev_share', calls: null })).toMatch(/sdk_rev_share/u);
  });
});

describe('usage', () => {
  it('reads a month, and falls back to this one — saying so only when one was typed', () => {
    const now = new Date('2026-10-08T12:00:00Z');
    expect(sdkUsageMonthOf(undefined, now)).toEqual({ month: '2026-10', adjusted: false });
    expect(sdkUsageMonthOf('2026-09', now)).toEqual({ month: '2026-09', adjusted: false });
    for (const bad of ['2026-13', '2026-9', 'september', ['2026-09']]) {
      expect(sdkUsageMonthOf(bad, now)).toEqual({ month: '2026-10', adjusted: true });
    }
  });

  it('draws a day per row, every engine a cell, and adds up to the rollup', () => {
    const days = [
      { day: '2026-09-02', engine: 'reviews' as const, calls: 4 },
      { day: '2026-09-01', engine: 'rps' as const, calls: 3 },
      { day: '2026-09-02', engine: 'rps' as const, calls: 5 },
    ];
    const grid = sdkUsageGrid(days);
    expect(grid).toEqual([
      { day: '2026-09-01', calls: { rps: 3, matching: 0, reviews: 0 } },
      { day: '2026-09-02', calls: { rps: 5, matching: 0, reviews: 4 } },
    ]);
    for (const { engine, calls } of sdkUsageRollup(days)) {
      expect(grid.reduce((sum, row) => sum + row.calls[engine], 0)).toBe(calls);
    }
    expect(sdkUsageGrid([])).toEqual([]);
  });
});

describe('filters, boxes and outcomes', () => {
  it('drops anything unreadable rather than sending it', () => {
    expect(sdkLicenceFilterOf({ state: 'active', after: ID })).toEqual({
      state: 'active',
      after: ID,
    });
    expect(sdkLicenceFilterOf({ state: 'gone', after: 'nope' })).toEqual({});
    expect(sdkInvoiceFilterOf({ licenceId: ID, kind: 'rev_share', status: 'failed' })).toEqual({
      licenceId: ID,
      kind: 'rev_share',
      status: 'failed',
    });
    expect(sdkInvoiceFilterOf({ licenceId: 'acme', kind: 'tip', status: 'lost' })).toEqual({});
    expect(droppedLicenceId({ licenceId: 'acme' })).toBe(true);
    expect(droppedLicenceId({ licenceId: ID })).toBe(false);
    expect(droppedLicenceId({})).toBe(false);
  });

  it('sends the ticked engines in catalogue order, and leaves anything else for the schema', () => {
    expect(enginesOf(['reviews', 'rps'])).toEqual(['rps', 'reviews']);
    expect(enginesOf([])).toEqual([]);
    expect(enginesOf(['rps', 'chess'])).toEqual(['rps', 'chess']);
  });

  it('reads only a listed outcome', () => {
    expect(sdkOutcomeOf('issued')).toBe('issued');
    expect(sdkOutcomeOf('toString')).toBeUndefined();
    expect(sdkOutcomeOf(['issued'])).toBeUndefined();
  });

  it('lives under API Plans & Metering', () => {
    expect(SDK_LICENCES_PATH).toBe(`${API_PLANS_PATH}/sdk-licences`);
    expect(sdkLicencePath(ID)).toBe(`${SDK_LICENCES_PATH}/licences/${ID}`);
    expect(sdkInvoicePath(ID)).toBe(`${SDK_INVOICES_PATH}/${ID}`);
  });
});

describe('the page asks what its routes ask', () => {
  /** Every route decorator, with or without a path, and the key it asks. */
  function routesOf(source: string): readonly (readonly [string, string])[] {
    const routes = [
      ...source.matchAll(
        /@(Get|Post|Put|Delete|Patch)\((?:'[^']*')?\)\s*\n(?:\s*@[^\n]*\n)*?\s*@RequiresPermission\((SDK_ADMIN_READ|SDK_ADMIN_WRITE)\)/gu,
      ),
    ].map((match) => [match[1]!, match[2]!] as const);
    expect(routes.length).toBe(
      [...source.matchAll(/^\s*@(Get|Post|Put|Delete|Patch)\(/gmu)].length,
    );
    return routes;
  }

  it('reads with permission.api.read and writes with permission.api.manage', () => {
    const constants = read('sdk.constants.ts');
    expect(constants).toContain("SDK_ADMIN_READ = 'permission.api.read'");
    expect(constants).toContain("SDK_ADMIN_WRITE = 'permission.api.manage'");
    const actions = readFileSync(
      resolve(import.meta.dirname, '../../src/actions/sdk.actions.ts'),
      'utf8',
    );
    expect(actions).toContain("const MANAGE = 'permission.api.manage';");
  });

  it.each([
    ['admin-sdk.controller.ts', 8],
    ['admin-sdk-invoices.controller.ts', 2],
  ])('%s: every GET reads, every other route writes, none is gated', (file, n) => {
    const source = read(file);
    const routes = routesOf(source);
    expect(routes.length).toBe(n);
    for (const [method, key] of routes) {
      expect(key).toBe(method === 'Get' ? 'SDK_ADMIN_READ' : 'SDK_ADMIN_WRITE');
    }
    expect(/^\s*@Requires\(/mu.test(source)).toBe(false);
  });

  it('has no admin route that mints a key (PRD §12 q1199)', () => {
    const source = read('admin-sdk.controller.ts');
    expect(source).not.toMatch(/@Post\(':licenceId\/keys'\)/u);
  });

  it('sits under the node whose routes ask the same read key', () => {
    const node = NAV_NODES.find((candidate) => candidate.path === API_PLANS_PATH);
    expect(node?.label).toBe('API Plans & Metering');
    expect(node?.permission).toBe('permission.api.read');
    expect(node?.built).toBe(true);
    expect(NAV_NODES.some((candidate) => candidate.path.startsWith(SDK_LICENCES_PATH))).toBe(false);
  });
});
