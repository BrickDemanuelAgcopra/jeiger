/**
 * Audiences, creatives and the co-brand partner's queue at their seams
 * (P101l · TASK-101l, `ADS-3` over P101g).
 *
 * - Every route's gate is read from the controllers: saving an audience, and
 *   drafting, editing and submitting a variant carry `@Requires`; deleting,
 *   recalling, retiring and every partner answer never do.
 * - The builder round-trips a saved audience in the kinds' order and maps a
 *   positional refusal to its kind; every variant move and partner answer is
 *   the variant table for its actor, swept over every status and kind.
 * - A co-brand partner is named by its listing's address and resolved through
 *   the public read; an edit keeps the current partner; an unknown address is
 *   refused on its box and nothing is written.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AD_AUDIENCE_RULE_KINDS,
  AD_CREATIVE_VARIANT_KINDS,
  AD_CREATIVE_VARIANT_STATUSES,
  canTransitionVariant,
  variantSubmitTarget,
  type AdAudienceRule,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const revalidatePath = vi.fn();
const requireOrganizationPermission = vi.fn();
const requireMembership = vi.fn();

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => undefined,
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/memberships', () => ({
  requireMembership: (...args: unknown[]) => requireMembership(...args),
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({ requireGroupPermission: vi.fn() }));
vi.mock('@/lib/server/networks', () => ({ requireNetworkPermission: vi.fn() }));
vi.mock('@/lib/server/organizations', () => ({
  requireOrganizationPermission: (...args: unknown[]) => requireOrganizationPermission(...args),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/organization-ads.actions');
const partner = await import('@/actions/co-branding.actions');
const audiences = await import('@/lib/organization-audiences');
const creatives = await import('@/lib/organization-creatives');

const ORG = '11111111-2222-4333-8444-555555555555';
const SHOP = '44444444-2222-4333-8444-666666666666';
const PARTNER = '22222222-2222-4333-8444-777777777777';
const CAMPAIGN = '55555555-5555-4555-8555-555555555555';
const AUDIENCE = '66666666-6666-4666-8666-666666666666';
const VARIANT = '77777777-7777-4777-8777-777777777777';
const AT = '2026-10-01T10:00:00.000Z';

const AUDIENCE_ROW = {
  id: AUDIENCE,
  organizationId: ORG,
  name: 'Regulars',
  rules: [
    { kind: 'diners', withinDays: 90, locationIds: [SHOP] },
    { kind: 'retargeting', event: 'clicked', withinDays: 7 },
  ] as AdAudienceRule[],
  campaignsUsing: 0,
  createdAt: AT,
  updatedAt: AT,
};
const VARIANT_ROW = {
  id: VARIANT,
  campaignId: CAMPAIGN,
  organizationId: ORG,
  organizationName: 'Brand Co',
  kind: 'co_branded',
  status: 'draft',
  headline: 'Better together',
  body: null,
  imageMediaId: null,
  cta: 'view',
  partner: { businessId: PARTNER, name: 'Corner Café' },
  partnerDecidedAt: null,
  reviewNote: null,
  previews: [],
  createdAt: AT,
  updatedAt: AT,
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const source = (path: string): string =>
  readFileSync(resolve(import.meta.dirname, '../../../api/src/modules/ads', path), 'utf8');
const messages = (locale: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
  ) as Record<string, unknown>;
function dig(tree: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[key]
          : undefined,
      tree,
    );
}

beforeEach(() => {
  apiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  requireOrganizationPermission.mockReset();
  requireOrganizationPermission.mockResolvedValue({ ok: true, token: 'token', organization: {} });
  requireMembership.mockReset();
  requireMembership.mockResolvedValue({ ok: true, token: 'token', membership: {} });
});

describe('the gates, from the controllers', () => {
  it('asks the plan only where something begins', () => {
    const org = source('audiences/organization-audiences.controller.ts');
    const gated = [
      ...org.matchAll(
        /@(Get|Post|Put|Delete)\('([^']+)'\)\s*(?:@HttpCode\([^)]*\)\s*)?@RequiresPermission\(MARKETING, AT_ORGANIZATION\)\s*(@Requires\('enterprise\.ads'\))?/gu,
      ),
    ].map(
      (match) => `${match[1] ?? ''} ${match[2] ?? ''}${match[3] === undefined ? '' : ' gated'}`,
    );
    expect(gated).toEqual([
      'Get audiences',
      'Post audiences gated',
      'Get audiences/:audienceId',
      'Put audiences/:audienceId gated',
      'Delete audiences/:audienceId',
      'Get campaigns/:campaignId/creatives',
      'Post campaigns/:campaignId/creatives gated',
      'Get campaigns/:campaignId/creatives/:variantId',
      'Put campaigns/:campaignId/creatives/:variantId gated',
      'Post campaigns/:campaignId/creatives/:variantId/submit gated',
      'Post campaigns/:campaignId/creatives/:variantId/recall',
      'Post campaigns/:campaignId/creatives/:variantId/retire',
    ]);
    const partnerCode = source('creatives/business-co-branding.controller.ts')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/\/\/.*$/gmu, '');
    expect(partnerCode).not.toMatch(/@Requires\(/u);
  });
});

describe('the audience builder', () => {
  it('round-trips a saved audience in the kinds’ order', () => {
    const draft = audiences.audienceDraftOf(AUDIENCE_ROW);
    const write = audiences.audienceWriteOf(draft);
    expect(write).toEqual({
      name: 'Regulars',
      rules: [
        { kind: 'retargeting', event: 'clicked', withinDays: 7 },
        { kind: 'diners', withinDays: 90, locationIds: [SHOP] },
      ],
    });
    expect(audiences.audienceShapeProblems(write)).toEqual([]);
    expect(audiences.audienceWriteOf(audiences.audienceDraftOf(write))).toEqual(write);
    expect(write.rules.map((rule) => rule.kind)).toEqual(
      AD_AUDIENCE_RULE_KINDS.filter((kind) => kind === 'retargeting' || kind === 'diners'),
    );
  });

  it('refuses an empty days box and no rule before anything is sent, and maps a refusal to its kind', () => {
    const draft = audiences.audienceDraftOf(AUDIENCE_ROW);
    const broken = {
      ...draft,
      rules: { ...draft.rules, diners: { ...draft.rules.diners!, withinDays: '' } },
    };
    const write = audiences.audienceWriteOf(broken);
    const keys = audiences
      .audienceShapeProblems(write)
      .map((problem) => audiences.audienceErrorKeyOf(problem.path, write));
    expect(keys).toContain('rules.diners');
    expect(
      audiences.audienceShapeProblems(audiences.audienceWriteOf(audiences.emptyAudienceDraft()))
        .length,
    ).toBeGreaterThan(0);
    expect(audiences.audienceErrorKeyOf('rules.0.withinDays', write)).toBe('rules.retargeting');
    expect(audiences.audienceErrorKeyOf('name', write)).toBe('name');
  });

  it('summarises a rule by kind and bounds with the organization’s own names', () => {
    const text = audiences.audienceRuleText(AUDIENCE_ROW.rules[0] as AdAudienceRule, () => 'Soho');
    expect(text).toEqual({ kind: 'diners', days: 90, event: null, where: 'Soho' });
    for (const locale of ['en', 'es']) {
      for (const kind of AD_AUDIENCE_RULE_KINDS) {
        expect(
          dig(messages(locale), `organizations.ads.audiences.summaries.${kind}`),
          `${locale} ${kind}`,
        ).toBeTypeOf('string');
        expect(
          dig(messages(locale), `organizations.ads.audiences.kinds.${kind}`),
          `${locale} ${kind}`,
        ).toBeTypeOf('string');
      }
    }
  });
});

describe('variant moves and partner answers', () => {
  it('offers the organization exactly what the table lets the advertiser, for every kind and status', () => {
    for (const kind of AD_CREATIVE_VARIANT_KINDS) {
      for (const status of AD_CREATIVE_VARIANT_STATUSES) {
        const expected = (['submit', 'recall', 'retire'] as const).filter((move) =>
          move === 'submit'
            ? status === 'draft' &&
              canTransitionVariant('draft', variantSubmitTarget(kind), 'advertiser')
            : move === 'recall'
              ? status === 'awaiting_partner' && canTransitionVariant(status, 'draft', 'advertiser')
              : canTransitionVariant(status, 'retired', 'advertiser'),
        );
        expect(creatives.variantMovesFor({ kind, status }), `${kind}/${status}`).toEqual(expected);
      }
    }
    expect(creatives.variantEditable('declined')).toBe(true);
    expect(creatives.variantEditable('in_review')).toBe(false);
  });

  it('offers the partner exactly what the table lets the partner', () => {
    expect(creatives.partnerDecisionsFor('awaiting_partner')).toEqual(['approve', 'decline']);
    expect(creatives.partnerDecisionsFor('in_review')).toEqual(['withdraw']);
    expect(creatives.partnerDecisionsFor('approved')).toEqual(['withdraw']);
    for (const status of ['draft', 'rejected', 'declined', 'retired'] as const) {
      expect(creatives.partnerDecisionsFor(status), status).toEqual([]);
    }
  });

  it('reads a partner address as a slug, refusing anything else', () => {
    expect(creatives.partnerSlugOf('/b/corner-cafe')).toBe('corner-cafe');
    expect(creatives.partnerSlugOf('https://jeiger.app/b/corner-cafe/')).toBe('corner-cafe');
    expect(creatives.partnerSlugOf('corner-cafe')).toBe('corner-cafe');
    expect(creatives.partnerSlugOf('../admin')).toBeNull();
    expect(creatives.partnerSlugOf('')).toBeNull();
  });

  it('words every status, kind, move and answer in both languages', () => {
    for (const locale of ['en', 'es']) {
      const copy = messages(locale);
      for (const status of AD_CREATIVE_VARIANT_STATUSES) {
        expect(dig(copy, `organizations.ads.creatives.statuses.${status}`), status).toBeTypeOf(
          'string',
        );
      }
      for (const kind of AD_CREATIVE_VARIANT_KINDS) {
        expect(dig(copy, `organizations.ads.creatives.kinds.${kind}`), kind).toBeTypeOf('string');
      }
      for (const move of creatives.VARIANT_MOVES) {
        expect(dig(copy, `organizations.ads.creatives.moveLabels.${move}`), move).toBeTypeOf(
          'string',
        );
      }
      for (const answer of creatives.PARTNER_DECISIONS) {
        expect(dig(copy, `ads.coBranding.answers.${answer}`), answer).toBeTypeOf('string');
      }
    }
  });
});

describe('the audience actions', () => {
  it('saves with POST and changes with PUT, the whole write, then lands on the list', async () => {
    const write = audiences.audienceWriteOf(audiences.audienceDraftOf(AUDIENCE_ROW));
    apiFetch.mockResolvedValueOnce(AUDIENCE_ROW);
    await expect(
      actions.saveAudienceAction(
        undefined,
        form({ organizationId: ORG, audience: JSON.stringify(write) }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/ads/audiences?done=audience_saved`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/ads/audiences`,
        body: write,
      }),
    );
    apiFetch.mockResolvedValueOnce(AUDIENCE_ROW);
    await expect(
      actions.saveAudienceAction(
        undefined,
        form({ organizationId: ORG, audienceId: AUDIENCE, audience: JSON.stringify(write) }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/organizations/${ORG}/ads/audiences/${AUDIENCE}`,
      }),
    );
  });

  it('sends nothing for a write that is not JSON or that the schema refuses', async () => {
    expect(
      await actions.saveAudienceAction(undefined, form({ organizationId: ORG, audience: '{' })),
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(
      await actions.saveAudienceAction(
        undefined,
        form({ organizationId: ORG, audience: JSON.stringify({ name: 'x', rules: [] }) }),
      ),
    ).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
  });

  it('deletes on its route', async () => {
    await expect(
      actions.deleteAudienceAction(undefined, form({ organizationId: ORG, audienceId: AUDIENCE })),
    ).rejects.toThrow(`?done=audience_deleted`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        path: `/organizations/${ORG}/ads/audiences/${AUDIENCE}`,
      }),
    );
  });
});

describe('the variant actions', () => {
  const coBranded = {
    organizationId: ORG,
    campaignId: CAMPAIGN,
    kind: 'co_branded',
    headline: 'Better together',
    cta: 'view',
    partner: '/b/corner-cafe',
  };

  it('resolves a co-brand partner through the public read, then drafts with its id', async () => {
    apiFetch.mockResolvedValueOnce({ id: PARTNER, name: 'Corner Café', slug: 'corner-cafe' });
    apiFetch.mockResolvedValueOnce(VARIANT_ROW);
    await expect(actions.saveVariantAction(undefined, form(coBranded))).rejects.toThrow(
      `NEXT_REDIRECT /o/${ORG}/ads/${CAMPAIGN}/creatives/${VARIANT}?done=variant_saved`,
    );
    expect(apiFetch).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path: '/businesses/corner-cafe' }),
    );
    expect(apiFetch).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/ads/campaigns/${CAMPAIGN}/creatives`,
        body: {
          kind: 'co_branded',
          headline: 'Better together',
          body: null,
          cta: 'view',
          partnerBusinessId: PARTNER,
        },
      }),
    );
  });

  it('keeps the current partner on an edit with the box left empty', async () => {
    apiFetch.mockResolvedValueOnce(VARIANT_ROW);
    await expect(
      actions.saveVariantAction(
        undefined,
        form({ ...coBranded, partner: '', variantId: VARIANT, currentPartnerId: PARTNER }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        body: expect.objectContaining({ partnerBusinessId: PARTNER }),
      }),
    );
  });

  it('refuses an address no published listing has, on its box, writing nothing', async () => {
    apiFetch.mockRejectedValueOnce(new Error('404'));
    const result = await actions.saveVariantAction(
      undefined,
      form({ ...coBranded, partner: 'nobody-here' }),
    );
    expect(result).toMatchObject({
      ok: false,
      fieldErrors: [expect.objectContaining({ path: 'partner' })],
    });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    const bad = await actions.saveVariantAction(undefined, form({ ...coBranded, partner: '../x' }));
    expect(bad).toMatchObject({ ok: false });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('moves a variant on its route with its outcome', async () => {
    apiFetch.mockResolvedValueOnce({ ...VARIANT_ROW, status: 'awaiting_partner' });
    await expect(
      actions.moveVariantAction(
        undefined,
        form({ organizationId: ORG, campaignId: CAMPAIGN, variantId: VARIANT, move: 'submit' }),
      ),
    ).rejects.toThrow(`?done=variant_submitted`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/organizations/${ORG}/ads/campaigns/${CAMPAIGN}/creatives/${VARIANT}/submit`,
      }),
    );
    apiFetch.mockClear();
    expect(
      await actions.moveVariantAction(
        undefined,
        form({ organizationId: ORG, campaignId: CAMPAIGN, variantId: VARIANT, move: 'approve' }),
      ),
    ).toMatchObject({ ok: false, code: 'invalid_transition' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the partner’s answer', () => {
  it('answers under marketing at the listing, landing back on the queue', async () => {
    apiFetch.mockResolvedValueOnce({ ...VARIANT_ROW, status: 'in_review' });
    await expect(
      partner.decideCoBrandAction(
        undefined,
        form({
          businessId: PARTNER,
          variantId: VARIANT,
          decision: 'approve',
          from: 'awaiting_partner',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${PARTNER}/ads/co-branding?done=co_brand_approved`);
    expect(requireMembership).toHaveBeenCalledWith(PARTNER, 'permission.marketing.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/businesses/${PARTNER}/ads/co-branding/${VARIANT}/approve`,
      }),
    );
  });

  it('refuses an answer the variant has moved past, before asking anybody', async () => {
    expect(
      await partner.decideCoBrandAction(
        undefined,
        form({ businessId: PARTNER, variantId: VARIANT, decision: 'approve', from: 'in_review' }),
      ),
    ).toMatchObject({ ok: false, code: 'invalid_transition' });
    expect(requireMembership).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
