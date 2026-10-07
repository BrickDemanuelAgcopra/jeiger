/**
 * Data Licensing — the pure vocabulary (TASK-106m · `MON-3`). Every control
 * is swept against the contracts' own tables in both directions; the rows it
 * homes are catalogued and homed nowhere else; the node is held to the
 * controller's own permissions.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CONFIG_KEYS,
  DATASET_ACTIONS,
  DATASET_STATUSES,
  DATA_LICENCE_ACTORS,
  DATA_LICENCE_BILLING_STATUSES,
  DATA_LICENCE_INVOICE_STATUSES,
  DATA_LICENCE_STATUSES,
  DATA_LICENSING_CONSENT_BASES,
  DataLicenceDecisionSchema,
  dataLicenceTransition,
  datasetTransition,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { AD_CONSOLES } from '@/lib/ad-consoles';
import {
  BILLING_STATUS_TONES,
  CONSENT_BASIS_TEXT,
  DATA_LICENSING_CONSOLE,
  DATA_LICENSING_OUTCOMES,
  DATA_LICENSING_PATH,
  INVOICES_PATH,
  INVOICE_STATUS_TEXT,
  INVOICE_STATUS_TONES,
  OUTCOME_OF_DATASET_ACTION,
  OUTCOME_OF_LICENCE_MOVE,
  dataLicensingOutcomeOf,
  datasetActionsFor,
  datasetEditable,
  datasetFilterOf,
  droppedIds,
  invoiceFilterOf,
  kMinText,
  licenceFilterOf,
  licenceMovesToDraw,
  sourceColumns,
} from '@/lib/data-licensing-consoles';
import { NAV_NODES } from '@/lib/nav';

const ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_MOVES = (['offer', 'decline', 'terminate'] as const).filter(
  (move) => DATA_LICENCE_ACTORS[move] === 'admin',
);

describe('datasets', () => {
  it('offers exactly the moves datasetTransition allows, from every status', () => {
    for (const status of DATASET_STATUSES) {
      for (const action of DATASET_ACTIONS) {
        expect(datasetActionsFor(status).includes(action), `${status} × ${action}`).toBe(
          datasetTransition(status, action) !== null,
        );
      }
    }
  });

  it('edits a draft only (the service’s not_published)', () => {
    expect(DATASET_STATUSES.filter((status) => datasetEditable(status))).toEqual(['draft']);
  });

  it('splits a source’s columns by role in its own order', () => {
    expect(
      sourceColumns({
        columns: [
          { name: 'month', role: 'dimension', description: 'm' },
          { name: 'reviews', role: 'measure', description: 'r' },
          { name: 'rating', role: 'dimension', description: 'r' },
        ],
      }),
    ).toEqual({ dimensions: ['month', 'rating'], measures: ['reviews'] });
  });
});

describe('licences', () => {
  it('draws the administrator’s moves exactly where the machine allows them', () => {
    expect(ADMIN_MOVES).toEqual(['offer', 'decline', 'terminate']);
    for (const status of DATA_LICENCE_STATUSES) {
      for (const datasetStatus of [...DATASET_STATUSES, null]) {
        const { moves, offerWaits } = licenceMovesToDraw(status, datasetStatus);
        for (const move of ADMIN_MOVES) {
          const allowed = dataLicenceTransition(status, move) !== null;
          // Offer has a second precondition: the dataset is published now.
          const expected = move === 'offer' ? allowed && datasetStatus === 'published' : allowed;
          expect(moves.includes(move), `${status} × ${move} × ${datasetStatus}`).toBe(expected);
        }
        expect(offerWaits, `${status} × ${datasetStatus}`).toBe(
          dataLicenceTransition(status, 'offer') !== null && datasetStatus !== 'published',
        );
        // Never a licensee's or the system's move.
        expect(moves.every((move) => DATA_LICENCE_ACTORS[move] === 'admin')).toBe(true);
      }
    }
  });

  it('asks a note for both endings, as the write schema does', () => {
    expect(DataLicenceDecisionSchema.safeParse({ note: '' }).success).toBe(false);
    expect(DataLicenceDecisionSchema.safeParse({ note: 'why' }).success).toBe(true);
  });

  it('lands every move on an outcome of the closed list', () => {
    for (const move of ADMIN_MOVES) {
      expect(Object.hasOwn(DATA_LICENSING_OUTCOMES, OUTCOME_OF_LICENCE_MOVE[move])).toBe(true);
    }
    for (const action of DATASET_ACTIONS) {
      expect(Object.hasOwn(DATA_LICENSING_OUTCOMES, OUTCOME_OF_DATASET_ACTION[action])).toBe(true);
    }
    expect(dataLicensingOutcomeOf('offered')).toBe('offered');
    expect(dataLicensingOutcomeOf('constructor')).toBeUndefined();
  });
});

describe('the rules', () => {
  it('words k_min written and unwritten', () => {
    expect(kMinText(5)).toContain('at least 5 distinct people');
    expect(kMinText(undefined)).toMatch(/^Not written/u);
  });

  it('words every consent basis', () => {
    expect(Object.keys(CONSENT_BASIS_TEXT).toSorted()).toEqual(
      [...DATA_LICENSING_CONSENT_BASES].toSorted(),
    );
  });

  it('homes two catalogued rows, which no ad console also homes', () => {
    const catalogued = new Set<string>(CONFIG_KEYS.map((entry) => entry.key));
    for (const key of DATA_LICENSING_CONSOLE.keys) expect(catalogued.has(key), key).toBe(true);
    const adKeys = Object.values(AD_CONSOLES).flatMap((entry) => [...entry.keys] as string[]);
    expect(DATA_LICENSING_CONSOLE.keys.filter((key) => adKeys.includes(key))).toEqual([]);
  });
});

describe('list filters', () => {
  it('keeps what the API reads and drops the rest', () => {
    expect(datasetFilterOf({ status: 'published', after: ID })).toEqual({
      status: 'published',
      after: ID,
    });
    expect(datasetFilterOf({ status: 'gone', after: 'x' })).toEqual({});
    expect(licenceFilterOf({ status: 'requested', datasetId: ID, businessId: 'nope' })).toEqual({
      status: 'requested',
      datasetId: ID,
    });
  });

  it('reads the invoice list’s filters as the API does (TASK-106t)', () => {
    expect(invoiceFilterOf({ status: 'failed', licenceId: ID, businessId: ID, after: ID })).toEqual(
      { status: 'failed', licenceId: ID, businessId: ID, after: ID },
    );
    expect(invoiceFilterOf({ status: 'overdue', licenceId: 'x', after: 'y' })).toEqual({});
    for (const status of DATA_LICENCE_INVOICE_STATUSES) {
      expect(invoiceFilterOf({ status }).status).toBe(status);
    }
    expect(droppedIds({ licenceId: 'x', businessId: ID }, ['licenceId', 'businessId'])).toEqual([
      'licenceId',
    ]);
  });

  it('says which typed ids were dropped', () => {
    expect(droppedIds({ datasetId: 'x', businessId: ID }, ['datasetId', 'businessId'])).toEqual([
      'datasetId',
    ]);
    expect(droppedIds({}, ['datasetId'])).toEqual([]);
  });
});

describe('invoices (TASK-106t)', () => {
  it('words and tones every invoice status and both standings', () => {
    for (const status of DATA_LICENCE_INVOICE_STATUSES) {
      expect(INVOICE_STATUS_TONES[status]).toBeDefined();
      expect(INVOICE_STATUS_TEXT[status].length).toBeGreaterThan(10);
    }
    expect(Object.keys(INVOICE_STATUS_TEXT).toSorted()).toEqual(
      [...DATA_LICENCE_INVOICE_STATUSES].toSorted(),
    );
    for (const standing of DATA_LICENCE_BILLING_STATUSES) {
      expect(BILLING_STATUS_TONES[standing]).toBeDefined();
    }
    expect(INVOICE_STATUS_TONES.failed).toBe('danger');
    expect(BILLING_STATUS_TONES.past_due).toBe('danger');
  });

  it('lists under the section and reads only the invoice routes, never a charge', () => {
    expect(INVOICES_PATH).toBe(`${DATA_LICENSING_PATH}/invoices`);
    const server = readFileSync(
      resolve(import.meta.dirname, '../../src/lib/server/data-licensing.ts'),
      'utf8',
    );
    expect(server).toContain('`/admin/data-licence-invoices${queryString({');
    expect(server).not.toMatch(/data-licence-invoices[^`]*\/pay/u);
  });
});

describe('the node asks what its routes ask', () => {
  const controller = readFileSync(
    resolve(
      import.meta.dirname,
      '../../../api/src/modules/monetization/data-licensing/admin-data-licensing.controller.ts',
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
    expect(routes.length).toBe(
      [...controller.matchAll(/^\s*@(Get|Post|Put|Delete|Patch)\(/gmu)].length,
    );
    // TASK-106j added the two invoice reads (`/admin/data-licence-invoices[/:id]`).
    expect(routes.length).toBe(16);
    for (const [method, key] of routes) expect(key).toBe(method === 'Get' ? 'READ' : 'WRITE');
    expect(/^\s*@Requires\(/mu.test(controller)).toBe(false);
  });

  it('draws the node on the read key', () => {
    const node = NAV_NODES.find((candidate) => candidate.path === DATA_LICENSING_PATH);
    expect(node?.permission).toBe('permission.plan.read');
    expect(node?.built).toBe(true);
  });
});
