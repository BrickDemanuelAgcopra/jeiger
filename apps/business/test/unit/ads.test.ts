/**
 * The Ads console's rules, held to the catalogues they restate (P93a).
 *
 * Each block is a sweep rather than a few examples, because the failure it
 * guards against is drift: a transition added to `AD_CAMPAIGN_TRANSITIONS`, a
 * reason added to `AD_REJECT_REASONS`, a route directory nobody put in the tab
 * catalogue.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AD_CAMPAIGN_KINDS,
  AD_CAMPAIGN_STATUSES,
  AD_PLACEMENTS,
  AD_REJECT_REASONS,
  AD_REVIEW_REASONS,
  AD_SUBJECT_TYPES,
  AdCampaignWriteSchema,
  DENY_REASONS,
  ROLES,
  campaignCancellableByBuyer,
  canTransitionCampaign,
  permissionsForGrants,
  placementAccepts,
} from '@jeiger/contracts';

import { ADS_TABS, adsCampaignPath, adsTabPath, visibleAdsTabs } from '@/lib/ads-nav';
import {
  CAMPAIGN_ACTIONS,
  CAMPAIGN_ACTION_TARGET,
  AD_SURFACE_REFUSALS,
  adRefusalKey,
  addDays,
  adsOutcomeOf,
  campaignActionsFor,
  campaignEditMode,
  defaultReportRange,
  placementsFor,
  reportRangeOf,
  splitCampaigns,
} from '@/lib/ads-view';
import {
  CAMPAIGN_FIELDS as F,
  controlOf,
  parseCampaignForm,
  parsePromotionForm,
  splitCountries,
  splitKeywords,
  subjectOf,
  subjectValue,
} from '@/lib/ads-form';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const PRODUCT = '55555555-2222-4333-8444-666666666666';
const PACKAGE = '66666666-2222-4333-8444-777777777777';

const messages = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../messages/en.json'), 'utf8'),
) as { ads: Record<string, Record<string, string>> };

describe('campaignActionsFor', () => {
  it('offers exactly what the transition table lets the buyer do, for every kind and status', () => {
    for (const kind of AD_CAMPAIGN_KINDS) {
      for (const status of AD_CAMPAIGN_STATUSES) {
        const expected = CAMPAIGN_ACTIONS.filter((action) =>
          action === 'cancel'
            ? campaignCancellableByBuyer(status)
            : (kind === 'auction' || kind === 'enterprise') &&
              // An organization's submit takes a draft only (P101c's service rule).
              !(kind === 'enterprise' && action === 'submit' && status !== 'draft') &&
              canTransitionCampaign(status, CAMPAIGN_ACTION_TARGET[action], 'advertiser'),
        );
        expect(campaignActionsFor({ kind, status }), `${kind}/${status}`).toEqual(expected);
      }
    }
  });

  it('reads as the service behaves at the familiar states', () => {
    expect(campaignActionsFor({ kind: 'auction', status: 'draft' })).toEqual(['submit', 'cancel']);
    expect(campaignActionsFor({ kind: 'auction', status: 'active' })).toEqual(['pause', 'cancel']);
    expect(campaignActionsFor({ kind: 'auction', status: 'paused' })).toEqual(['resume', 'cancel']);
    expect(campaignActionsFor({ kind: 'auction', status: 'completed' })).toEqual([]);
    // A promotion runs for the days it was bought: never paused, never submitted.
    expect(campaignActionsFor({ kind: 'event_boost', status: 'active' })).toEqual(['cancel']);
    expect(campaignActionsFor({ kind: 'featured_masonry', status: 'draft' })).toEqual(['cancel']);
    // An organization's campaign (P101i): submitted from a draft, paused and resumed as an auction.
    expect(campaignActionsFor({ kind: 'enterprise', status: 'draft' })).toEqual([
      'submit',
      'cancel',
    ]);
    expect(campaignActionsFor({ kind: 'enterprise', status: 'rejected' })).not.toContain('submit');
    expect(campaignActionsFor({ kind: 'enterprise', status: 'active' })).toEqual([
      'pause',
      'cancel',
    ]);
  });
});

describe('campaignEditMode', () => {
  it('is the three answers CampaignService.update gives', () => {
    const modes = Object.fromEntries(
      AD_CAMPAIGN_STATUSES.map((status) => [status, campaignEditMode({ kind: 'auction', status })]),
    );
    expect(modes).toEqual({
      draft: 'full',
      awaiting_payment: 'none',
      in_review: 'settings',
      rejected: 'full',
      active: 'settings',
      paused: 'settings',
      suspended: 'none',
      completed: 'none',
      cancelled: 'none',
    });
    for (const status of AD_CAMPAIGN_STATUSES) {
      expect(campaignEditMode({ kind: 'event_boost', status })).toBe('none');
    }
  });
});

describe('refusals', () => {
  it('words every reason the ads module raises, every can() step and a 503', () => {
    for (const code of [...AD_REJECT_REASONS, ...DENY_REASONS, 'service_unavailable']) {
      expect(AD_SURFACE_REFUSALS, code).toContain(code);
    }
  });

  it('has a sentence for every code it claims to word', () => {
    for (const code of AD_SURFACE_REFUSALS) {
      const key = adRefusalKey(code);
      expect(key).toBe(`ads.refusals.${code}`);
      expect(messages.ads['refusals']?.[code], code).toBeTypeOf('string');
    }
  });

  it('keeps the API sentence for a code it does not know', () => {
    expect(adRefusalKey('something_new')).toBeUndefined();
    expect(adRefusalKey(undefined)).toBeUndefined();
  });

  it('words every rule a reviewer may reject for, in both languages (TASK-319)', () => {
    for (const file of ['en.json', 'es.json']) {
      const catalogue = JSON.parse(
        readFileSync(resolve(import.meta.dirname, '../../messages', file), 'utf8'),
      ) as {
        ads: { campaign: { reviewReasons?: Record<string, unknown>; reviewReason?: unknown } };
      };
      expect(catalogue.ads.campaign.reviewReason, file).toBeTypeOf('string');
      expect(Object.keys(catalogue.ads.campaign.reviewReasons ?? {}).toSorted(), file).toEqual(
        [...AD_REVIEW_REASONS].toSorted(),
      );
    }
  });

  it('labels every status, kind and placement', () => {
    for (const status of AD_CAMPAIGN_STATUSES)
      expect(messages.ads['statuses']?.[status]).toBeTruthy();
    for (const kind of AD_CAMPAIGN_KINDS) expect(messages.ads['kinds']?.[kind]).toBeTruthy();
    for (const placement of AD_PLACEMENTS)
      expect(messages.ads['placements']?.[placement]).toBeTruthy();
  });
});

describe('placementsFor', () => {
  it('is placementAccepts, in both directions', () => {
    for (const subject of AD_SUBJECT_TYPES) {
      const offered = placementsFor(subject);
      for (const placement of AD_PLACEMENTS) {
        expect(offered.includes(placement), `${subject}/${placement}`).toBe(
          placementAccepts(placement, subject),
        );
      }
    }
  });
});

describe('splitCampaigns', () => {
  it('puts the auction on one side and both promotion kinds on the other', () => {
    const rows = AD_CAMPAIGN_KINDS.map((kind) => ({ kind }) as never);
    const { auctions, promotions } = splitCampaigns(rows);
    expect(auctions.map((row: { kind: string }) => row.kind)).toEqual(['auction']);
    expect(promotions.map((row: { kind: string }) => row.kind)).toEqual([
      'event_boost',
      'featured_masonry',
    ]);
  });
});

describe('the report range', () => {
  it('ends today where the campaign is, not in UTC', () => {
    // 02:00 UTC on 2 March is still 1 March in Los Angeles.
    const now = new Date('2026-03-02T02:00:00Z');
    expect(defaultReportRange(now, 'America/Los_Angeles')).toEqual({
      from: '2026-02-16',
      to: '2026-03-01',
    });
    expect(defaultReportRange(now, 'UTC')).toEqual({ from: '2026-02-17', to: '2026-03-02' });
  });

  it('moves calendar dates across a month and a leap day', () => {
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('accepts only two ordered dates from the query string', () => {
    expect(reportRangeOf('2026-01-01', '2026-01-14')).toEqual({
      from: '2026-01-01',
      to: '2026-01-14',
    });
    expect(reportRangeOf('2026-01-14', '2026-01-01')).toBeUndefined();
    expect(reportRangeOf('yesterday', '2026-01-01')).toBeUndefined();
    expect(reportRangeOf(['2026-01-01'], '2026-01-02')).toBeUndefined();
  });
});

describe('outcomes', () => {
  it('reads only the closed list, so a URL cannot put words on the page', () => {
    expect(adsOutcomeOf('submitted')).toBe('submitted');
    expect(adsOutcomeOf('<script>')).toBeUndefined();
    for (const outcome of [
      'saved',
      'submitted',
      'paused',
      'resumed',
      'cancelled',
      'billing',
      'bought',
      'paid',
    ]) {
      expect(messages.ads['done']?.[outcome], outcome).toBeTypeOf('string');
    }
  });
});

describe('the tabs', () => {
  const adsDir = resolve(import.meta.dirname, '../../src/app/(dashboard)/b/[businessId]/ads');

  it('each has a page, and every page under ads/ is a tab or a campaign', () => {
    for (const tab of ADS_TABS) {
      expect(existsSync(join(adsDir, tab.segment, 'page.tsx')), tab.segment).toBe(true);
    }
    const dirs = readdirSync(adsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
    const expected = [
      '[campaignId]',
      ...ADS_TABS.map((tab) => tab.segment).filter((segment) => segment !== ''),
    ].toSorted();
    expect(dirs).toEqual(expected);
  });

  it('builds paths under the listing', () => {
    expect(adsTabPath(BUSINESS, '')).toBe(`/b/${BUSINESS}/ads`);
    expect(adsTabPath(BUSINESS, 'billing')).toBe(`/b/${BUSINESS}/ads/billing`);
    expect(adsCampaignPath(BUSINESS, PRODUCT)).toBe(`/b/${BUSINESS}/ads/${PRODUCT}`);
  });

  it('splits by permission and never by role, as the shipped catalogue grants them', () => {
    const tabsOf = (role: string): string[] =>
      visibleAdsTabs(permissionsForGrants([{ role, scopeId: BUSINESS }])).map((tab) => tab.segment);

    for (const role of ROLES.filter((entry) => entry.scope === 'business')) {
      const held = permissionsForGrants([{ role: role.key, scopeId: BUSINESS }]);
      const expected = ADS_TABS.filter((tab) => tab.anyOf.some((key) => held.includes(key))).map(
        (tab) => tab.segment,
      );
      expect(tabsOf(role.key), role.key).toEqual(expected);
    }
    // The three shapes the e2e walks, named so a catalogue change is seen here first.
    // Marketing reads who pays, so it is drawn the Billing tab too (TASK-093d).
    // …and answers co-brand requests naming the listing (P101l), and books email placements (P106q).
    expect(tabsOf('business.marketing')).toEqual([
      '',
      'new',
      'promotions',
      'co-branding',
      'email',
      'billing',
    ]);
    expect(tabsOf('business.billing_only')).toEqual(['billing']);
    expect(tabsOf('business.customer_service')).toEqual([]);
  });
});

describe('the form reader', () => {
  function campaignForm(overrides: Record<string, string | string[]> = {}): FormData {
    const values: Record<string, string | string[]> = {
      [F.name]: 'Spring',
      [F.objective]: 'traffic',
      [F.subject]: subjectValue({ type: 'product', id: PRODUCT }),
      [F.placements]: ['home_masonry', 'search'],
      [F.countries]: 'gb, ie ,, GB',
      [F.keywords]: 'vegan brunch\ncoffee, coffee',
      [F.bidModel]: 'cpc',
      [F.bid]: '0.45',
      [F.dailyBudget]: '20',
      [F.monthlyBudget]: '',
      [F.pacing]: 'even',
      [F.impressionsPerDay]: '',
      [F.clicksPerDay]: '50',
      [F.startsAt]: '2026-04-01T09:00',
      [F.endsAt]: '',
      [F.headline]: 'Fresh bread',
      [F.body]: '',
      [F.imageMediaId]: '',
      [F.cta]: 'shop',
      ...overrides,
    };
    const form = new FormData();
    for (const [name, value] of Object.entries(values)) {
      for (const each of Array.isArray(value) ? value : [value]) form.append(name, each);
    }
    return form;
  }

  it('produces what the API parses, in minor units, with empty boxes meaning no value', () => {
    const parsed = parseCampaignForm(campaignForm(), 'Europe/London');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(AdCampaignWriteSchema.parse(parsed.data)).toEqual(parsed.data);
    expect(parsed.data.bidMinor).toBe(45);
    expect(parsed.data.dailyBudgetMinor).toBe(2000);
    expect(parsed.data.monthlyBudgetMinor).toBeUndefined();
    expect(parsed.data.limits).toEqual({ impressionsPerDay: null, clicksPerDay: 50 });
    expect(parsed.data.targeting.countries).toEqual(['GB', 'IE']);
    expect(parsed.data.targeting.keywords).toEqual(['vegan brunch', 'coffee']);
    expect(parsed.data.creative).toEqual({
      headline: 'Fresh bread',
      body: null,
      imageMediaId: null,
      cta: 'shop',
    });
    // 09:00 in London in April is BST, so 08:00 UTC.
    expect(parsed.data.startsAt).toBe('2026-04-01T08:00:00.000Z');
    expect(parsed.data.endsAt).toBeNull();
  });

  it('refuses with the API field paths, bound to the form controls', () => {
    const parsed = parseCampaignForm(
      campaignForm({
        [F.placements]: ['event_page', 'home_masonry'],
        [F.subject]: `event:${PRODUCT}`,
      }),
      null,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    const paths = parsed.failure.fieldErrors.map((error) => error.path);
    expect(paths).toContain('placements');
    expect(controlOf('placements')).toBe(F.placements);
    expect(controlOf('bidMinor')).toBe(F.bid);
    expect(controlOf('creative.headline')).toBe(F.headline);
    expect(controlOf('targeting.countries.1')).toBe(F.countries);
  });

  it('keeps a monthly cap below the daily budget a field error, not a silent save', () => {
    const parsed = parseCampaignForm(campaignForm({ [F.monthlyBudget]: '5' }), null);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors.map((error) => controlOf(error.path))).toContain(
      F.monthlyBudget,
    );
  });

  it('sends no targeting for an untouched promotion audience', () => {
    const form = new FormData();
    form.set(F.packageId, PACKAGE);
    form.set(F.subject, subjectValue({ type: 'product', id: PRODUCT }));
    form.set(F.headline, 'Featured');
    form.set(F.cta, 'view');
    form.set(F.countries, '');
    const parsed = parsePromotionForm(form);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data).not.toHaveProperty('targeting');

    form.append(F.platforms, 'ios');
    const narrowed = parsePromotionForm(form);
    // Once one dimension is chosen the schema fills the others with `[]`, which
    // the engine reads as "any" — the same as absent.
    expect(narrowed.ok && narrowed.data.targeting).toMatchObject({ platforms: ['ios'] });
  });

  it('round-trips a subject value and splits lists', () => {
    expect(subjectOf(subjectValue({ type: 'event', id: PRODUCT }))).toEqual({
      type: 'event',
      id: PRODUCT,
    });
    expect(subjectOf('nonsense')).toBeNull();
    expect(splitCountries(' fr ,de fr')).toEqual(['FR', 'DE']);
    expect(splitKeywords('a,\n b ,a')).toEqual(['a', 'b']);
  });
});
