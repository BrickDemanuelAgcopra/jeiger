/**
 * `PAGE-1`'s pure rules (P82 · TASK-082a).
 *
 * The five things in `business-page.ts` a second copy could decide differently,
 * asserted here so the API's service and TASK-082b's consoles cannot drift
 * apart: which upgrades a page carries, what a custom CTA renders as, the post
 * lifecycle and its schedule, the portfolio's shape rules, and the sponsor
 * approval machine.
 */

import { describe, expect, it } from 'vitest';

import {
  BRANDING_SLIDESHOW_MAX_VIDEOS,
  HighlightOptionsSchema,
  highlightLabel,
  BUSINESS_POST_ACTIONS,
  BusinessPageBrandingSchema,
  BUSINESS_POST_KINDS,
  BUSINESS_POST_STATUSES,
  CUSTOM_CTA_ACTIONS,
  ORGANIZER_SPONSOR_SCOPES,
  PORTFOLIO_ALBUM_STATUSES,
  PUBLIC_BUSINESS_POST_STATUSES,
  PUBLIC_SPONSOR_STATUSES,
  OwnerBusinessPostPageSchema,
  OwnerBusinessPostSchema,
  PortfolioAlbumListSchema,
  PortfolioAlbumSchema,
  PortfolioRulesSchema,
  PublicBusinessPostSchema,
  PublicSponsorSchema,
  SPONSOR_SCOPES,
  SPONSOR_STATUSES,
  SponsorPageSchema,
  SponsorSchema,
  customCtaViolations,
  initialReviewStatus,
  nextPostStatus,
  pageUpgradesFor,
  portfolioAlbumViolations,
  postActionsFrom,
  postJobKey,
  postPublishable,
  postScheduleViolations,
  publishDueAt,
  resolveCustomCta,
  sponsorScopeViolations,
  sponsorTransitionAllowed,
  type BusinessActionContext,
  type BusinessPostStatus,
  type CustomCta,
  type PortfolioAlbumDraft,
  type SponsorStatus,
} from '../src/index.js';

const NOW = new Date('2026-09-19T12:00:00.000Z');
const DAY = 86_400_000;

/** A listing with a phone number, nothing else declared, and nobody signed in. */
function context(overrides: Partial<BusinessActionContext> = {}): BusinessActionContext {
  return {
    listing: { phone: true },
    attributeKeys: [],
    flags: {},
    features: {},
    signedIn: false,
    ...overrides,
  };
}

describe('pageUpgradesFor — the one place “is the logo on?” is answered', () => {
  it('reports each verdict, and reads a licence off the column rather than a plan', () => {
    expect(
      pageUpgradesFor({
        brandingAllowed: true,
        highlightsAllowed: false,
        portfolioAllowed: true,
        licenseVerifiedAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toEqual({ branding: true, highlights: false, verifiedLicense: true, portfolio: true });
  });

  it('renders nothing when nothing was granted — the shipped state of a Free page', () => {
    expect(
      pageUpgradesFor({
        brandingAllowed: false,
        highlightsAllowed: false,
        portfolioAllowed: false,
        licenseVerifiedAt: null,
      }),
    ).toEqual({ branding: false, highlights: false, verifiedLicense: false, portfolio: false });
  });

  it('is total over the four upgrades §25 sells', () => {
    const upgrades = pageUpgradesFor({
      brandingAllowed: true,
      highlightsAllowed: true,
      portfolioAllowed: true,
      licenseVerifiedAt: null,
    });
    expect(Object.keys(upgrades).toSorted()).toEqual([
      'branding',
      'highlights',
      'portfolio',
      'verifiedLicense',
    ]);
  });
});

describe('the custom CTA is a label, not a destination (PRD §12 q503)', () => {
  const call: CustomCta = { action: 'call', label: 'Ring the kitchen' };

  it('offers every action but the page’s own chrome', () => {
    expect(CUSTOM_CTA_ACTIONS).not.toContain('save');
    expect(CUSTOM_CTA_ACTIONS).not.toContain('share');
    expect(CUSTOM_CTA_ACTIONS).toContain('call');
    expect(CUSTOM_CTA_ACTIONS).toContain('reserve');
  });

  it('refuses a chrome action as a structured field error', () => {
    const errors = customCtaViolations({ action: 'save', label: 'Keep it' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ path: 'cta.action', code: 'cta_action_not_promotable' });
  });

  it('draws nothing when the listing does not hold `branding`', () => {
    expect(resolveCustomCta(call, { branding: false }, context())).toBeNull();
  });

  it('draws the business’s wording when the upgrade is bought and the action is available', () => {
    expect(resolveCustomCta(call, { branding: true }, context())).toEqual({
      action: 'call',
      label: 'Ring the kitchen',
    });
  });

  it('draws nothing when the action it names is unavailable on this listing', () => {
    // No phone number, so `resolveBusinessActions` hides Call — and a reworded
    // button for a number that does not exist is a control that lies.
    expect(resolveCustomCta(call, { branding: true }, context({ listing: {} }))).toBeNull();
  });

  it('still draws when the action only needs an account, because that is not a denial', () => {
    const message: CustomCta = { action: 'message', label: 'Ask us anything' };
    expect(resolveCustomCta(message, { branding: true }, context())).toEqual({
      action: 'message',
      label: 'Ask us anything',
    });
  });
});

describe('the post lifecycle', () => {
  it('catalogues §25 row 2’s four kinds', () => {
    expect(BUSINESS_POST_KINDS).toEqual(['update', 'promotion', 'seasonal', 'new_product']);
  });

  it('shows only a published post', () => {
    expect(PUBLIC_BUSINESS_POST_STATUSES).toEqual(['published']);
  });

  it('is total over every status and action — no transition is undeclared', () => {
    for (const status of BUSINESS_POST_STATUSES) {
      for (const action of BUSINESS_POST_ACTIONS) {
        const next = nextPostStatus(status, action);
        if (next !== undefined) expect(BUSINESS_POST_STATUSES).toContain(next);
      }
    }
  });

  it('refuses a second publish, which is what makes a redelivered job a no-op', () => {
    expect(nextPostStatus('published', 'publish')).toBeUndefined();
  });

  it('lets a tombstone rest — a takedown is not a suggestion', () => {
    expect(postActionsFrom('removed')).toEqual([]);
  });

  it('re-runs a seasonal post rather than forcing a copy', () => {
    expect(nextPostStatus('expired', 'schedule')).toBe('scheduled');
  });

  it('only ever expires something that was live', () => {
    const canExpire = BUSINESS_POST_STATUSES.filter(
      (status: BusinessPostStatus) => nextPostStatus(status, 'expire') !== undefined,
    );
    expect(canExpire).toEqual(['published']);
  });

  it('lets the author take a post down from every state but the tombstone', () => {
    for (const status of BUSINESS_POST_STATUSES) {
      const expected = status === 'removed' ? undefined : 'removed';
      expect(nextPostStatus(status, 'remove')).toBe(expected);
    }
  });
});

describe('publication has two gates and they fail differently', () => {
  it('publishes an approved scheduled post', () => {
    expect(postPublishable('scheduled', 'approved')).toEqual({ ok: true });
  });

  it('blames the review when a moderator has not decided', () => {
    expect(postPublishable('scheduled', 'pending')).toEqual({ ok: false, reason: 'review' });
    expect(postPublishable('scheduled', 'rejected')).toEqual({ ok: false, reason: 'review' });
  });

  it('blames the status when the lifecycle refuses, whatever the review says', () => {
    expect(postPublishable('published', 'approved')).toEqual({ ok: false, reason: 'status' });
    expect(postPublishable('removed', 'approved')).toEqual({ ok: false, reason: 'status' });
  });

  it('approves on submission while the platform ships `auto`', () => {
    expect(initialReviewStatus('auto')).toBe('approved');
    expect(initialReviewStatus('manual')).toBe('pending');
  });
});

describe('postScheduleViolations', () => {
  const bounds = { now: NOW, maxScheduleDays: 90, maxLiveDays: 365 };

  it('accepts a post with no schedule at all — “publish now, until I say otherwise”', () => {
    expect(postScheduleViolations({ publishAt: null, expiresAt: null }, bounds)).toEqual([]);
  });

  it('does not treat a past instant as an error, because “publish now” is the ordinary case', () => {
    const past = new Date(NOW.getTime() - 5_000);
    expect(postScheduleViolations({ publishAt: past, expiresAt: null }, bounds)).toEqual([]);
  });

  it('refuses a schedule beyond the horizon', () => {
    const far = new Date(NOW.getTime() + 91 * DAY);
    const errors = postScheduleViolations({ publishAt: far, expiresAt: null }, bounds);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ path: 'publishAt', code: 'publish_at_too_far' });
  });

  it('refuses an expiry at or before the instant it would go live', () => {
    const at = new Date(NOW.getTime() + DAY);
    const errors = postScheduleViolations({ publishAt: at, expiresAt: at }, bounds);
    expect(errors[0]).toMatchObject({ path: 'expiresAt', code: 'expires_before_publish' });
  });

  it('measures the live window from `publishAt`, not from now', () => {
    const publishAt = new Date(NOW.getTime() + 30 * DAY);
    // 360 days after it goes live — inside the window, though 390 days from now.
    const expiresAt = new Date(publishAt.getTime() + 360 * DAY);
    expect(postScheduleViolations({ publishAt, expiresAt }, bounds)).toEqual([]);
  });

  it('refuses a live window longer than the ceiling', () => {
    const expiresAt = new Date(NOW.getTime() + 366 * DAY);
    const errors = postScheduleViolations({ publishAt: null, expiresAt }, bounds);
    expect(errors[0]).toMatchObject({ path: 'expiresAt', code: 'expires_too_late' });
  });

  it('reports every problem at once, so a form fills in one pass', () => {
    const errors = postScheduleViolations(
      {
        publishAt: new Date(NOW.getTime() + 200 * DAY),
        expiresAt: new Date(NOW.getTime() + 100 * DAY),
      },
      bounds,
    );
    expect(errors.map((error) => error.code)).toEqual([
      'publish_at_too_far',
      'expires_before_publish',
    ]);
  });
});

describe('publishDueAt and postJobKey — the scheduler’s two rules', () => {
  it('is null when there is nothing to wait for', () => {
    expect(publishDueAt({ publishAt: null, expiresAt: null }, NOW)).toBeNull();
  });

  it('is null for an instant already reached, so the caller publishes inline', () => {
    expect(publishDueAt({ publishAt: NOW, expiresAt: null }, NOW)).toBeNull();
    expect(
      publishDueAt({ publishAt: new Date(NOW.getTime() - 1), expiresAt: null }, NOW),
    ).toBeNull();
  });

  it('is the instant when it is still ahead', () => {
    const at = new Date(NOW.getTime() + 60_000);
    expect(publishDueAt({ publishAt: at, expiresAt: null }, NOW)).toEqual(at);
  });

  it('puts the instant in the job key, which is what makes a reschedule enqueue', () => {
    // BullMQ silently ignores an `add` whose `jobId` already exists, so a key
    // naming only the post would make moving `publishAt` a no-op with no error.
    const first = postJobKey('post-1', 'publish', NOW);
    const moved = postJobKey('post-1', 'publish', new Date(NOW.getTime() + DAY));
    expect(first).not.toBe(moved);
    expect(first).toContain(NOW.toISOString());
  });

  it('keeps publish and expire apart for one post and one instant', () => {
    expect(postJobKey('post-1', 'publish', NOW)).not.toBe(postJobKey('post-1', 'expire', NOW));
  });
});

/** An album with one photo, no cost and no call to action. */
function draft(overrides: Partial<PortfolioAlbumDraft> = {}): PortfolioAlbumDraft {
  return {
    costMinMinor: null,
    costMaxMinor: null,
    costCurrency: null,
    cta: null,
    items: [{ role: 'photo' }],
    ...overrides,
  };
}

describe('portfolioAlbumViolations', () => {
  const bounds = { maxItems: 30 };

  it('accepts the smallest honest album', () => {
    expect(portfolioAlbumViolations(draft(), bounds)).toEqual([]);
  });

  it('accepts a before/after pair, which is the album §25 describes', () => {
    expect(
      portfolioAlbumViolations(draft({ items: [{ role: 'before' }, { role: 'after' }] }), bounds),
    ).toEqual([]);
  });

  it('refuses a comparison with one side', () => {
    const errors = portfolioAlbumViolations(draft({ items: [{ role: 'before' }] }), bounds);
    expect(errors.map((error) => error.code)).toContain('before_after_unpaired');
  });

  it('refuses an empty album', () => {
    const errors = portfolioAlbumViolations(draft({ items: [] }), bounds);
    expect(errors.map((error) => error.code)).toContain('album_empty');
  });

  it('refuses more photos than the limit allows', () => {
    const items = Array.from({ length: 31 }, () => ({ role: 'photo' as const }));
    const errors = portfolioAlbumViolations(draft({ items }), bounds);
    expect(errors.map((error) => error.code)).toContain('album_too_large');
  });

  it('refuses a cost with no currency', () => {
    const errors = portfolioAlbumViolations(draft({ costMinMinor: 50_000 }), bounds);
    expect(errors[0]).toMatchObject({ path: 'costCurrency', code: 'cost_currency_required' });
  });

  it('refuses an inverted range', () => {
    const errors = portfolioAlbumViolations(
      draft({ costMinMinor: 90_000, costMaxMinor: 50_000, costCurrency: 'USD' }),
      bounds,
    );
    expect(errors[0]).toMatchObject({ path: 'costMaxMinor', code: 'cost_range_inverted' });
  });

  it('accepts a range whose ends are equal', () => {
    expect(
      portfolioAlbumViolations(
        draft({ costMinMinor: 50_000, costMaxMinor: 50_000, costCurrency: 'USD' }),
        bounds,
      ),
    ).toEqual([]);
  });

  it('applies the CTA rule an album shares with the page', () => {
    const errors = portfolioAlbumViolations(
      draft({ cta: { action: 'share', label: 'Tell a friend' } }),
      bounds,
    );
    expect(errors.map((error) => error.code)).toContain('cta_action_not_promotable');
  });

  it('catalogues three album statuses, the middle one being the only public one', () => {
    expect(PORTFOLIO_ALBUM_STATUSES).toEqual(['draft', 'published', 'removed']);
  });
});

describe('sponsors', () => {
  it('catalogues §25 row 5’s three scopes and lets an organizer write the group and, since P100b, the network', () => {
    expect(SPONSOR_SCOPES).toEqual(['group', 'network', 'global']);
    expect(ORGANIZER_SPONSOR_SCOPES).toEqual(['group', 'network']);
  });

  it('ships pending and shows only what an administrator approved', () => {
    expect(SPONSOR_STATUSES[0]).toBe('pending');
    expect(PUBLIC_SPONSOR_STATUSES).toEqual(['approved']);
  });

  it('sends an edited sponsor back to the queue rather than letting it become another', () => {
    expect(sponsorTransitionAllowed('approved', 'pending')).toBe(true);
  });

  it('never revives a removed sponsor', () => {
    for (const to of SPONSOR_STATUSES) {
      expect(sponsorTransitionAllowed('removed', to satisfies SponsorStatus)).toBe(false);
    }
  });

  it('never moves a sponsor to where it already is, except back into review', () => {
    expect(sponsorTransitionAllowed('approved', 'approved')).toBe(false);
    expect(sponsorTransitionAllowed('pending', 'pending')).toBe(false);
  });

  it('requires a scope id for a group and refuses one for the platform', () => {
    expect(sponsorScopeViolations('group', null)[0]).toMatchObject({ code: 'scope_id_required' });
    expect(sponsorScopeViolations('network', null)[0]).toMatchObject({ code: 'scope_id_required' });
    expect(sponsorScopeViolations('global', 'a-group')[0]).toMatchObject({
      code: 'scope_id_forbidden',
    });
    expect(sponsorScopeViolations('global', null)).toEqual([]);
    expect(sponsorScopeViolations('group', 'a-group')).toEqual([]);
  });
});

describe('the wire schemas a surface parses with (P82b)', () => {
  /*
   * The P51 rule, with its own worked example. A `.strict()` schema nothing
   * parses with drifts away from the row it describes, and P82a left exactly
   * that: `labels` went on an album and `decisionNote` on a sponsor, and
   * neither reached the schema beside it. The first caller to parse a real
   * payload — TASK-082b's three consoles — was refused `unrecognized_keys`.
   *
   * Each test below feeds the schema the **API's own view shape**, field for
   * field, so the next column to arrive fails here rather than in a console.
   */
  const ID = '11111111-2222-4333-8444-555555555555';
  const WHEN = '2026-09-20T18:00:00.000Z';

  it('parses an album exactly as `toAlbum` sends it', () => {
    const album = {
      id: ID,
      businessId: ID,
      status: 'published',
      title: 'Kitchen refit',
      description: null,
      costMinMinor: 120_000,
      costMaxMinor: 175_050,
      costCurrency: 'GBP',
      timelineDays: 21,
      cta: { action: 'request_quote', label: 'Ask about yours' },
      labels: ['kitchens'],
      position: 0,
      items: [{ id: ID, mediaId: ID, role: 'before', caption: null, position: 0 }],
      createdAt: WHEN,
      updatedAt: WHEN,
    };

    expect(PortfolioAlbumSchema.safeParse(album).success).toBe(true);
    expect(PortfolioAlbumListSchema.safeParse({ items: [album] }).success).toBe(true);
  });

  it('parses a sponsor exactly as `toSponsor` sends it, note and all', () => {
    const sponsor = {
      id: ID,
      scope: 'group',
      scopeId: ID,
      name: 'Corner Hardware',
      logoMediaId: ID,
      url: 'https://example.test/',
      description: null,
      position: 0,
      status: 'rejected',
      decisionNote: 'The logo is somebody else’s trade mark.',
      createdAt: WHEN,
      updatedAt: WHEN,
    };

    expect(SponsorSchema.safeParse(sponsor).success).toBe(true);
    expect(SponsorPageSchema.safeParse({ items: [sponsor], total: 1 }).success).toBe(true);
  });

  it('keeps the review out of what a visitor is sent', () => {
    // `PublicSponsorSchema` is `SponsorSchema` minus the conversation between
    // an organizer and an administrator. A page that showed "rejected" would
    // publish a decision to the readers it was made to protect.
    const shape = Object.keys(PublicSponsorSchema.shape);
    expect(shape).not.toContain('status');
    expect(shape).not.toContain('decisionNote');
    expect(shape).not.toContain('updatedAt');
    expect(shape).toContain('logoMediaId');
  });

  it('parses a post as a visitor reads it, and refuses the owner’s fields', () => {
    const publicPost = {
      id: ID,
      businessId: ID,
      kind: 'promotion',
      title: 'Two for one on Tuesdays',
      body: null,
      mediaIds: [ID],
      cta: null,
      productId: null,
      publishedAt: WHEN,
      expiresAt: null,
    };

    expect(PublicBusinessPostSchema.safeParse(publicPost).success).toBe(true);
    // `.strict()`, so a review state cannot ride along on a public read.
    expect(
      PublicBusinessPostSchema.safeParse({ ...publicPost, reviewStatus: 'approved' }).success,
    ).toBe(false);
  });

  it('parses a post as its author reads it', () => {
    const ownerPost = {
      id: ID,
      businessId: ID,
      kind: 'promotion',
      title: 'Two for one on Tuesdays',
      body: 'All day.',
      mediaIds: [],
      cta: { action: 'reserve', label: 'Book a table' },
      productId: null,
      publishedAt: null,
      expiresAt: null,
      status: 'scheduled',
      reviewStatus: 'pending',
      reviewNote: null,
      publishAt: WHEN,
      promoteFollowers: true,
      promotedCount: null,
      removalReason: null,
      createdAt: WHEN,
      updatedAt: WHEN,
    };

    expect(OwnerBusinessPostSchema.safeParse(ownerPost).success).toBe(true);
    expect(OwnerBusinessPostPageSchema.safeParse({ items: [ownerPost], total: 1 }).success).toBe(
      true,
    );
  });

  it('parses a tombstone, which keeps its title and loses its body', () => {
    // `remove` clears `body` and `mediaIds` and leaves the row findable, so a
    // case that named it still points at something. Nothing in the schema may
    // require a body.
    expect(
      PublicBusinessPostSchema.safeParse({
        id: ID,
        businessId: ID,
        kind: 'update',
        title: 'Closed Monday',
        body: null,
        mediaIds: [],
        cta: null,
        productId: null,
        publishedAt: WHEN,
        expiresAt: null,
      }).success,
    ).toBe(true);
  });

  it('parses the three columns a branding write answers with', () => {
    expect(
      BusinessPageBrandingSchema.safeParse({
        logoMediaId: null,
        cta: null,
        slideshowMediaIds: [],
      }).success,
    ).toBe(true);
  });

  it('parses the rules an album editor explains and may not set', () => {
    expect(
      PortfolioRulesSchema.safeParse({
        labels: [],
        maxAlbums: 50,
        maxItemsPerAlbum: 30,
        currency: 'GBP',
      }).success,
    ).toBe(true);
  });
});

describe('the Branded profile, completed (TASK-325)', () => {
  it('reads a highlight key as words, and leaves an unreadable one alone', () => {
    expect(highlightLabel('family_owned')).toBe('Family owned');
    expect(highlightLabel('open-late')).toBe('Open late');
    expect(highlightLabel('wifi')).toBe('Wifi');
    expect(highlightLabel('Women__owned')).toBe('Women owned');
    expect(highlightLabel('___')).toBe('___');
  });

  it('takes one slideshow video, and a strict options read', () => {
    expect(BRANDING_SLIDESHOW_MAX_VIDEOS).toBe(1);
    expect(HighlightOptionsSchema.safeParse({ options: ['wifi'], selected: [] }).success).toBe(
      true,
    );
    expect(
      HighlightOptionsSchema.safeParse({ options: [], selected: [], labels: {} }).success,
    ).toBe(false);
  });
});
