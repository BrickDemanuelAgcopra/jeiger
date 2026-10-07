/**
 * Network reach and email placements (TASK-106q · `MON-3`).
 *
 * The Email tab is held to the permission every route asks in the API
 * controllers' own source, and to which routes carry `@Requires` (opting in
 * and requesting do; withdrawing and cancelling never). The reach panel's one
 * control is swept over every campaign kind × status × switch × gate against
 * `campaignCanSyndicate`; Cancel against the booking table; the booking form's
 * reader against the request schema with a sentence per box. A rendered
 * booking form is read back through `new FormData(form)` into what the action
 * sends, and every status, wait and outcome is worded in both catalogues.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  AD_CAMPAIGN_KINDS,
  AD_CAMPAIGN_STATUSES,
  AD_SYNDICATION_STATUSES,
  EMAIL_AD_BOOKING_STATUSES,
  EMAIL_AD_POSITIONS,
  ROLES,
  campaignCanSyndicate,
  canTransitionEmailBooking,
  permissionsForGrants,
  type AdCampaign,
  type EmailAdSlot,
  type GateOutcome,
} from '@jeiger/contracts';

vi.mock('@/actions/ads-placements.actions', () => {
  const idle = vi.fn(async () => undefined);
  return { setNetworkReach: idle, requestEmailBooking: idle, cancelEmailBooking: idle };
});

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { EmailBookingForm } from '@/components/ads/placement-forms';
import { ADS_TABS, visibleAdsTabs } from '@/lib/ads-nav';
import {
  EMAIL_BOOKING_SENTENCES,
  bookableCampaigns,
  campaignNameOf,
  emailBookingCancellable,
  emailBookingPath,
  emailFormWaitOf,
  emailPlacementsPath,
  parseEmailBookingForm,
  reachControlOf,
  reachDayRows,
  sendsProgress,
  slotNameOf,
} from '@/lib/ads-placements';
import { ADS_OUTCOMES } from '@/lib/ads-view';

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const SLOT = '00000000-0000-4000-8000-000000000002';
const CAMPAIGN = '00000000-0000-4000-8000-000000000003';
const NETWORK_A = '00000000-0000-4000-8000-00000000000a';
const NETWORK_B = '00000000-0000-4000-8000-00000000000b';
const MARKETING = 'permission.marketing.manage';

const API = resolve(import.meta.dirname, '../../../api/src/modules/ads');
const REACH_CONTROLLER = `${API}/syndication/business-network-reach.controller.ts`;
const EMAIL_CONTROLLER = `${API}/email/business-email-ads.controller.ts`;

type Catalogue = { ads: Record<string, Record<string, unknown>> };
const CATALOGUES: Readonly<Record<string, Catalogue>> = {
  en: messages as unknown as Catalogue,
  es: esMessages as unknown as Catalogue,
};

function at(catalogue: Catalogue, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[key]
          : undefined,
      catalogue,
    );
}

function campaign(overrides: Partial<AdCampaign>): AdCampaign {
  return {
    id: CAMPAIGN,
    name: 'Spring loaves',
    kind: 'auction',
    status: 'active',
    ...overrides,
  } as AdCampaign;
}

function slot(overrides: Partial<EmailAdSlot> = {}): EmailAdSlot {
  return {
    id: SLOT,
    templateKey: 'marketing.campaign',
    position: 'top',
    name: 'Newsletter top',
    status: 'open',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

/** Each route decorator in a controller, with the decorators that follow it up to the method. */
function routesOf(source: string): { route: string; permission: string; requires: boolean }[] {
  return [...source.matchAll(/@(Get|Put|Post|Delete)\('([^']+)'\)([\s\S]*?)async /gu)].map(
    (match) => ({
      route: `${match[1] ?? ''} ${match[2] ?? ''}`,
      permission: /@RequiresPermission\((\w+)/u.exec(match[3] ?? '')?.[1] ?? '',
      requires: /@Requires\('ads\.campaigns'\)/u.test(match[3] ?? ''),
    }),
  );
}

describe('the Email tab and the reach panel', () => {
  it('are drawn on what every route asks in the controllers', () => {
    const reach = readFileSync(REACH_CONTROLLER, 'utf8');
    const email = readFileSync(EMAIL_CONTROLLER, 'utf8');
    for (const source of [reach, email]) {
      expect(source).toContain(`const MARKETING = '${MARKETING}'`);
    }
    const routes = [...routesOf(reach), ...routesOf(email)];
    expect(routes.map((route) => route.route).toSorted()).toEqual(
      [
        'Delete campaigns/:campaignId/network-reach',
        'Get bookings',
        'Get bookings/:bookingId',
        'Get campaigns/:campaignId/network-reach',
        'Get slots',
        'Post bookings',
        'Post bookings/:bookingId/cancel',
        'Put campaigns/:campaignId/network-reach',
      ].toSorted(),
    );
    for (const route of routes) expect(route.permission, route.route).toBe('MARKETING');
    // Buying reach or a placement is gated; stopping either never is.
    expect(
      routes
        .filter((route) => route.requires)
        .map((route) => route.route)
        .toSorted(),
    ).toEqual(['Post bookings', 'Put campaigns/:campaignId/network-reach']);

    expect(ADS_TABS.find((tab) => tab.segment === 'email')).toMatchObject({
      messageKey: 'ads.tabs.email',
      anyOf: [MARKETING],
    });
  });

  it('is a tab for every role holding marketing, and for no other', () => {
    for (const role of ROLES.filter((entry) => entry.scope === 'business')) {
      const held = permissionsForGrants([{ role: role.key, scopeId: BUSINESS }]);
      const drawn = visibleAdsTabs(held).some((tab) => tab.segment === 'email');
      expect(drawn, role.key).toBe(held.includes(MARKETING));
    }
  });

  it('has paths under the Ads section', () => {
    expect(emailPlacementsPath(BUSINESS)).toBe(`/b/${BUSINESS}/ads/email`);
    expect(emailBookingPath(BUSINESS, SLOT)).toBe(`/b/${BUSINESS}/ads/email/${SLOT}`);
  });
});

describe('the reach control', () => {
  const gates: readonly GateOutcome[] = ['allow', 'upgrade', 'hide'];

  it('offers Withdraw whenever opted in, and Opt in only where the service would accept it', () => {
    for (const kind of AD_CAMPAIGN_KINDS) {
      for (const status of AD_CAMPAIGN_STATUSES) {
        for (const available of [true, false]) {
          for (const gate of gates) {
            const facts = `${kind} ${status} available=${String(available)} ${gate}`;
            const subject = { kind, status };
            expect(reachControlOf({ available, optedIn: true }, subject, gate), facts).toBe(
              'withdraw',
            );
            const expected = !campaignCanSyndicate(subject)
              ? 'not_eligible'
              : !available
                ? 'unavailable'
                : gate === 'allow'
                  ? 'offer'
                  : 'gated';
            expect(reachControlOf({ available, optedIn: false }, subject, gate), facts).toBe(
              expected,
            );
          }
        }
      }
    }
  });

  it('names each day by its network, newest first, and keeps a day whose network is gone', () => {
    const rows = reachDayRows({
      networks: [{ networkId: NETWORK_A, name: 'Acme Ads', status: 'synced', syncedAt: null }],
      days: [
        { day: '2026-10-01', networkId: NETWORK_A, impressions: 10, clicks: 1, spendMinor: 100 },
        { day: '2026-10-03', networkId: NETWORK_B, impressions: 5, clicks: 0, spendMinor: 40 },
        { day: '2026-10-03', networkId: NETWORK_A, impressions: 7, clicks: 2, spendMinor: 70 },
      ],
    });
    expect(rows.map((row) => [row.day, row.networkName])).toEqual([
      ['2026-10-03', null],
      ['2026-10-03', 'Acme Ads'],
      ['2026-10-01', 'Acme Ads'],
    ]);
    expect(rows[1]).toMatchObject({ impressions: 7, clicks: 2, spendMinor: 70 });
  });
});

describe('email bookings', () => {
  it('draws Cancel exactly where the booking table allows it', () => {
    for (const status of EMAIL_AD_BOOKING_STATUSES) {
      expect(emailBookingCancellable(status), status).toBe(
        canTransitionEmailBooking(status, 'cancelled'),
      );
    }
  });

  it('offers only the campaigns that can still run, and says why there is no form', () => {
    const list = [
      campaign({ id: 'a', status: 'active' }),
      campaign({ id: 'b', status: 'cancelled' }),
      campaign({ id: 'c', kind: 'event_boost', status: 'active' }),
      campaign({ id: 'd', status: 'draft' }),
    ];
    expect(bookableCampaigns(list).map((item) => item.id)).toEqual(['a', 'd']);
    expect(emailFormWaitOf([], list, 'allow')).toBe('no_slots');
    expect(emailFormWaitOf([slot()], [list[1]!, list[2]!], 'allow')).toBe('no_campaigns');
    expect(emailFormWaitOf([slot()], list, 'upgrade')).toBe('gated');
    expect(emailFormWaitOf([slot()], list, 'hide')).toBe('gated');
    expect(emailFormWaitOf([slot()], list, 'allow')).toBeUndefined();
  });

  it('names a slot only while it is open, and a campaign only while listed (q1143)', () => {
    expect(slotNameOf([slot()], SLOT)).toBe('Newsletter top');
    expect(slotNameOf([], SLOT)).toBeNull();
    expect(campaignNameOf([campaign({})], CAMPAIGN)).toBe('Spring loaves');
    expect(campaignNameOf([], CAMPAIGN)).toBeNull();
  });

  it('measures progress in whole percent, never past the end', () => {
    expect(sendsProgress({ sends: 0, maxSends: 1000 })).toBe(0);
    expect(sendsProgress({ sends: 333, maxSends: 1000 })).toBe(33);
    expect(sendsProgress({ sends: 1000, maxSends: 1000 })).toBe(100);
  });
});

describe('the booking form reader', () => {
  const good = {
    slotId: SLOT,
    campaignId: CAMPAIGN,
    startsOn: '2026-10-12',
    endsOn: '2026-10-25',
    maxSends: '25,000',
  };

  it('reads the boxes into the request, separators allowed in the sends', () => {
    expect(parseEmailBookingForm(formOf(good))).toEqual({
      ok: true,
      data: {
        slotId: SLOT,
        campaignId: CAMPAIGN,
        startsOn: '2026-10-12',
        endsOn: '2026-10-25',
        maxSends: 25_000,
      },
    });
    for (const sends of ['25000', '25 000', '25.000', '25 000']) {
      expect(parseEmailBookingForm(formOf({ ...good, maxSends: sends })), sends).toMatchObject({
        ok: true,
        data: { maxSends: 25_000 },
      });
    }
  });

  it('names each box it cannot read, in its own sentence', () => {
    const cases: [Record<string, string>, string][] = [
      [{ slotId: '' }, 'slotId'],
      [{ campaignId: 'nope' }, 'campaignId'],
      [{ startsOn: '12/10/2026' }, 'startsOn'],
      [{ endsOn: '2026-10-11' }, 'endsOn'],
      [{ endsOn: '2027-01-10' }, 'endsOn'],
      [{ maxSends: '999' }, 'maxSends'],
      [{ maxSends: '10,000,001' }, 'maxSends'],
      [{ maxSends: '1.5k' }, 'maxSends'],
      [{ maxSends: '' }, 'maxSends'],
    ];
    for (const [change, path] of cases) {
      const parsed = parseEmailBookingForm(formOf({ ...good, ...change }));
      expect(parsed.ok, JSON.stringify(change)).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.code).toBe('validation_failed');
      expect(parsed.fieldErrors.map((error) => error.path)).toContain(path);
      expect(parsed.fieldErrors.find((error) => error.path === path)?.message).toBe(
        EMAIL_BOOKING_SENTENCES[path],
      );
    }
  });

  it('draws a form whose fields are what the action reads', () => {
    const { unmount } = render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <EmailBookingForm
          businessId={BUSINESS}
          slots={[{ value: SLOT, label: 'Newsletter top (top of the email)' }]}
          campaigns={[{ value: CAMPAIGN, label: 'Spring loaves · Active' }]}
          today="2026-10-12"
          csrfField={<input type="hidden" name="csrf" value="token" />}
        />
      </NextIntlClientProvider>,
    );
    const form = screen.getByRole('form', { name: 'Book an email placement' }) as HTMLFormElement;
    (form.elements.namedItem('endsOn') as HTMLInputElement).value = '2026-10-25';
    (form.elements.namedItem('maxSends') as HTMLInputElement).value = '25,000';
    const sent = new FormData(form);
    expect(sent.get('businessId')).toBe(BUSINESS);
    expect(sent.get('csrf')).toBe('token');
    expect(parseEmailBookingForm(sent)).toEqual({
      ok: true,
      data: {
        slotId: SLOT,
        campaignId: CAMPAIGN,
        startsOn: '2026-10-12',
        endsOn: '2026-10-25',
        maxSends: 25_000,
      },
    });
    unmount();
  });
});

describe('the words', () => {
  it('words every status, position, wait, move and outcome in both languages', () => {
    const keys = [
      'ads.tabs.email',
      ...ADS_OUTCOMES.map((outcome) => `ads.done.${outcome}`),
      ...AD_SYNDICATION_STATUSES.map((status) => `ads.reach.syncStatuses.${status}`),
      'ads.reach.waits.not_eligible',
      'ads.reach.waits.unavailable',
      'ads.reach.moves.opt_in',
      'ads.reach.moves.withdraw',
      ...EMAIL_AD_BOOKING_STATUSES.map((status) => `ads.email.statuses.${status}`),
      // A settled sentence for every status Cancel is not drawn on.
      ...EMAIL_AD_BOOKING_STATUSES.filter((status) => !emailBookingCancellable(status)).map(
        (status) => `ads.email.settled.${status}`,
      ),
      ...EMAIL_AD_POSITIONS.map((position) => `ads.email.positions.${position}`),
      'ads.email.waits.no_slots',
      'ads.email.waits.no_campaigns',
    ];
    for (const [language, catalogue] of Object.entries(CATALOGUES)) {
      for (const key of keys) {
        const value = at(catalogue, key);
        expect(typeof value === 'string' && value.length > 0, `${language} ${key}`).toBe(true);
      }
    }
  });

  it('says in both languages that both streams are invoiced daily (TASK-106k, q1127, q1128)', () => {
    expect(messages.ads.reach.notBilled).toMatch(/invoiced daily/u);
    expect(messages.ads.email.how.notCharged).toMatch(/invoiced daily/u);
    expect(esMessages.ads.reach.notBilled).toMatch(/se factura a diario/u);
    expect(esMessages.ads.email.how.notCharged).toMatch(/se facturan a diario/u);
  });
});
