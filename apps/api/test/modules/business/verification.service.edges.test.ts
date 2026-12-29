/**
 * `VerificationService` — the organizer half and the rarer decision paths
 * (`VER-2`). `verification-and-reports.test.ts` covers the business half; this
 * file adds: organizer evidence must be the submitter's own private media, an
 * account's list shows only its organizer rows, a user-subject approval sets
 * no listing badge and announces nothing, a decision on a row that vanished is
 * a 404, and the sweep reports how many it expired.
 */

import { describe, expect, it } from 'vitest';

import { BusinessEvents } from '../../../src/modules/business/business.events.js';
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
  fakeDataSource,
} from './support/fakes.js';

function build(owned: string[] = ['doc-1']) {
  const store = new FakeBusinessStore();
  const bus = new FakeEventBus();
  const media = {
    mediaIdsFor: async (ownerType: string, ownerId: string) =>
      ownerType === 'verification' && ownerId === OWNER ? owned : [],
  };
  const service = new VerificationService(
    fakeDataSource(),
    store as never,
    new FakeAudit() as never,
    new BusinessEvents(bus as never),
    media as never,
  );
  return { store, bus, service };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(VerificationRejectedError);
  return (error as VerificationRejectedError).reason;
}

describe('organizer verification', () => {
  it('refuses documents that are not the submitter’s own private evidence', async () => {
    const h = build();
    expect(
      await reason(h.service.submitOrganizer(OWNER, { documentMediaIds: ['someone-else'] })),
    ).toBe('invalid_documents');
  });

  it('files an organizer row about the account and lists only those', async () => {
    const h = build();
    const row = await h.service.submitOrganizer(OWNER, {
      documentMediaIds: ['doc-1'],
      expiresAt: '2027-01-01T00:00:00Z',
    });
    expect(row).toMatchObject({
      subjectType: 'user',
      subjectId: OWNER,
      kind: 'organizer',
      expiresAt: new Date('2027-01-01T00:00:00Z'),
    });
    expect((await h.service.forOrganizer(OWNER)).map((entry) => entry.kind)).toEqual(['organizer']);
  });

  it('approves a user-subject row without touching a listing or announcing', async () => {
    const h = build();
    const row = await h.service.submitOrganizer(OWNER, { documentMediaIds: ['doc-1'] });
    const decided = await h.service.decide(
      row.id,
      { status: 'approved', expiresAt: '2028-01-01T00:00:00Z' },
      ADMIN,
    );
    expect(decided.status).toBe('approved');
    expect(decided.expiresAt).toEqual(new Date('2028-01-01T00:00:00Z'));
    expect(h.bus.published).toEqual([]);
  });
});

describe('business verification', () => {
  it('lists a listing’s rows and the queue', async () => {
    const h = build();
    h.store.put(businessRow());
    await h.service.submit('business', BUSINESS, { kind: 'business', documentMediaIds: [] }, OWNER);
    expect(await h.service.forBusiness(BUSINESS)).toHaveLength(1);
    expect((await h.service.list({ limit: 10, offset: 0 })).total).toBe(1);
  });

  it('sets the business badge (not the licence one) on approval', async () => {
    const h = build();
    h.store.put(businessRow());
    const row = await h.service.submit(
      'business',
      BUSINESS,
      { kind: 'business', documentMediaIds: [] },
      OWNER,
    );
    await h.service.decide(row.id, { status: 'approved', note: 'ok' }, ADMIN);
    expect(h.store.businesses.get(BUSINESS)?.verifiedAt).toBeInstanceOf(Date);
    expect(h.store.businesses.get(BUSINESS)?.licenseVerifiedAt).toBeNull();
  });

  it('404s a decision on a row that vanished inside the transaction', async () => {
    const h = build();
    h.store.put(businessRow());
    const row = await h.service.submit(
      'business',
      BUSINESS,
      { kind: 'license', documentMediaIds: [] },
      OWNER,
    );
    h.store.updateVerification = async () => undefined;
    expect(await reason(h.service.decide(row.id, { status: 'rejected' }, ADMIN))).toBe('not_found');
  });
});

describe('the sweep', () => {
  it('reports how many it expired, defaulting to now', async () => {
    const seen: Date[] = [];
    class SweepStore extends FakeBusinessStore {
      override async expireVerifications(now: Date): Promise<string[]> {
        seen.push(now);
        return ['a', 'b'];
      }
    }
    const h = {
      service: new VerificationService(
        fakeDataSource(),
        new SweepStore() as never,
        new FakeAudit() as never,
        new BusinessEvents(new FakeEventBus() as never),
        {} as never,
      ),
    };
    expect(await h.service.expireLapsed()).toBe(2);
    expect(await h.service.expireLapsed(new Date(0))).toBe(2);
    expect(seen[1]).toEqual(new Date(0));
    expect(seen[0]).toBeInstanceOf(Date);
  });
});
