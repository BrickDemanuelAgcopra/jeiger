/**
 * Partnerships/Affiliates ▸ Ordering referrals, and a campaign's budget per
 * location (TASK-339 · `MON-6`; TASK-335 · `ADS-5`): what a test can hold
 * still without a server.
 *
 * Both screens read and decide nothing, so the assertions are about the keys
 * their routes ask (read from the controllers' own source, so a console cannot
 * drift from its guard) and about what the pages must never draw.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@jeiger/contracts';

import { NAV_NODES } from '@/lib/nav';
import {
  AFFILIATES_PATH,
  ORDERING_REFERRALS_PATH,
  ORDERING_STATEMENTS_PATH,
} from '@/lib/partner-consoles';

const API = resolve(import.meta.dirname, '../../../api/src/modules');
const APP = resolve(import.meta.dirname, '../../src/app/(admin)');
const read = (root: string, path: string): string => readFileSync(resolve(root, path), 'utf8');

describe('Ordering referrals', () => {
  const page = read(APP, 'monetization/partnerships-affiliates/ordering-referrals/page.tsx');

  it('is a sub-page of Partnerships/Affiliates, beside Ordering statements, with no nav node', () => {
    expect(ORDERING_REFERRALS_PATH).toBe(`${AFFILIATES_PATH}/ordering-referrals`);
    expect(NAV_NODES.some((node) => node.path.startsWith(ORDERING_REFERRALS_PATH))).toBe(false);
    const statements = read(
      APP,
      'monetization/partnerships-affiliates/ordering-statements/page.tsx',
    );
    expect(statements).toContain('href={ORDERING_REFERRALS_PATH as Route}');
    expect(page).toContain('href={ORDERING_STATEMENTS_PATH as Route}');
    expect(ORDERING_STATEMENTS_PATH).toBe(`${AFFILIATES_PATH}/ordering-statements`);
  });

  it('reads on non-mutating keys, the ones its controllers ask', () => {
    const ordering = read(API, 'restaurant/ordering/ordering-referrals.controller.ts');
    expect(ordering).toContain("const READ = 'permission.plan.read' as const;");
    expect(ordering.match(/^ {2}@RequiresPermission\(READ\)$/gmu)).toHaveLength(2);
    // The admin controller has two routes, both reads.
    const admin = ordering.slice(ordering.indexOf('export class AdminOrderingReferralsController'));
    expect([...admin.matchAll(/^\s*@(Get|Post|Put|Delete|Patch)\(/gmu)].map((m) => m[1])).toEqual([
      'Get',
      'Get',
    ]);
    const clicks = read(API, 'monetization/click-outs/click-outs.controller.ts');
    const adminClicks = clicks.slice(clicks.indexOf('export class AdminClickOutsController'));
    expect(
      adminClicks.match(/@RequiresPermission\('permission\.analytics\.view'\)/gu),
    ).toHaveLength(2);
    for (const key of ['permission.plan.read', 'permission.analytics.view']) {
      expect(PERMISSIONS.find((entry) => entry.key === key)?.mutating, key).toBe(false);
    }
  });

  it('decides nothing: its only form is the GET filter', () => {
    const body = page.slice(page.indexOf('export default'));
    expect(body.match(/<form/gu)).toHaveLength(1);
    expect(body).toContain('method="get"');
    expect(body).not.toMatch(/CsrfField|Action\b|method="post"/u);
    expect(body).not.toMatch(/userId|email/iu);
  });
});

describe('a campaign’s budget per location', () => {
  it('is read on permission.ad.read through a route of its own', () => {
    const controller = read(API, 'ads/enterprise/admin-ad-contracts.controller.ts');
    expect(controller).toMatch(
      /@Get\('campaigns\/:campaignId\/location-budgets'\)\n {2}@RequiresPermission\(READ\)/u,
    );
    expect(controller).toContain("const READ = 'permission.ad.read';");
    // Nothing writes a budget from the console.
    expect(controller).not.toMatch(/@(Put|Post|Delete|Patch)\('campaigns\/:campaignId\/location/u);
  });

  it('is drawn only for a brand campaign, and never as a form', () => {
    const page = read(APP, 'advertising/campaigns/[campaignId]/page.tsx');
    expect(page).toContain(
      "campaign.subject.type === 'organization' ? await adCampaignLocationBudgets(campaign.id) : null",
    );
    const panel = page.slice(
      page.indexOf('<Panel\n          title="Budget per location"'),
      page.indexOf('<Panel title="Creative"'),
    );
    expect(panel.length).toBeGreaterThan(200);
    expect(panel).not.toMatch(/<form|<input|Form\b/u);
  });
});
