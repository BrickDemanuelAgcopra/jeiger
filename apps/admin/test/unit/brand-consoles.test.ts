/**
 * Monetization ▸ White-label Brands — the pure vocabulary (TASK-107e ·
 * `MON-4`). Every control the console draws is swept against the contracts'
 * own tables in both directions, so a button exists exactly where the service
 * would accept the press; the operator precondition is held to the service's
 * source; a theme box is read into exactly what its config catalogue schema
 * accepts; and the node is held to the controllers' own permissions.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  BRAND_ACTIONS,
  BRAND_DOMAIN_STATES,
  BRAND_OPERATOR_SETTINGS,
  BRAND_PAYOUT_STATUSES,
  BRAND_STATES,
  PARTNER_STATES,
  REVENUE_DIMENSIONS,
  brandActionNeedsReason,
  brandTransition,
  configKey,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  BRAND_ACTION_LABELS,
  BRAND_OUTCOMES,
  BRAND_PAYOUT_STATUS_TEXT,
  BRAND_PAYOUT_STATUS_TONES,
  BRAND_STATE_TEXT,
  BRAND_STATE_TONES,
  BRANDS_PATH,
  DOMAIN_STATE_TONES,
  OPENING_BRAND_ACTIONS,
  OUTCOME_OF_BRAND_ACTION,
  THEME_SETTING_LABELS,
  brandActionsFor,
  brandFilterOf,
  brandMovesToDraw,
  brandOutcomeOf,
  brandPath,
  brandPayoutFilterOf,
  brandReasonNeededFor,
  brandRevenueLabel,
  brandWritable,
  domainVerifiable,
  droppedBrandId,
  isThemeSetting,
  payoutErrorText,
  themeTextOf,
  themeValueOf,
} from '@/lib/brand-consoles';
import { NAV_NODES } from '@/lib/nav';

const BRANDS_SOURCE = resolve(import.meta.dirname, '../../../api/src/modules/monetization/brands');
const read = (file: string): string => readFileSync(resolve(BRANDS_SOURCE, file), 'utf8');

const ID = '11111111-1111-4111-8111-111111111111';

describe('the standing a brand is offered', () => {
  it('offers exactly the moves brandTransition allows, both ways', () => {
    for (const state of BRAND_STATES) {
      const offered = brandActionsFor(state);
      for (const action of BRAND_ACTIONS) {
        expect(offered.includes(action), `${state} → ${action}`).toBe(
          brandTransition(state, action) !== null,
        );
      }
    }
    expect(brandActionsFor('retired')).toEqual([]);
  });

  it('asks a reason exactly for the moves the contracts say need one', () => {
    for (const state of BRAND_STATES) {
      const offered = brandActionsFor(state);
      expect(brandReasonNeededFor(offered)).toEqual(
        offered.filter((action) => brandActionNeedsReason(action)),
      );
    }
    expect(brandReasonNeededFor(['suspend', 'retire', 'activate'])).toEqual(['suspend', 'retire']);
  });

  it('withholds the opening moves exactly while the operator partner is not active', () => {
    for (const state of BRAND_STATES) {
      for (const operator of [...PARTNER_STATES, undefined]) {
        const { draw, waits } = brandMovesToDraw(state, operator);
        const allowed = brandActionsFor(state);
        const open = operator === undefined || operator === 'active';
        for (const action of allowed) {
          const opening = OPENING_BRAND_ACTIONS.includes(action);
          expect(draw.includes(action), `${state}/${String(operator)} → ${action}`).toBe(
            open || !opening,
          );
        }
        expect(draw.every((action) => allowed.includes(action))).toBe(true);
        const withheld = allowed.filter((action) => !draw.includes(action));
        expect(waits === null, `${state}/${String(operator)}`).toBe(withheld.length === 0);
        if (waits !== null) expect(waits).toContain(`is ${String(operator)}`);
      }
    }
    expect(brandMovesToDraw('draft', 'pending')).toEqual({
      draw: ['retire'],
      waits:
        'The operator partner is pending, so the brand cannot activate until the partner is active.',
    });
    expect(brandMovesToDraw('suspended', 'suspended').draw).toEqual(['retire']);
    expect(brandMovesToDraw('active', 'suspended').draw).toEqual(['suspend', 'retire']);
  });

  it('withholds the same moves the service checks the operator for', () => {
    const service = read('brands.service.ts');
    expect(service).toContain("input.action === 'activate' || input.action === 'reinstate'");
    expect(service).toContain("partner.state !== 'active'");
    expect([...OPENING_BRAND_ACTIONS].sort()).toEqual(['activate', 'reinstate']);
  });

  it('labels every action and colours every state', () => {
    expect(Object.keys(BRAND_ACTION_LABELS).sort()).toEqual([...BRAND_ACTIONS].sort());
    expect(Object.keys(BRAND_STATE_TONES).sort()).toEqual([...BRAND_STATES].sort());
    expect(Object.keys(BRAND_STATE_TEXT).sort()).toEqual([...BRAND_STATES].sort());
    expect(Object.keys(DOMAIN_STATE_TONES).sort()).toEqual([...BRAND_DOMAIN_STATES].sort());
    for (const action of BRAND_ACTIONS) {
      expect(BRAND_OUTCOMES[OUTCOME_OF_BRAND_ACTION[action]]).toBeTruthy();
    }
  });

  it('writes nothing on a retired brand, and verifies only a pending domain', () => {
    for (const state of BRAND_STATES) expect(brandWritable(state)).toBe(state !== 'retired');
    for (const state of BRAND_DOMAIN_STATES) {
      expect(domainVerifiable(state)).toBe(state === 'pending');
    }
  });
});

describe('a theme box', () => {
  it('covers exactly the operator settings, each catalogued at the brand scope', () => {
    expect(Object.keys(THEME_SETTING_LABELS).sort()).toEqual([...BRAND_OPERATOR_SETTINGS].sort());
    for (const key of BRAND_OPERATOR_SETTINGS) {
      expect(configKey(key)?.scope).toBe('brand');
      expect(isThemeSetting(key)).toBe(true);
    }
    expect(isThemeSetting('rps.best_of')).toBe(false);
    expect(isThemeSetting('brand.disabled_features')).toBe(false);
  });

  it('reads the name trimmed, and refuses an empty or over-long one', () => {
    expect(themeValueOf('site.name', '  Acme Dating ')).toEqual({ ok: true, value: 'Acme Dating' });
    expect(themeValueOf('site.name', '   ').ok).toBe(false);
    expect(themeValueOf('site.name', 'x'.repeat(65)).ok).toBe(false);
  });

  it('reads an address, empty as null, and refuses what is not one', () => {
    for (const key of ['site.logo_url', 'site.favicon_url'] as const) {
      expect(themeValueOf(key, ' https://cdn.example.com/a.png ')).toEqual({
        ok: true,
        value: 'https://cdn.example.com/a.png',
      });
      expect(themeValueOf(key, '')).toEqual({ ok: true, value: null });
      const refused = themeValueOf(key, 'not a url');
      expect(refused).toEqual({ ok: false, message: THEME_SETTING_LABELS[key].hint });
    }
  });

  it('reads colours a line each, prefix and case forgiven, and names a bad line', () => {
    expect(
      themeValueOf('site.brand_colors', 'brand = #FF5A1F\n\n--jeiger-surface: #ffffff\n'),
    ).toEqual({ ok: true, value: { brand: '#ff5a1f', surface: '#ffffff' } });
    expect(themeValueOf('site.brand_colors', '')).toEqual({ ok: true, value: {} });
    expect(themeValueOf('site.brand_colors', 'brand = red')).toEqual({
      ok: false,
      message: 'Line 1: “red” is not a #rrggbb colour.',
    });
    expect(themeValueOf('site.brand_colors', 'brand = #ffffff\nBrand Name = #000000')).toEqual({
      ok: false,
      message:
        'Line 2: expected token = #rrggbb, the token in lower-case letters, digits and hyphens.',
    });
    expect(themeValueOf('site.brand_colors', 'brand=#ffffff\nbrand=#000000')).toEqual({
      ok: false,
      message: 'Line 2: brand is given twice.',
    });
  });

  it('accepts exactly what the catalogue schema accepts', () => {
    const cases: readonly [(typeof BRAND_OPERATOR_SETTINGS)[number], string][] = [
      ['site.name', 'Acme'],
      ['site.name', ''],
      ['site.logo_url', 'https://x.example.com/l.svg'],
      ['site.logo_url', 'ftp:/nope'],
      ['site.favicon_url', ''],
      ['site.brand_colors', 'brand = #123456'],
      ['site.brand_colors', 'brand = #12345'],
    ];
    for (const [key, text] of cases) {
      const read = themeValueOf(key, text);
      if (read.ok) expect(configKey(key)!.schema.safeParse(read.value).success).toBe(true);
    }
    expect(themeValueOf('site.brand_colors', 'brand = #12345').ok).toBe(false);
  });

  it('shows a stored value in the box it is read back from', () => {
    const colours = { brand: '#ff5a1f', 'surface-muted': '#eeeeee' };
    expect(themeValueOf('site.brand_colors', themeTextOf('site.brand_colors', colours))).toEqual({
      ok: true,
      value: colours,
    });
    expect(themeTextOf('site.logo_url', null)).toBe('');
    expect(themeTextOf('site.name', 'JEIGER')).toBe('JEIGER');
    expect(themeTextOf('site.brand_colors', {})).toBe('');
  });
});

describe('revenue by brand', () => {
  it('reads the brand dimension the finance route answers', () => {
    expect(REVENUE_DIMENSIONS).toContain('brand');
  });

  it('names the core, a registered brand, and any other id as an id', () => {
    const names = new Map([[ID, { name: 'Acme Dating', slug: 'acme' }]]);
    expect(brandRevenueLabel('core', names)).toBe('JEIGER core (no brand)');
    expect(brandRevenueLabel(ID, names)).toBe('Acme Dating (acme)');
    expect(brandRevenueLabel('22222222-2222-4222-8222-222222222222', names)).toBe(
      'Brand 22222222-2222-4222-8222-222222222222',
    );
  });
});

describe('payouts', () => {
  it('colours and explains every status', () => {
    expect(Object.keys(BRAND_PAYOUT_STATUS_TONES).sort()).toEqual(
      [...BRAND_PAYOUT_STATUSES].sort(),
    );
    expect(Object.keys(BRAND_PAYOUT_STATUS_TEXT).sort()).toEqual([...BRAND_PAYOUT_STATUSES].sort());
  });

  it('words the service’s own failure reasons and passes Stripe’s through', () => {
    const service = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../api/src/modules/commerce/brand-rev-share/brand-rev-share.service.ts',
      ),
      'utf8',
    );
    for (const reason of ['no_payout_account', 'operator_not_active']) {
      expect(service).toContain(`'${reason}'`);
      expect(payoutErrorText(reason)).toMatch(new RegExp(`^${reason} — `, 'u'));
    }
    expect(payoutErrorText('Your card was declined.')).toBe('Your card was declined.');
    expect(payoutErrorText(null)).toBe('—');
  });
});

describe('filters and outcomes', () => {
  it('drops anything unreadable rather than sending it', () => {
    expect(brandFilterOf({ state: 'active', after: ID })).toEqual({ state: 'active', after: ID });
    expect(brandFilterOf({ state: 'gone', after: 'nope' })).toEqual({});
    expect(brandPayoutFilterOf({ brandId: ID, status: 'failed' })).toEqual({
      brandId: ID,
      status: 'failed',
    });
    expect(brandPayoutFilterOf({ brandId: 'acme', status: 'lost' })).toEqual({});
    expect(droppedBrandId({ brandId: 'acme' })).toBe(true);
    expect(droppedBrandId({ brandId: ID })).toBe(false);
    expect(droppedBrandId({})).toBe(false);
  });

  it('reads only a listed outcome', () => {
    expect(brandOutcomeOf('registered')).toBe('registered');
    expect(brandOutcomeOf('toString')).toBeUndefined();
    expect(brandOutcomeOf(['registered'])).toBeUndefined();
  });

  it('opens a brand under the node', () => {
    expect(brandPath(ID)).toBe(`${BRANDS_PATH}/brands/${ID}`);
  });
});

describe('the node asks what its routes ask', () => {
  /** Every route decorator, with or without a path, and the key it asks. */
  function routesOf(source: string): readonly (readonly [string, string])[] {
    const routes = [
      ...source.matchAll(
        /@(Get|Post|Put|Delete|Patch)\((?:'[^']*')?\)\s*\n(?:\s*@[^\n]*\n)*?\s*@RequiresPermission\((READ|WRITE)\)/gu,
      ),
    ].map((match) => [match[1]!, match[2]!] as const);
    // Every route decorator was matched with its key — none left unread.
    expect(routes.length).toBe(
      [...source.matchAll(/^\s*@(Get|Post|Put|Delete|Patch)\(/gmu)].length,
    );
    return routes;
  }

  it.each([
    ['admin-brands.controller.ts', 15],
    ['admin-brand-payouts.controller.ts', 3],
  ])('%s: every GET is permission.plan.read, every write permission.finance.manage', (file, n) => {
    const source = read(file);
    expect(source).toContain("const READ = 'permission.plan.read' as const;");
    expect(source).toContain("const WRITE = 'permission.finance.manage' as const;");
    const routes = routesOf(source);
    expect(routes.length).toBe(n);
    for (const [method, key] of routes) expect(key).toBe(method === 'Get' ? 'READ' : 'WRITE');
    expect(/^\s*@Requires\(/mu.test(source)).toBe(false);
  });

  it('draws the node on the read key, built', () => {
    const node = NAV_NODES.find((candidate) => candidate.path === BRANDS_PATH);
    expect(node?.label).toBe('White-label Brands');
    expect(node?.permission).toBe('permission.plan.read');
    expect(node?.task).toBe('TASK-107e');
    expect(node?.built).toBe(true);
  });
});
