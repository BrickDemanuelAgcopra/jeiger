/**
 * A Verified License as fields, evidence and a daily life (TASK-327 · `PAGE-2`,
 * `VER-2`).
 *
 * The SQL behind the expiry — including the renewal that keeps its badge — runs
 * against PostgreSQL in `business.integration.test.ts`; the fake store here
 * answers as that statement does, and what is under test is everything around
 * it: what a request may carry, whose documents it may name, the optional
 * paywall, what a reader sees behind the badge, and who is told what, once.
 */

import { describe, expect, it, vi } from 'vitest';

import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { LicenceSweepService } from '../../../src/modules/business/verification/licence-sweep.service.js';
import {
  VerificationRejectedError,
  VerificationService,
} from '../../../src/modules/business/verification/verification.service.js';
import {
  ADMIN,
  BUSINESS,
  FakeAudit,
  FakeBusinessStore,
  FakeEventBus,
  OWNER,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

const DOC = 'aaaaaaaa-2222-4333-8444-555555555555';
const THEIRS = 'bbbbbbbb-2222-4333-8444-555555555555';
const STAFF = 'cccccccc-2222-4333-8444-555555555555';
const LICENCE = { trade: 'Electrician', issuingAuthority: 'State Board', region: 'California' };
const DAY = 86_400_000;

async function refusal(work: Promise<unknown>): Promise<VerificationRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof VerificationRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function build(
  options: {
    requiresPlan?: boolean;
    included?: boolean | 'unreadable';
    noticeDays?: number;
  } = {},
) {
  const store = new FakeBusinessStore();
  const bus = new FakeEventBus();
  const events = new BusinessEvents(bus as never);
  const config = fakeConfig({
    'verification.license_requires_plan': options.requiresPlan ?? false,
    'verification.license_expiry_notice_days': options.noticeDays ?? 30,
    'notification.business_base_url': 'https://business.test/',
  });
  const upgrades = {
    regionOf: vi.fn(async () => ({ region: 'US' })),
    includesLicences: vi.fn(async () => {
      if (options.included === 'unreadable') throw new Error('entitlements are down');
      return options.included ?? false;
    }),
  };
  const service = new VerificationService(
    fakeDataSource(),
    store as never,
    new FakeAudit() as never,
    events,
    // The listing's own media is `DOC`; `THEIRS` belongs to somebody else.
    {
      mediaIdsFor: async (type: string, id: string) =>
        type === 'business' && id === BUSINESS ? [DOC] : [THEIRS],
    } as never,
    upgrades as never,
    config,
  );
  const triggers: {
    templateKey: string;
    recipients: { userId: string }[];
    variables: Record<string, unknown>;
    idempotencyKey: string;
  }[] = [];
  const notifications = {
    trigger: async (input: (typeof triggers)[number]) => void triggers.push(input),
  };
  const sweep = new LicenceSweepService(store as never, events, notifications as never, config);
  // The sweep as the module builds it: with the page's upgrades, so it also
  // asks whether the paid right behind a badge still stands.
  const rightSweep = new LicenceSweepService(
    store as never,
    events,
    notifications as never,
    config,
    upgrades as never,
  );
  store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, status: 'published' } as never));
  const submit = (extra: object = {}) =>
    service.submit(
      'business',
      BUSINESS,
      {
        kind: 'license',
        documentMediaIds: [DOC],
        reference: 'C10-99213',
        licence: LICENCE,
        ...extra,
      },
      STAFF,
    );
  return { store, bus, service, sweep, rightSweep, upgrades, triggers, submit };
}

describe('a licence request', () => {
  it('keeps what it is a licence for, beside the request', async () => {
    const h = build();
    const row = await h.submit({ expiresAt: '2027-06-01T00:00:00.000Z' });
    expect(row).toMatchObject({ kind: 'license', status: 'pending', reference: 'C10-99213' });
    expect((await h.service.licenceDetailsOf([row.id])).get(row.id)).toEqual(LICENCE);
  });

  it('trims its fields, and refuses blank ones', async () => {
    const h = build();
    const row = await h.submit({
      licence: { trade: '  Plumber ', issuingAuthority: ' City ', region: ' Cebu  ' },
    });
    expect(h.store.licenceDetails.get(row.id)).toEqual({
      trade: 'Plumber',
      issuingAuthority: 'City',
      region: 'Cebu',
    });

    const blank = await refusal(
      build().submit({ licence: { trade: '   ', issuingAuthority: 'City', region: 'Cebu' } }),
    );
    expect(blank.reason).toBe('incomplete_licence');
    expect(blank.fieldErrors[0]).toMatchObject({ path: 'licence', code: 'required' });
  });

  it('still takes a licence with no fields, as before, and refuses them on another kind', async () => {
    const h = build();
    await expect(
      h.service.submit('business', BUSINESS, { kind: 'license', documentMediaIds: [DOC] }, OWNER),
    ).resolves.toMatchObject({ status: 'pending' });
    expect(h.store.licenceDetails.size).toBe(0);

    const wrong = await refusal(
      h.service.submit(
        'business',
        BUSINESS,
        { kind: 'business', documentMediaIds: [DOC], licence: LICENCE },
        OWNER,
      ),
    );
    expect(wrong.reason).toBe('incomplete_licence');
    expect(wrong.fieldErrors[0]).toMatchObject({ code: 'not_a_licence' });
  });

  it('refuses a document that is not the listing’s own, whoever’s it is', async () => {
    const h = build();
    const error = await refusal(h.submit({ documentMediaIds: [DOC, THEIRS] }));
    expect(error.reason).toBe('invalid_documents');
    expect(h.store.verifications.size).toBe(0);
    // The same rule for a business verification's evidence.
    expect(
      (
        await refusal(
          h.service.submit(
            'business',
            BUSINESS,
            { kind: 'business', documentMediaIds: [THEIRS] },
            OWNER,
          ),
        )
      ).reason,
    ).toBe('invalid_documents');
  });
});

describe('a Verified License as a paid right', () => {
  it('is open to every listing while the switch is off, and asks no plan', async () => {
    const h = build({ requiresPlan: false, included: false });
    await expect(h.submit()).resolves.toMatchObject({ status: 'pending' });
    expect(h.upgrades.includesLicences).not.toHaveBeenCalled();
  });

  it('asks the listing’s plan and add-ons once the switch is on', async () => {
    const without = build({ requiresPlan: true, included: false });
    expect((await refusal(without.submit())).reason).toBe('plan_required');
    expect(without.store.verifications.size).toBe(0);

    const held = build({ requiresPlan: true, included: true });
    await expect(held.submit()).resolves.toMatchObject({ status: 'pending' });
  });

  it('never gates a business verification, and does not give the right away on a failed read', async () => {
    const h = build({ requiresPlan: true, included: 'unreadable' });
    await expect(
      h.service.submit('business', BUSINESS, { kind: 'business', documentMediaIds: [DOC] }, OWNER),
    ).resolves.toMatchObject({ status: 'pending' });
    expect((await refusal(h.submit())).reason).toBe('plan_required');
  });
});

describe('what a reader sees behind the badge', () => {
  it('shows the approved licence the badge stands on', async () => {
    const h = build();
    const row = await h.submit({ expiresAt: '2027-06-01T00:00:00.000Z' });
    expect(await h.service.publicLicenceOf(BUSINESS)).toBeNull();

    await h.service.decide(row.id, { status: 'approved' }, ADMIN);
    expect(await h.service.publicLicenceOf(BUSINESS, new Date('2026-12-01T00:00:00Z'))).toEqual({
      ...LICENCE,
      number: 'C10-99213',
      expiresAt: '2027-06-01T00:00:00.000Z',
      verifiedAt: expect.any(String),
    });
  });

  it('shows nothing for an unpublished listing, a lapsed licence, or a badge with no fields', async () => {
    const h = build();
    const row = await h.submit({ expiresAt: '2027-06-01T00:00:00.000Z' });
    await h.service.decide(row.id, { status: 'approved' }, ADMIN);

    // Past its date, even before the sweep has run.
    expect(await h.service.publicLicenceOf(BUSINESS, new Date('2027-06-02T00:00:00Z'))).toBeNull();

    h.store.put({ ...h.store.businesses.get(BUSINESS)!, status: 'draft' } as never);
    expect(await h.service.publicLicenceOf(BUSINESS, new Date('2026-12-01T00:00:00Z'))).toBeNull();

    const bare = build();
    const plain = await bare.service.submit(
      'business',
      BUSINESS,
      { kind: 'license', documentMediaIds: [DOC] },
      OWNER,
    );
    await bare.service.decide(plain.id, { status: 'approved' }, ADMIN);
    expect(await bare.service.publicLicenceOf(BUSINESS)).toBeNull();
    expect(await bare.service.publicLicenceOf('00000000-0000-4000-8000-000000000000')).toBeNull();
  });
});

/** An approved licence of the harness's listing, valid until `expiresAt`. */
async function approvedUntil(h: ReturnType<typeof build>, expiresAt: Date) {
  const row = await h.submit({ expiresAt: expiresAt.toISOString() });
  return h.service.decide(row.id, { status: 'approved' }, ADMIN);
}

describe('the licence sweep', () => {
  const NOW = new Date('2026-12-10T03:00:00Z');

  it('takes a lapsed badge with no admin click, tells the owner and the filer, and announces it', async () => {
    const h = build();
    const row = await approvedUntil(h, new Date(NOW.getTime() - DAY));
    h.bus.published.length = 0;

    expect(await h.sweep.sweep(NOW)).toEqual({ expired: 1, badgesCleared: 1, warned: 0 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).toBeNull();
    expect(h.bus.published).toContainEqual({
      name: 'business.updated',
      payload: { businessId: BUSINESS, change: 'verification' },
    });
    expect(h.triggers).toEqual([
      {
        templateKey: 'business.license_expired',
        recipients: [{ userId: OWNER }, { userId: STAFF }],
        variables: {
          businessName: h.store.businesses.get(BUSINESS)?.name,
          licenceNumber: 'C10-99213',
          expiresOn: new Date(NOW.getTime() - DAY).toISOString().slice(0, 10),
          dashboardUrl: `https://business.test/b/${BUSINESS}/verification`,
        },
        idempotencyKey: `license-expired:${row.id}`,
      },
    ]);

    // Run again: nothing is approved and past its date any more.
    h.triggers.length = 0;
    expect(await h.sweep.sweep(NOW)).toEqual({ expired: 0, badgesCleared: 0, warned: 0 });
    expect(h.triggers).toEqual([]);
  });

  it('keeps a renewed listing’s badge when the old licence lapses, and tells nobody', async () => {
    const h = build();
    await approvedUntil(h, new Date(NOW.getTime() - DAY));
    await approvedUntil(h, new Date(NOW.getTime() + 300 * DAY));
    h.bus.published.length = 0;

    expect(await h.sweep.sweep(NOW)).toEqual({ expired: 1, badgesCleared: 0, warned: 0 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).not.toBeNull();
    expect(h.triggers).toEqual([]);
    expect(h.bus.published).toEqual([]);
  });

  it('warns once, the configured days ahead, and not when a later approval already stands', async () => {
    const h = build({ noticeDays: 30 });
    const row = await approvedUntil(h, new Date(NOW.getTime() + 30 * DAY));

    expect((await h.sweep.sweep(NOW)).warned).toBe(1);
    expect(h.triggers[0]).toMatchObject({
      templateKey: 'business.license_expiring',
      idempotencyKey: `license-expiring:${row.id}`,
    });
    // The same key tomorrow would be a different day's licences; today's key repeats.
    await h.sweep.sweep(NOW);
    expect(new Set(h.triggers.map((trigger) => trigger.idempotencyKey)).size).toBe(1);

    const renewed = build({ noticeDays: 30 });
    await approvedUntil(renewed, new Date(NOW.getTime() + 30 * DAY));
    await approvedUntil(renewed, new Date(NOW.getTime() + 400 * DAY));
    expect((await renewed.sweep.sweep(NOW)).warned).toBe(0);
  });

  it('sends no warning when the notice is set to zero', async () => {
    const h = build({ noticeDays: 0 });
    await approvedUntil(h, new Date(NOW.getTime() + 30 * DAY));
    expect((await h.sweep.sweep(NOW)).warned).toBe(0);
    expect(h.triggers).toEqual([]);
  });
});

describe('a badge whose paid right ended (TASK-327)', () => {
  const NOW = new Date('2026-12-10T03:00:00Z');
  const UPDATED = {
    name: 'business.updated',
    payload: { businessId: BUSINESS, change: 'verification' },
  };

  it('is withheld while the paywall is on and the right is gone, and returns with its date when the right does', async () => {
    const h = build({ requiresPlan: true, included: true });
    const row = await approvedUntil(h, new Date(NOW.getTime() + 300 * DAY));
    const earned = h.store.businesses.get(BUSINESS)?.licenseVerifiedAt;
    expect(earned).not.toBeNull();
    h.bus.published.length = 0;

    // Still held: nothing moves.
    expect(await h.rightSweep.reconcilePaidRight(NOW)).toEqual({ withheld: 0, returned: 0 });
    expect(h.bus.published).toEqual([]);

    // The add-on is cancelled.
    h.upgrades.includesLicences.mockResolvedValue(false);
    expect(await h.rightSweep.reconcilePaidRight(NOW)).toEqual({ withheld: 1, returned: 0 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).toBeNull();
    // The licence itself was not decided again, and the page stops showing it.
    expect(h.store.verifications.get(row.id)?.status).toBe('approved');
    expect(await h.service.publicLicenceOf(BUSINESS, NOW)).toBeNull();
    expect(h.bus.published).toContainEqual(UPDATED);
    expect(h.triggers).toEqual([]);

    // Run again: a withheld badge is no longer a holder.
    h.bus.published.length = 0;
    expect(await h.rightSweep.reconcilePaidRight(NOW)).toEqual({ withheld: 0, returned: 0 });
    expect(h.bus.published).toEqual([]);

    // The right is bought again: the badge is back, with the instant it was earned.
    h.upgrades.includesLicences.mockResolvedValue(true);
    expect(await h.rightSweep.reconcilePaidRight(NOW)).toEqual({ withheld: 0, returned: 1 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).toEqual(earned);
    expect(h.store.licenceSuspensions.size).toBe(0);
    expect(h.bus.published).toContainEqual(UPDATED);
  });

  it('does nothing while the paywall is off, whatever the plan says', async () => {
    const h = build({ requiresPlan: false, included: false });
    await approvedUntil(h, new Date(NOW.getTime() + 300 * DAY));
    h.bus.published.length = 0;

    expect(await h.rightSweep.reconcilePaidRight(NOW)).toEqual({ withheld: 0, returned: 0 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).not.toBeNull();
    expect(h.upgrades.includesLicences).not.toHaveBeenCalled();
    expect(h.bus.published).toEqual([]);
    // And the whole daily sweep reports what it always did.
    expect(await h.rightSweep.sweep(NOW)).toEqual({ expired: 0, badgesCleared: 0, warned: 0 });
  });

  it('neither takes nor returns a badge on an answer it cannot read', async () => {
    const h = build({ requiresPlan: true, included: true });
    await approvedUntil(h, new Date(NOW.getTime() + 300 * DAY));

    h.upgrades.includesLicences.mockRejectedValue(new Error('entitlements are down'));
    expect(await h.rightSweep.reconcilePaidRight(NOW)).toEqual({ withheld: 0, returned: 0 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).not.toBeNull();

    h.upgrades.includesLicences.mockResolvedValue(false);
    await h.rightSweep.reconcilePaidRight(NOW);
    h.upgrades.includesLicences.mockRejectedValue(new Error('entitlements are down'));
    expect(await h.rightSweep.reconcilePaidRight(NOW)).toEqual({ withheld: 0, returned: 0 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).toBeNull();
    expect(h.store.licenceSuspensions.size).toBe(1);
  });

  it('does not return a badge whose licence expired while it was withheld', async () => {
    const h = build({ requiresPlan: true, included: true });
    await approvedUntil(h, new Date(NOW.getTime() + 5 * DAY));
    h.upgrades.includesLicences.mockResolvedValue(false);
    expect((await h.rightSweep.reconcilePaidRight(NOW)).withheld).toBe(1);

    // Ten days on the licence has lapsed, and then the right comes back.
    const later = new Date(NOW.getTime() + 10 * DAY);
    h.upgrades.includesLicences.mockResolvedValue(true);
    await h.rightSweep.sweep(later);
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).toBeNull();
    // Nothing is left withheld: the badge is earned again by a new approval.
    expect(h.store.licenceSuspensions.size).toBe(0);
  });

  it('a sweep built without the page’s upgrades never touches a paid right', async () => {
    const h = build({ requiresPlan: true, included: true });
    await approvedUntil(h, new Date(NOW.getTime() + 300 * DAY));
    h.upgrades.includesLicences.mockResolvedValue(false);
    expect(await h.sweep.reconcilePaidRight(NOW)).toEqual({ withheld: 0, returned: 0 });
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).not.toBeNull();
  });
});
