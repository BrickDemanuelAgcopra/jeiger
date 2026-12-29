/**
 * The P95 consoles' tables, held to the catalogues and to each other (TASK-095).
 *
 * Six sections were built from pure tables — which rows each screen edits,
 * which flags and cases it shows, which decisions a campaign offers — and a
 * table nothing checks is a table that drifts. So:
 *
 * - every key, flag and case type is catalogued;
 * - **one config row has one home**: across these tables, the older consoles'
 *   tables, and every `prefixes={[…]}` a shipped page passes to the config
 *   editor (a prefix cannot be half-owned, P85e — which is how the three
 *   `media.*` voice-note rows P74 had double-homed were found);
 * - each table's screens are built §40 nodes;
 * - the campaign decisions are the transition table's, swept for every status;
 * - the read-only screens import no Server Action at all.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AD_CAMPAIGN_STATUSES,
  AD_CAMPAIGN_TRANSITIONS,
  CASE_ENTITY_TYPES,
  CONFIG_KEYS,
  FLAG_KEYS,
  canTransitionCampaign,
  type AdCampaignStatus,
} from '@jeiger/contracts';
import { formatMoney } from '@jeiger/ui';
import { describe, expect, it } from 'vitest';

import { pageHref } from '@/components/pager';
import { regionOf } from '@/components/services/rules-region';
import {
  AD_CONSOLES,
  adDecisionOf,
  adminCampaignDecisions,
  qualityEditable,
} from '@/lib/ad-consoles';
import { AI_CONSOLES } from '@/lib/ai-consoles';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import {
  DISCOVERY_CONSOLES,
  DISCOVERY_ELSEWHERE,
  featuredSlotInputOf,
} from '@/lib/discovery-consoles';
import { NAV_NODES, navNodeAt } from '@/lib/nav';
import { QA_CONSOLE } from '@/lib/qa-console';
import { RESTAURANT_CONSOLES, dayFilterOf } from '@/lib/restaurant-consoles';
import {
  QUOTE_LEAD_STATUSES,
  SERVICES_CONSOLES,
  questionnaireInputOf,
  quotePriceText,
  rateText,
} from '@/lib/services-consoles';
import { SOCIAL_CONSOLES, SOCIAL_CONSOLE_PATHS } from '@/lib/social-consoles';

const APP = resolve(import.meta.dirname, '../../src/app/(admin)');

type KeyTable = Readonly<Record<string, { readonly keys: readonly string[] }>>;

/** Every P95 table, by the §40 path prefix its screens live under. */
const P95_TABLES: Readonly<Record<string, KeyTable>> = {
  social: SOCIAL_CONSOLES,
  discovery: DISCOVERY_CONSOLES,
  services: SERVICES_CONSOLES,
  restaurants: RESTAURANT_CONSOLES,
  advertising: AD_CONSOLES,
};

/** The older consoles' key tables, which a P95 table must not take a row from. */
const EARLIER_TABLES: readonly KeyTable[] = [DATING_CONSOLES, AI_CONSOLES, { qa: QA_CONSOLE }];

function keysOf(table: KeyTable): string[] {
  return Object.values(table).flatMap((entry) => [...entry.keys]);
}

/** Every `prefixes={['a.', 'b.']}` a shipped page passes, with the page. */
function prefixOwners(): { readonly page: string; readonly prefix: string }[] {
  const found: { page: string; prefix: string }[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = resolve(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name === 'page.tsx') {
        const text = readFileSync(path, 'utf8');
        for (const match of text.matchAll(/prefixes=\{\[([^\]]*)\]\}/gu)) {
          for (const prefix of (match[1] ?? '').matchAll(/'([^']+)'/gu)) {
            found.push({ page: path, prefix: prefix[1] ?? '' });
          }
        }
      }
    }
  };
  walk(APP);
  return found;
}

describe('the P95 console tables', () => {
  const configKeys = new Set<string>(CONFIG_KEYS.map((entry) => entry.key));
  const flagKeys = new Set<string>(FLAG_KEYS.map((entry) => entry.key));
  const caseTypes = new Set<string>(CASE_ENTITY_TYPES);
  const p95Keys = Object.values(P95_TABLES).flatMap(keysOf);

  it('names only catalogued config rows', () => {
    expect(p95Keys.filter((key) => !configKeys.has(key))).toEqual([]);
  });

  it('names only catalogued flags and case subjects', () => {
    for (const rules of Object.values(SOCIAL_CONSOLES)) {
      expect(rules.flags.filter((key) => !flagKeys.has(key))).toEqual([]);
      expect(rules.cases.filter((type) => !caseTypes.has(type))).toEqual([]);
    }
  });

  it('gives every config row one home among themselves', () => {
    expect(p95Keys.length).toBe(new Set(p95Keys).size);
  });

  it('takes no row an earlier console already owns', () => {
    const earlier = new Set(EARLIER_TABLES.flatMap(keysOf));
    expect(p95Keys.filter((key) => earlier.has(key))).toEqual([]);
  });

  it('takes no row a page already owns through a config prefix', () => {
    const owners = prefixOwners();
    expect(owners.length, 'no page passes prefixes — the scan is broken').toBeGreaterThan(5);
    const clashes = p95Keys.flatMap((key) =>
      owners
        .filter((owner) => key.startsWith(owner.prefix))
        .map((owner) => `${key} is also under ${owner.prefix} (${owner.page})`),
    );
    expect(clashes).toEqual([]);
  });

  it('explains search.vector and search.nl and leaves them to AI ▸ Search', () => {
    for (const [key, path] of Object.entries(DISCOVERY_ELSEWHERE)) {
      expect(path).toBe('/ai/search');
      expect(AI_CONSOLES.search.keys).toContain(key);
      expect(p95Keys).not.toContain(key);
    }
  });

  it('keys every Social table to a built §40 node', () => {
    for (const path of Object.values(SOCIAL_CONSOLE_PATHS)) {
      expect(navNodeAt(path)?.built, path).toBe(true);
    }
  });

  it('keys every Discovery table to one of the section’s built children, and covers them all', () => {
    const children = NAV_NODES.filter(
      (node) => node.path.startsWith('/discovery/') && node.built,
    ).map((node) => node.slug);
    expect(Object.keys(DISCOVERY_CONSOLES).toSorted()).toEqual(children.toSorted());
  });

  it('puts every P95 table under a built node', () => {
    for (const [section, table] of Object.entries({
      'services-marketplace': SERVICES_CONSOLES,
      restaurants: RESTAURANT_CONSOLES,
      advertising: { campaigns: AD_CONSOLES.campaigns, placements: AD_CONSOLES.placements },
    })) {
      for (const name of Object.keys(table)) {
        expect(navNodeAt(`/${section}/${name}`)?.built, `/${section}/${name}`).toBe(true);
      }
    }
    expect(navNodeAt('/monetization/ad-auction-cpc')?.built).toBe(true);
  });
});

describe('a campaign’s decisions', () => {
  const EXPECTED: Readonly<Record<AdCampaignStatus, readonly string[]>> = {
    draft: [],
    awaiting_payment: [],
    in_review: ['approve', 'reject', 'cancel'],
    rejected: [],
    active: ['suspend', 'cancel'],
    paused: ['suspend', 'cancel'],
    suspended: ['reinstate', 'cancel'],
    completed: [],
    cancelled: [],
  };

  it.each(AD_CAMPAIGN_STATUSES)('offers exactly what the routes accept from %s', (status) => {
    expect(adminCampaignDecisions(status)).toEqual(EXPECTED[status]);
  });

  it('never offers a move the transition table refuses an admin', () => {
    const target = {
      approve: 'active',
      reject: 'rejected',
      suspend: 'suspended',
      reinstate: 'active',
      cancel: 'cancelled',
    } as const;
    for (const status of AD_CAMPAIGN_STATUSES) {
      for (const decision of adminCampaignDecisions(status)) {
        expect(canTransitionCampaign(status, target[decision], 'admin')).toBe(true);
      }
    }
  });

  it('draws Cancel for an auction campaign, where the route takes it, and for no promotion', () => {
    const adminCancels = AD_CAMPAIGN_STATUSES.filter((status) =>
      AD_CAMPAIGN_TRANSITIONS[status].cancelled?.includes('admin'),
    );
    expect(adminCancels.length).toBeGreaterThan(0);
    const route = readFileSync(
      resolve(import.meta.dirname, '../../../api/src/modules/ads/admin-ads.controller.ts'),
      'utf8',
    );
    // TASK-320 added the route the table had always allowed.
    expect(route).toMatch(/@Post\('campaigns\/:campaignId\/cancel'\)/u);
    for (const status of AD_CAMPAIGN_STATUSES) {
      expect(adminCampaignDecisions(status, 'auction').includes('cancel')).toBe(
        adminCancels.includes(status),
      );
      // A paid promotion is ended by rejecting it in review, which refunds it.
      for (const kind of ['event_boost', 'featured_masonry', 'enterprise'] as const) {
        expect(adminCampaignDecisions(status, kind)).not.toContain('cancel');
      }
    }
  });

  it('lets quality be set until the campaign is over', () => {
    expect(qualityEditable('in_review')).toBe(true);
    expect(qualityEditable('completed')).toBe(false);
    expect(qualityEditable('cancelled')).toBe(false);
  });

  it('reads back only a closed list of outcomes', () => {
    expect(adDecisionOf('reject')).toBe('reject');
    expect(adDecisionOf('quality')).toBe('quality');
    expect(adDecisionOf('delete')).toBeUndefined();
    expect(adDecisionOf(['reject'])).toBeUndefined();
  });
});

describe('the Discovery featured-slot form', () => {
  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  }
  const base = {
    entityType: 'business',
    entityId: '11111111-1111-4111-8111-111111111111',
    note: 'Launch week',
  };

  it('reads empty scope fields as "any"', () => {
    const read = featuredSlotInputOf(form(base));
    expect(read.ok && read.input).toMatchObject({
      query: null,
      categoryId: null,
      locationId: null,
    });
  });

  it('reads a datetime-local value as UTC and refuses one it cannot read', () => {
    const good = featuredSlotInputOf(form({ ...base, startsAt: '2026-10-01T09:30' }));
    expect(good.ok && good.input.startsAt).toBe('2026-10-01T09:30:00.000Z');
    const bad = featuredSlotInputOf(form({ ...base, startsAt: 'not a date:00Z' }));
    expect(!bad.ok && bad.fieldErrors.map((error) => error.path)).toEqual(['startsAt']);
  });

  it('refuses a slot that ends before it starts, on the end field', () => {
    const read = featuredSlotInputOf(
      form({ ...base, startsAt: '2026-10-02T00:00', endsAt: '2026-10-01T00:00' }),
    );
    expect(!read.ok && read.fieldErrors.map((error) => error.path)).toContain('endsAt');
  });

  it('refuses a pin with no reason', () => {
    const read = featuredSlotInputOf(form({ ...base, note: ' ' }));
    expect(!read.ok && read.fieldErrors.map((error) => error.path)).toContain('note');
  });
});

describe('the Services questionnaire form', () => {
  function form(questions: string, active: boolean): FormData {
    const data = new FormData();
    data.set('questions', questions);
    if (active) data.set('active', 'on');
    return data;
  }

  it('refuses text that is not JSON, on the questions field', () => {
    const read = questionnaireInputOf(form('[{', true));
    expect(!read.ok && read.fieldErrors[0]?.code).toBe('invalid_json');
  });

  it('refuses two questions with one key, as the API does', () => {
    const question = { key: 'rooms', type: 'number', label: 'Rooms', required: true };
    const read = questionnaireInputOf(form(JSON.stringify([question, question]), true));
    expect(read.ok).toBe(false);
  });

  it('reads an empty list and an unticked box as no questions, inactive', () => {
    const read = questionnaireInputOf(form('', false));
    expect(read.ok && read.input).toEqual({ questions: [], active: false });
  });
});

describe('the small readers', () => {
  it('words a quote by its type', () => {
    const quote = { currency: 'GBP', amountMinor: 12_000, maxAmountMinor: 15_000 };
    expect(quotePriceText({ ...quote, priceType: 'fixed' }, formatMoney)).toBe(
      formatMoney(12_000, 'GBP'),
    );
    expect(quotePriceText({ ...quote, priceType: 'range' }, formatMoney)).toContain('–');
    expect(
      quotePriceText(
        { priceType: 'on_site', currency: null, amountMinor: null, maxAmountMinor: null },
        formatMoney,
      ),
    ).toBe('priced on site');
  });

  it('draws an unmeasured rate as a dash, never zero', () => {
    expect(rateText(null)).toBe('—');
    expect(rateText(0)).toBe('0%');
    expect(rateText(0.8765)).toBe('87.7%');
  });

  it('keeps Quotes to the statuses a quote is given in', () => {
    expect(QUOTE_LEAD_STATUSES).toEqual(['quoted', 'won', 'lost']);
  });

  it('keeps every filter but the offset in a page link, and drops an empty one', () => {
    expect(pageHref('/x', { status: 'open', businessId: undefined, offset: '25' }, 50)).toBe(
      '/x?status=open&offset=50',
    );
    expect(pageHref('/x', { status: '' }, 0)).toBe('/x');
  });

  it('sends a country code or nothing', () => {
    expect(regionOf(' gb ')).toBe('GB');
    expect(regionOf('GBR')).toBeUndefined();
    expect(regionOf(undefined)).toBeUndefined();
  });

  it('sends a real day or nothing', () => {
    expect(dayFilterOf('2026-09-27')).toBe('2026-09-27');
    expect(dayFilterOf('2026-02-31')).toBeUndefined();
    expect(dayFilterOf('27/09/2026')).toBeUndefined();
  });
});

describe('the read-only P95 screens', () => {
  /*
   * P55's rule: a console over rows another module owns and no document gives
   * an operator a decision over is read-only — and says so. Asserted as "the
   * page imports no Server Action", which is what a control would need.
   */
  const READ_ONLY = [
    'social/messages',
    'social/friends',
    'social/followers',
    'social/blocks',
    'content/comments',
    'services-marketplace/projects',
    'services-marketplace/projects/[projectId]',
    'services-marketplace/quotes',
    'services-marketplace/leads',
    'services-marketplace/appointments',
    'restaurants/reservations',
    'restaurants/waitlists',
    'restaurants/kiosks',
    'advertising/advertisers',
    'money/transactions',
    'money/tickets-dues-donations',
    'money/revenue',
  ];

  it.each(READ_ONLY)('%s imports no Server Action', (path) => {
    const text = readFileSync(resolve(APP, path, 'page.tsx'), 'utf8');
    expect(text).not.toMatch(/from '@\/actions\//u);
    expect(text).not.toMatch(/method="post"/iu);
  });
});
