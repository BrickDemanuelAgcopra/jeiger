/**
 * The two affiliate sections' rules (TASK-106p · `MON-4`).
 *
 * Each node is held to the permission its routes ask in the API controller's
 * own source (PRD §12 q1114), and drawn for the roles that hold it. "Make a
 * link" is swept against `partnerContractInForce` and every partner state;
 * Apply against "no live partner". The pasted-address reader is held to the
 * paths the web answers. Every refusal, state, reason, wait and outcome is
 * worded in both catalogues, and a rendered link form is read back through
 * `new FormData(form)` into what the action sends.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  AFFILIATE_PAYOUT_STATUSES,
  AFFILIATE_CONVERSION_STATES,
  AFFILIATE_REFUSAL_REASONS,
  AFFILIATE_REJECTIONS,
  AFFILIATE_TARGET_KINDS,
  PARTNER_STATES,
  partnerContractInForce,
  permissionsForGrants,
  type BusinessAffiliate,
  type PartnerContractState,
  type PartnerState,
} from '@jeiger/contracts';

vi.mock('@/actions/affiliate.actions', () => {
  const idle = vi.fn(async () => undefined);
  return { applyForAffiliate: idle, createAffiliateLink: idle, disableAffiliateLink: idle };
});

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { AffiliateLinkForm } from '@/components/affiliate/affiliate-forms';
import {
  AFFILIATE_LINKS_PERMISSION,
  AFFILIATE_OUTCOMES,
  AFFILIATE_PROGRAM_PERMISSION,
  AFFILIATE_REFUSALS,
  CONVERSION_TONES,
  PARTNER_TONES,
  affiliateLinksPath,
  affiliateOutcomeOf,
  affiliateProgramPath,
  affiliateRefusalKey,
  findQueryOf,
  linkWaitOf,
  mayApply,
  parseApplicationForm,
  parseLabel,
  type LinkWait,
  PAYOUT_TONES,
  payoutErrorKey,
  payoutWaitOf,
} from '@/lib/affiliate-view';
import { NAV_NODES, visibleNodes } from '@/lib/nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const TARGET = '66666666-2222-4333-8444-555555555555';
const CONTROLLER = resolve(
  import.meta.dirname,
  '../../../api/src/modules/monetization/affiliates/business-affiliate.controller.ts',
);

type Catalogue = Record<string, unknown>;
const catalogues: Readonly<Record<string, Catalogue>> = {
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

function formOf(entries: Readonly<Record<string, string>>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(entries)) form.append(name, value);
  return form;
}

type Partner = NonNullable<BusinessAffiliate['partner']>;

function partner(
  state: PartnerState,
  contract: {
    readonly state: PartnerContractState;
    readonly startsAt: string;
    readonly endsAt: string | null;
  } | null,
): Partner {
  return {
    id: '77777777-2222-4333-8444-555555555555',
    kind: 'affiliate',
    name: 'Corner Concierge',
    country: 'GB',
    businessId: BUSINESS,
    userId: null,
    website: null,
    state,
    stateReason: null,
    orderingProvider: null,
    contract:
      contract === null
        ? null
        : {
            id: '88888888-2222-4333-8444-555555555555',
            partnerId: '77777777-2222-4333-8444-555555555555',
            cookieWindowDays: 30,
            attributionModel: 'last_click',
            terms: null,
            activatedAt: contract.state === 'draft' ? null : contract.startsAt,
            endedAt: contract.state === 'ended' ? '2026-10-04T00:00:00.000Z' : null,
            createdAt: '2026-09-01T00:00:00.000Z',
            ...contract,
          },
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  };
}

/** The route decorated just above a `@RequiresPermission(…)` in the controller's source. */
function permissionOfRoute(source: string, method: 'Get' | 'Post', path: string): string {
  const match = new RegExp(
    `@${method}\\('${path}'\\)[\\s\\S]*?@RequiresPermission\\((BILLING|MARKETING)`,
    'u',
  ).exec(source);
  if (match === null) throw new Error(`No ${method} ${path} in the controller.`);
  return match[1] === 'BILLING' ? 'permission.billing.manage' : 'permission.marketing.manage';
}

describe('the two nodes', () => {
  it('are each drawn on what their routes ask in the controller (PRD §12 q1114)', () => {
    const source = readFileSync(CONTROLLER, 'utf8');
    expect(source).toContain(`const BILLING = '${AFFILIATE_PROGRAM_PERMISSION}'`);
    expect(source).toContain(`const MARKETING = '${AFFILIATE_LINKS_PERMISSION}'`);
    // The program section: applying and the earnings.
    expect(permissionOfRoute(source, 'Post', 'affiliate')).toBe(AFFILIATE_PROGRAM_PERMISSION);
    expect(permissionOfRoute(source, 'Get', 'affiliate-conversions')).toBe(
      AFFILIATE_PROGRAM_PERMISSION,
    );
    // The links section: the standing and every link route.
    expect(permissionOfRoute(source, 'Get', 'affiliate')).toBe(AFFILIATE_LINKS_PERMISSION);
    expect(permissionOfRoute(source, 'Get', 'affiliate-links')).toBe(AFFILIATE_LINKS_PERMISSION);
    expect(permissionOfRoute(source, 'Post', 'affiliate-links')).toBe(AFFILIATE_LINKS_PERMISSION);
    expect(permissionOfRoute(source, 'Post', 'affiliate-links/:linkId/disable')).toBe(
      AFFILIATE_LINKS_PERMISSION,
    );

    const program = NAV_NODES.find((node) => node.segment === 'affiliate');
    const links = NAV_NODES.find((node) => node.segment === 'affiliate-links');
    expect(program).toMatchObject({ permission: AFFILIATE_PROGRAM_PERMISSION, built: true });
    expect(links).toMatchObject({ permission: AFFILIATE_LINKS_PERMISSION, built: true });
  });

  it('give Billing Only the program, Marketing the links, and an owner both', () => {
    const segments = (role: string): readonly string[] =>
      visibleNodes(permissionsForGrants([{ role, scopeId: null }])).map((node) => node.segment);
    expect(segments('business.billing_only')).toContain('affiliate');
    expect(segments('business.billing_only')).not.toContain('affiliate-links');
    expect(segments('business.marketing')).toContain('affiliate-links');
    expect(segments('business.marketing')).not.toContain('affiliate');
    expect(segments('business.owner')).toEqual(
      expect.arrayContaining(['affiliate', 'affiliate-links']),
    );
  });

  it('build their paths under /b/:id', () => {
    expect(affiliateProgramPath(BUSINESS)).toBe(`/b/${BUSINESS}/affiliate`);
    expect(affiliateLinksPath(BUSINESS)).toBe(`/b/${BUSINESS}/affiliate-links`);
  });
});

describe('Apply and Make a link', () => {
  const NOW = new Date('2026-10-05T12:00:00.000Z');
  const inForce = { state: 'active' as const, startsAt: '2026-10-01T00:00:00.000Z', endsAt: null };

  it('offers Apply only where the business holds no live partner', () => {
    expect(mayApply(null)).toBe(true);
    for (const state of PARTNER_STATES) expect(mayApply(partner(state, inForce))).toBe(false);
  });

  it('offers a link exactly for an active partner whose contract is in force', () => {
    const contracts = [
      inForce,
      null,
      { state: 'draft' as const, startsAt: '2026-10-01T00:00:00.000Z', endsAt: null },
      { state: 'active' as const, startsAt: '2026-10-06T00:00:00.000Z', endsAt: null },
      {
        state: 'active' as const,
        startsAt: '2026-09-01T00:00:00.000Z',
        endsAt: '2026-10-05T12:00:00.000Z',
      },
      {
        state: 'ended' as const,
        startsAt: '2026-09-01T00:00:00.000Z',
        endsAt: null,
      },
    ];
    for (const state of PARTNER_STATES) {
      for (const contract of contracts) {
        const wait = linkWaitOf(partner(state, contract), NOW);
        const serviceWouldMake =
          state === 'active' &&
          contract !== null &&
          partnerContractInForce(
            {
              state: contract.state,
              startsAt: new Date(contract.startsAt),
              endsAt: contract.endsAt === null ? null : new Date(contract.endsAt),
            },
            NOW,
          );
        expect(wait === null, `${state} ${JSON.stringify(contract)}`).toBe(serviceWouldMake);
      }
    }
    expect(linkWaitOf(null, NOW)).toBe('not_partner');
    expect(linkWaitOf(partner('pending', null), NOW)).toBe('pending');
    expect(linkWaitOf(partner('suspended', inForce), NOW)).toBe('suspended');
    expect(linkWaitOf(partner('active', null), NOW)).toBe('no_contract');
  });
});

describe('finding what to link', () => {
  const ID = TARGET;

  it('reads the addresses the web answers, on any origin', () => {
    expect(findQueryOf(`https://jeiger.app/products/${ID}`)).toEqual({ kind: 'product', id: ID });
    expect(findQueryOf(`/businesses/${ID}`)).toEqual({ kind: 'venue', idOrSlug: ID });
    expect(findQueryOf('https://jeiger.app/biz/corner-bakery/products#cake')).toEqual({
      kind: 'venue',
      idOrSlug: 'corner-bakery',
    });
    expect(findQueryOf(`http://127.0.0.1:3000/biz/${ID.toUpperCase()}`)).toEqual({
      kind: 'venue',
      idOrSlug: ID,
    });
    expect(findQueryOf(`  ${ID.toUpperCase()} `)).toEqual({ kind: 'either', id: ID });
  });

  it('refuses anything else rather than guessing', () => {
    for (const raw of [
      '',
      '   ',
      'corner bakery',
      '/products/not-an-id',
      '/events/123',
      '/biz',
      '/biz/-bad-',
      'x'.repeat(501),
      42,
      undefined,
    ]) {
      expect(findQueryOf(raw), String(raw)).toBeNull();
    }
  });
});

describe('the forms', () => {
  it('reads an application: an upper-case country and an empty website as null', () => {
    expect(
      parseApplicationForm(formOf({ name: ' Corner Concierge ', country: 'gb', website: '' })),
    ).toEqual({
      ok: true,
      data: { name: 'Corner Concierge', country: 'GB', website: null },
    });
    expect(
      parseApplicationForm(
        formOf({ name: 'A', country: 'GB', website: 'https://concierge.example' }),
      ),
    ).toMatchObject({ ok: true, data: { website: 'https://concierge.example' } });
  });

  it('puts a sentence, not zod’s words, on each refused box', () => {
    const refused = parseApplicationForm(
      formOf({ name: '', country: 'Britain', website: 'http://insecure.example' }),
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    const byPath = Object.fromEntries(refused.fieldErrors.map((e) => [e.path, e.message]));
    expect(byPath['name']).toMatch(/^Enter the name/u);
    expect(byPath['country']).toMatch(/two-letter/u);
    expect(byPath['website']).toMatch(/https:\/\//u);
  });

  it('reads a label: empty is null, past 80 characters is named', () => {
    expect(parseLabel('  ')).toEqual({ ok: true, data: null });
    expect(parseLabel(' Spring ')).toEqual({ ok: true, data: 'Spring' });
    expect(parseLabel('x'.repeat(81))).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'label' }],
    });
  });

  it('draws a link form whose fields are what the action reads', () => {
    for (const kind of AFFILIATE_TARGET_KINDS) {
      const { unmount } = render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <AffiliateLinkForm
            businessId={BUSINESS}
            targetKind={kind}
            targetId={TARGET}
            targetName="Lemon cake"
            csrfField={<input type="hidden" name="csrf" value="token" />}
          />
        </NextIntlClientProvider>,
      );
      const form = screen.getByRole('form', { name: 'Make a link to Lemon cake' });
      const sent = new FormData(form as HTMLFormElement);
      expect(sent.get('businessId')).toBe(BUSINESS);
      expect(sent.get('targetKind')).toBe(kind);
      expect(sent.get('targetId')).toBe(TARGET);
      expect(sent.get('label')).toBe('');
      expect(sent.get('csrf')).toBe('token');
      unmount();
    }
  });
});

describe('the words', () => {
  it('has a sentence for every refusal code in both languages, the module’s own included', () => {
    for (const reason of AFFILIATE_REJECTIONS) expect(AFFILIATE_REFUSALS).toContain(reason);
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      for (const code of AFFILIATE_REFUSALS) {
        const key = affiliateRefusalKey(code);
        expect(key, code).toBeDefined();
        expect(typeof at(catalogue, key ?? ''), `${locale} ${code}`).toBe('string');
      }
    }
    expect(affiliateRefusalKey('something_new')).toBeUndefined();
    expect(affiliateRefusalKey(undefined)).toBeUndefined();
  });

  it('labels every state, reason, wait and outcome in both languages, with a tone for each', () => {
    const waits: readonly LinkWait[] = ['not_partner', 'pending', 'suspended', 'no_contract'];
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      const has = (path: string): void => {
        expect(typeof at(catalogue, path), `${locale} ${path}`).toBe('string');
      };
      for (const state of PARTNER_STATES) {
        has(`affiliate.states.${state}`);
        has(`affiliate.stateHints.${state}`);
      }
      for (const state of AFFILIATE_CONVERSION_STATES) has(`affiliate.conversionStates.${state}`);
      for (const reason of AFFILIATE_REFUSAL_REASONS) has(`affiliate.refusalReasons.${reason}`);
      for (const kind of AFFILIATE_TARGET_KINDS) has(`affiliate.targetKinds.${kind}`);
      for (const wait of waits) has(`affiliate.waits.${wait}`);
      for (const outcome of AFFILIATE_OUTCOMES) has(`affiliate.done.${outcome}`);
      has('nav.affiliate');
      has('nav.affiliateLinks');
    }
    for (const state of PARTNER_STATES) expect(PARTNER_TONES[state]).toBeDefined();
    for (const state of AFFILIATE_CONVERSION_STATES) expect(CONVERSION_TONES[state]).toBeDefined();
    expect(messages.affiliate.program.title).toBe(messages.nav.affiliate);
    expect(messages.affiliate.links.title).toBe(messages.nav.affiliateLinks);
  });

  it('reads ?done= through the closed list only', () => {
    for (const outcome of AFFILIATE_OUTCOMES) expect(affiliateOutcomeOf(outcome)).toBe(outcome);
    expect(affiliateOutcomeOf('<b>hi</b>')).toBeUndefined();
    expect(affiliateOutcomeOf(['linked'])).toBeUndefined();
  });
});

describe('payouts (TASK-106u)', () => {
  it('says why nothing is paid: no schedule first, then no account able to receive it', () => {
    expect(payoutWaitOf(null, { payoutsEnabled: true })).toBe('not_scheduled');
    expect(payoutWaitOf(null, undefined)).toBe('not_scheduled');
    expect(payoutWaitOf(14, undefined)).toBe('no_account');
    expect(payoutWaitOf(14, { payoutsEnabled: false })).toBe('no_account');
    expect(payoutWaitOf(0, { payoutsEnabled: true })).toBeNull();
  });

  it('words why a payout failed, and keeps Stripe’s own words otherwise', () => {
    expect(payoutErrorKey(null)).toBeUndefined();
    expect(payoutErrorKey('no_payout_account')).toBe('affiliate.payouts.errors.no_payout_account');
    expect(payoutErrorKey('partner_not_active')).toBe(
      'affiliate.payouts.errors.partner_not_active',
    );
    expect(payoutErrorKey('Your card was declined')).toBe('affiliate.payouts.errors.other');
  });

  it('labels every payout status and failure in both languages, with a tone each', () => {
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      for (const status of AFFILIATE_PAYOUT_STATUSES) {
        expect(typeof at(catalogue, `affiliate.payouts.statuses.${status}`), locale).toBe('string');
      }
      for (const code of ['no_payout_account', 'partner_not_active', 'stripe said no']) {
        expect(typeof at(catalogue, payoutErrorKey(code) ?? ''), `${locale} ${code}`).toBe(
          'string',
        );
      }
      for (const key of ['notScheduled', 'noAccount', 'held', 'balances', 'history']) {
        expect(typeof at(catalogue, `affiliate.payouts.${key}`), `${locale} ${key}`).toBe('string');
      }
    }
    for (const status of AFFILIATE_PAYOUT_STATUSES) expect(PAYOUT_TONES[status]).toBeDefined();
  });

  it('no longer says paying out is unavailable (TASK-106i built it)', () => {
    expect(messages.affiliate.how.payouts).not.toMatch(/not available/u);
    expect(esMessages.affiliate.how.payouts).not.toMatch(/aún no está disponible/u);
  });
});
