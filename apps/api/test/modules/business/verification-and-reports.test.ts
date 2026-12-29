/**
 * `VER-2`'s workflow and `BIZ-7`'s two queues (feature map §30 row 3, §8 row 3).
 *
 * What each block pins:
 *
 * - **A badge and its evidence cannot disagree.** An approval writes
 *   `verified_at` or `license_verified_at` in the same transaction as the
 *   decision, and an expiry clears it. A badge that outlived the document it
 *   stands for is worse than no badge, which is why `expired` is a status
 *   reachable without anybody deciding anything.
 * - **Business and licence are two badges, not one.** They are independent:
 *   a business can be verified without a licence, and a licence can lapse
 *   without the business becoming unverified.
 * - **Which report queue is derived, never chosen.** Letting a submitter pick
 *   would let a spammer pick the shorter one.
 * - **An applied suggested edit runs through the same update an owner uses**,
 *   so a stranger's proposal is held to the same lengths and coordinate checks.
 */

import { describe, expect, it } from 'vitest';

import { BUSINESS_AUDIT_ACTIONS } from '../../../src/modules/business/business.constants.js';
import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { BusinessService } from '../../../src/modules/business/listing/business.service.js';
import { BusinessReportService } from '../../../src/modules/business/reports/business-report.service.js';
import { VerificationService } from '../../../src/modules/business/verification/verification.service.js';
import {
  ADMIN,
  BUSINESS,
  CLAIMANT,
  FakeAttributeService,
  FakeAudit,
  FakeBusinessStore,
  FakeCategoryService,
  FakeEventBus,
  FakeLocationService,
  OTHER_BUSINESS,
  OWNER,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

const MEDIA = 'aaaaaaaa-2222-4333-8444-555555555555';

function build() {
  const store = new FakeBusinessStore();
  const audit = new FakeAudit();
  const bus = new FakeEventBus();
  const events = new BusinessEvents(bus as never);
  const config = fakeConfig();

  const businesses = new BusinessService(
    fakeDataSource(),
    store as never,
    config,
    new FakeCategoryService() as never,
    new FakeAttributeService() as never,
    new FakeLocationService() as never,
    audit as never,
    events,
  );

  const verifications = new VerificationService(
    fakeDataSource(),
    store as never,
    audit as never,
    events,
    // TASK-327 · evidence is the listing's own media: `MEDIA` is, and nothing else.
    { mediaIdsFor: async () => [MEDIA] } as never,
  );

  const reports = new BusinessReportService(
    fakeDataSource(),
    store as never,
    businesses,
    audit as never,
  );

  return { store, audit, bus, businesses, verifications, reports };
}

describe('verification (VER-2)', () => {
  it('queues evidence at pending', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'license', documentMediaIds: [MEDIA], reference: 'TL-99213' },
      OWNER,
    );
    expect(row).toMatchObject({ status: 'pending', kind: 'license', reference: 'TL-99213' });
  });

  it('refuses a second pending request of the same kind', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'license', documentMediaIds: [MEDIA] },
      OWNER,
    );
    await expect(
      verifications.submit(
        'business',
        BUSINESS,
        { kind: 'license', documentMediaIds: [MEDIA] },
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'already_pending' });
  });

  it('allows a different kind alongside it', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'license', documentMediaIds: [MEDIA] },
      OWNER,
    );
    const second = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'business', documentMediaIds: [MEDIA] },
      OWNER,
    );
    expect(second.status).toBe('pending');
  });

  it('refuses evidence for a listing that does not exist', async () => {
    const { verifications } = build();
    await expect(
      verifications.submit(
        'business',
        BUSINESS,
        { kind: 'business', documentMediaIds: [MEDIA] },
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('sets the licence badge on an approved licence, and nothing else', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'license', documentMediaIds: [MEDIA] },
      OWNER,
    );
    await verifications.decide(row.id, { status: 'approved' }, ADMIN);

    const listing = store.businesses.get(BUSINESS);
    expect(listing?.licenseVerifiedAt).toBeInstanceOf(Date);
    // The two badges are independent — §7 renders them separately.
    expect(listing?.verifiedAt).toBeNull();
  });

  it('sets the business badge on an approved business verification', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'business', documentMediaIds: [MEDIA] },
      OWNER,
    );
    await verifications.decide(row.id, { status: 'approved' }, ADMIN);

    const listing = store.businesses.get(BUSINESS);
    expect(listing?.verifiedAt).toBeInstanceOf(Date);
    expect(listing?.licenseVerifiedAt).toBeNull();
  });

  it('sets no badge on a rejection', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'business', documentMediaIds: [MEDIA] },
      OWNER,
    );
    await verifications.decide(row.id, { status: 'rejected', note: 'Document unreadable.' }, ADMIN);

    expect(store.businesses.get(BUSINESS)?.verifiedAt).toBeNull();
  });

  it('audits the decision and announces the listing changed', async () => {
    const { verifications, store, audit, bus } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'business', documentMediaIds: [MEDIA] },
      OWNER,
    );
    await verifications.decide(row.id, { status: 'approved' }, ADMIN);

    expect(
      audit.records.some((record) => record.action === BUSINESS_AUDIT_ACTIONS.verificationDecide),
    ).toBe(true);
    expect(bus.published).toContainEqual({
      name: 'business.updated',
      payload: { businessId: BUSINESS, change: 'verification' },
    });
  });

  it('refuses a second decision', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'business', documentMediaIds: [MEDIA] },
      OWNER,
    );
    await verifications.decide(row.id, { status: 'approved' }, ADMIN);

    await expect(verifications.decide(row.id, { status: 'rejected' }, ADMIN)).rejects.toMatchObject(
      { reason: 'decided' },
    );
  });

  it('carries the expiry from the decision when one is given', async () => {
    const { verifications, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await verifications.submit(
      'business',
      BUSINESS,
      { kind: 'license', documentMediaIds: [MEDIA] },
      OWNER,
    );
    const decided = await verifications.decide(
      row.id,
      { status: 'approved', expiresAt: '2027-01-01T00:00:00.000Z' },
      ADMIN,
    );

    expect(decided.expiresAt?.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('reports (BIZ-7)', () => {
  it('files a fraud report open, in the investigation queue', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const row = await reports.create(
      BUSINESS,
      { kind: 'fraud', reason: 'The photos are of a different shop.' },
      CLAIMANT,
    );
    expect(row).toMatchObject({ kind: 'fraud', status: 'open', caseId: null });
  });

  it('refuses a duplicate report naming the listing itself', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      reports.create(BUSINESS, { kind: 'duplicate', duplicateOfId: BUSINESS }, CLAIMANT),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses a duplicate report naming a listing that does not exist', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      reports.create(BUSINESS, { kind: 'duplicate', duplicateOfId: OTHER_BUSINESS }, CLAIMANT),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('rate-limits a reporter', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));
    store.reportsFiled = 20;

    await expect(
      reports.create(BUSINESS, { kind: 'fraud', reason: 'again' }, CLAIMANT),
    ).rejects.toMatchObject({ reason: 'rate_limited' });
  });

  it('applies a suggested edit through the owner’s own update path', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const report = await reports.create(
      BUSINESS,
      {
        kind: 'suggested_edit',
        changes: { website: 'https://joesbakery.example' },
        note: 'Their site moved.',
      },
      CLAIMANT,
    );
    const resolved = await reports.applyEdit(report.id, ADMIN);

    expect(store.businesses.get(BUSINESS)?.website).toBe('https://joesbakery.example');
    expect(resolved.status).toBe('actioned');
    expect(resolved.decidedAt).toBeInstanceOf(Date);
  });

  it('holds an applied suggestion to the same limits an owner faces', async () => {
    // The reason `applyEdit` goes through `BusinessService` rather than writing
    // the row: a stranger's proposal is validated exactly as the owner's is.
    const store = new FakeBusinessStore();
    const audit = new FakeAudit();
    const events = new BusinessEvents(new FakeEventBus() as never);
    const config = fakeConfig({ 'business.description_max_length': 5 });
    const businesses = new BusinessService(
      fakeDataSource(),
      store as never,
      config,
      new FakeCategoryService() as never,
      new FakeAttributeService() as never,
      new FakeLocationService() as never,
      audit as never,
      events,
    );
    const reports = new BusinessReportService(
      fakeDataSource(),
      store as never,
      businesses,
      audit as never,
    );
    store.put(businessRow({ id: BUSINESS }));

    const report = await reports.create(
      BUSINESS,
      { kind: 'suggested_edit', changes: { description: 'far too long' } },
      CLAIMANT,
    );
    await expect(reports.applyEdit(report.id, ADMIN)).rejects.toMatchObject({
      reason: 'too_long',
    });
  });

  it('refuses to apply anything but a suggested edit', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const report = await reports.create(
      BUSINESS,
      { kind: 'fraud', reason: 'not a real shop' },
      CLAIMANT,
    );
    await expect(reports.applyEdit(report.id, ADMIN)).rejects.toMatchObject({
      reason: 'wrong_kind',
    });
  });

  it('records the queue on the audit row, derived from the kind', async () => {
    const { reports, store, audit } = build();
    store.put(businessRow({ id: BUSINESS }));

    const report = await reports.create(
      BUSINESS,
      { kind: 'fraud', reason: 'not a real shop' },
      CLAIMANT,
    );
    await reports.resolve(report.id, 'dismissed', 'No evidence.', ADMIN);

    const record = audit.records.find(
      (entry) => entry.action === BUSINESS_AUDIT_ACTIONS.reportDecide,
    );
    expect(record?.after).toMatchObject({ queue: 'investigation', status: 'dismissed' });
  });

  it('leaves decided_at null when a report is only picked up', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const report = await reports.create(
      BUSINESS,
      { kind: 'fraud', reason: 'not a real shop' },
      CLAIMANT,
    );
    const investigating = await reports.resolve(report.id, 'investigating', null, ADMIN);
    expect(investigating.status).toBe('investigating');
    expect(investigating.decidedAt).toBeNull();
  });

  it('refuses a second resolution', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const report = await reports.create(
      BUSINESS,
      { kind: 'fraud', reason: 'not a real shop' },
      CLAIMANT,
    );
    await reports.resolve(report.id, 'dismissed', null, ADMIN);

    await expect(reports.resolve(report.id, 'actioned', null, ADMIN)).rejects.toMatchObject({
      reason: 'decided',
    });
  });

  it('binds a Trust & Safety case to the report P25 opened it from', async () => {
    const { reports, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const report = await reports.create(
      BUSINESS,
      { kind: 'fraud', reason: 'not a real shop' },
      CLAIMANT,
    );
    const bound = await reports.attachCase(report.id, 'case-1');
    expect(bound).toMatchObject({ caseId: 'case-1', status: 'investigating' });
  });
});
