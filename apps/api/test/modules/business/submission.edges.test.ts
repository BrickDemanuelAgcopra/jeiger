/* oxlint-disable no-await-in-loop -- table cases run one after another against their own
 * harness, so a failure names the case that caused it. */
/**
 * The §8 queue's refusal paths and the kinds' less-travelled branches
 * (`BIZ-2`, feature map §8).
 *
 * `submission.service.test.ts` walks the claim flow end to end; this file
 * walks what it leaves: the resend link, every "no such …" a decision can hit
 * part-way, an approval whose side effects (the owner grant, the revoke, the
 * notification) fail and must not fail the decision, and the rebrand and
 * relocation outcomes that create a new listing from the old one's facts.
 */

import { describe, expect, it } from 'vitest';

import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { BusinessService } from '../../../src/modules/business/listing/business.service.js';
import { DuplicateDetectionService } from '../../../src/modules/business/submissions/duplicate-detection.service.js';
import {
  SubmissionRejectedError,
  SubmissionService,
} from '../../../src/modules/business/submissions/submission.service.js';
import {
  ADMIN,
  BUSINESS,
  CLAIMANT,
  FakeAccountEmailProof,
  FakeAttributeService,
  FakeAudit,
  FakeBusinessStore,
  FakeCategoryService,
  FakeEventBus,
  FakeLocationService,
  FakeNotifications,
  FakeRbac,
  OWNER,
  RESTAURANT,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

const SHOREDITCH = { latitude: 51.5265, longitude: -0.0785 };

function build() {
  const store = new FakeBusinessStore();
  const audit = new FakeAudit();
  const bus = new FakeEventBus();
  const rbac = new FakeRbac();
  const notifications = new FakeNotifications();
  const accounts = new FakeAccountEmailProof();
  const config = fakeConfig();
  const events = new BusinessEvents(bus as never);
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
  const submissions = new SubmissionService(
    fakeDataSource(),
    store as never,
    businesses,
    new DuplicateDetectionService(store as never, config),
    config,
    rbac as never,
    audit as never,
    events,
    notifications as never,
    accounts as never,
  );
  return { store, audit, bus, rbac, notifications, businesses, submissions, accounts };
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SubmissionRejectedError);
  return (error as SubmissionRejectedError).reason;
}

const addPayload = {
  kind: 'add' as const,
  name: 'Brand New Bakery',
  categoryIds: [RESTAURANT],
  address: { line1: '1 Road', country: 'GB' },
  coordinates: SHOREDITCH,
  contactEmail: 'new@example.com',
};

describe('resending the verification link', () => {
  it('refuses somebody else’s submission and an unknown one', async () => {
    const h = build();
    const row = await h.store.insertSubmission({ kind: 'claim', payload: {}, submittedBy: OWNER });
    expect(await rejection(h.submissions.resendVerification(row.id, CLAIMANT))).toBe('not_found');
    expect(await rejection(h.submissions.resendVerification('nope', OWNER))).toBe('not_found');
  });

  it('does nothing once the address is verified, and refuses a row with no address', async () => {
    const h = build();
    const verified = await h.store.insertSubmission({
      kind: 'claim',
      payload: {},
      submittedBy: OWNER,
      emailVerifiedAt: new Date(),
    });
    await h.submissions.resendVerification(verified.id, OWNER);
    expect(h.notifications.triggers).toEqual([]);

    const bare = await h.store.insertSubmission({ kind: 'claim', payload: {}, submittedBy: OWNER });
    expect(await rejection(h.submissions.resendVerification(bare.id, OWNER))).toBe('invalid');
  });

  it('mints a new link and names the listing the claim is about', async () => {
    const h = build();
    h.store.put(businessRow());
    const row = await h.store.insertSubmission({
      kind: 'claim',
      payload: { kind: 'claim', businessId: BUSINESS },
      businessId: BUSINESS,
      submittedBy: OWNER,
      contactEmail: 'me@example.com',
      verifyTokenHash: 'old',
    });

    await h.submissions.resendVerification(row.id, OWNER);

    expect(h.store.submissions.get(row.id)?.verifyTokenHash).not.toBe('old');
    expect(h.notifications.triggers[0]?.variables).toMatchObject({
      businessName: "Joe's Bakery",
    });
  });

  it('says “your business” when there is neither a name nor a listing', async () => {
    const h = build();
    const row = await h.store.insertSubmission({
      kind: 'claim',
      payload: { kind: 'claim' },
      submittedBy: OWNER,
      contactEmail: 'me@example.com',
    });
    await h.submissions.resendVerification(row.id, OWNER);
    expect(h.notifications.triggers[0]?.variables).toMatchObject({ businessName: 'your business' });

    const gone = await h.store.insertSubmission({
      kind: 'claim',
      payload: { kind: 'claim' },
      businessId: 'vanished',
      submittedBy: OWNER,
      contactEmail: 'me@example.com',
    });
    await h.submissions.resendVerification(gone.id, OWNER);
    expect(h.notifications.triggers[1]?.variables).toMatchObject({ businessName: 'your business' });
  });

  it('refuses when the row vanished mid-write, and survives a notification outage', async () => {
    const h = build();
    const row = await h.store.insertSubmission({
      kind: 'add',
      payload: addPayload,
      submittedBy: OWNER,
      contactEmail: 'me@example.com',
    });
    const update = h.store.updateSubmission.bind(h.store);
    h.store.updateSubmission = async () => undefined;
    expect(await rejection(h.submissions.resendVerification(row.id, OWNER))).toBe('not_found');

    h.store.updateSubmission = update;
    h.notifications.trigger = async () => {
      throw new Error('queue down');
    };
    await expect(h.submissions.resendVerification(row.id, OWNER)).resolves.toBeUndefined();
  });
});

describe('verifying the address', () => {
  it('refuses when the row vanished between lookup and write', async () => {
    const h = build();
    const { verifyToken } = await h.submissions.submit(addPayload, OWNER);
    h.store.updateSubmission = async () => undefined;
    expect(await rejection(h.submissions.verifyEmail(verifyToken as string))).toBe('not_found');
  });
});

describe('deciding', () => {
  it('refuses an unknown submission, and holds an approval of an unverified add', async () => {
    const h = build();
    expect(await rejection(h.submissions.decide('nope', { status: 'approved' }, ADMIN))).toBe(
      'not_found',
    );
    const row = await h.store.insertSubmission({
      kind: 'add',
      payload: addPayload,
      submittedBy: OWNER,
    });
    // TASK-254: held, not refused — and nothing is published yet.
    const held = await h.submissions.decide(row.id, { status: 'approved' }, ADMIN);
    expect(held.status).toBe('pending');
    expect(held.approvalHeldBy).toBe(ADMIN);
    expect(held.businessId).toBeNull();
  });

  it('keeps needs_info undecided and records the outcome, duplicate and note it was given', async () => {
    const h = build();
    const row = await h.store.insertSubmission({
      kind: 'name_change',
      payload: { kind: 'name_change', businessId: BUSINESS, name: 'X' },
      businessId: BUSINESS,
      submittedBy: null,
    });
    const decided = await h.submissions.decide(
      row.id,
      { status: 'needs_info', note: 'Proof?', outcome: null, duplicateOfId: null },
      ADMIN,
    );
    expect(decided).toMatchObject({
      status: 'needs_info',
      decidedAt: null,
      decisionNote: 'Proof?',
      outcome: null,
      duplicateOfId: null,
    });
    // An erased submitter is told nothing.
    expect(h.notifications.triggers).toEqual([]);
  });

  it('refuses when the row vanished inside the transaction', async () => {
    const h = build();
    const row = await h.store.insertSubmission({
      kind: 'name_change',
      payload: { kind: 'name_change', businessId: BUSINESS, name: 'X' },
      submittedBy: OWNER,
    });
    h.store.updateSubmission = async () => undefined;
    expect(await rejection(h.submissions.decide(row.id, { status: 'rejected' }, ADMIN))).toBe(
      'not_found',
    );
  });

  it('survives a notification outage when announcing', async () => {
    const h = build();
    const row = await h.store.insertSubmission({
      kind: 'name_change',
      payload: { kind: 'name_change', businessId: BUSINESS, name: 'X' },
      submittedBy: OWNER,
    });
    h.notifications.trigger = async () => {
      throw 'unreachable';
    };
    expect((await h.submissions.decide(row.id, { status: 'rejected' }, ADMIN)).status).toBe(
      'rejected',
    );
  });
});

const verifiedClaim = (h: ReturnType<typeof build>, submittedBy: string | null = CLAIMANT) =>
  h.store.insertSubmission({
    kind: 'claim',
    payload: { kind: 'claim', businessId: BUSINESS },
    businessId: BUSINESS,
    submittedBy,
    emailVerifiedAt: new Date(),
  });

describe('approving a claim', () => {
  it('refuses a missing listing, an owned one, and an erased claimant', async () => {
    const missing = build();
    const one = await verifiedClaim(missing);
    expect(await rejection(missing.submissions.decide(one.id, { status: 'approved' }, ADMIN))).toBe(
      'not_found',
    );

    const owned = build();
    owned.store.put(businessRow({ ownerUserId: OWNER }));
    const two = await verifiedClaim(owned);
    expect(await rejection(owned.submissions.decide(two.id, { status: 'approved' }, ADMIN))).toBe(
      'already_claimed',
    );

    const erased = build();
    erased.store.put(businessRow());
    const three = await verifiedClaim(erased, null);
    expect(
      await rejection(erased.submissions.decide(three.id, { status: 'approved' }, ADMIN)),
    ).toBe('invalid');
  });

  it('still claims when the owner grant fails', async () => {
    const h = build();
    h.store.put(businessRow());
    h.rbac.grant = async () => {
      throw new Error('already_granted');
    };
    const row = await verifiedClaim(h);
    await h.submissions.decide(row.id, { status: 'approved' }, ADMIN);
    expect(h.store.businesses.get(BUSINESS)?.ownerUserId).toBe(CLAIMANT);

    const other = build();
    other.store.put(businessRow());
    other.rbac.grant = async () => {
      throw 'odd';
    };
    const second = await verifiedClaim(other);
    await other.submissions.decide(second.id, { status: 'approved' }, ADMIN);
    expect(other.store.businesses.get(BUSINESS)?.ownerUserId).toBe(CLAIMANT);
  });
});

describe('the ownership kinds', () => {
  it('refuses a transfer or relinquish of a listing that is gone', async () => {
    const h = build();
    const transfer = await h.store.insertSubmission({
      kind: 'transfer',
      payload: { kind: 'transfer', businessId: BUSINESS, toUserId: CLAIMANT },
      submittedBy: OWNER,
    });
    const relinquish = await h.store.insertSubmission({
      kind: 'relinquish',
      payload: { kind: 'relinquish', businessId: BUSINESS },
      submittedBy: OWNER,
    });
    expect(await rejection(h.submissions.decide(transfer.id, { status: 'approved' }, ADMIN))).toBe(
      'not_found',
    );
    expect(
      await rejection(h.submissions.decide(relinquish.id, { status: 'approved' }, ADMIN)),
    ).toBe('not_found');
  });

  it('transfers and relinquishes an unowned listing without revoking anything', async () => {
    const h = build();
    h.store.put(businessRow());
    const transfer = await h.store.insertSubmission({
      kind: 'transfer',
      payload: { kind: 'transfer', businessId: BUSINESS, toUserId: CLAIMANT },
      submittedBy: OWNER,
    });
    await h.submissions.decide(transfer.id, { status: 'approved' }, ADMIN);
    expect(h.rbac.revoked).toEqual([]);

    h.store.put(businessRow({ ownerUserId: null }));
    const relinquish = await h.store.insertSubmission({
      kind: 'relinquish',
      payload: { kind: 'relinquish', businessId: BUSINESS },
      submittedBy: OWNER,
    });
    await h.submissions.decide(relinquish.id, { status: 'approved' }, ADMIN);
    expect(h.rbac.revoked).toEqual([]);
  });

  it('skips a revoke the owner never held, and survives one that fails', async () => {
    const h = build();
    h.store.put(businessRow({ ownerUserId: OWNER }));
    const noGrant = await h.store.insertSubmission({
      kind: 'relinquish',
      payload: { kind: 'relinquish', businessId: BUSINESS },
      submittedBy: OWNER,
    });
    await h.submissions.decide(noGrant.id, { status: 'approved' }, ADMIN);
    expect(h.rbac.revoked).toEqual([]);

    for (const failure of [new Error('gone'), 'odd']) {
      const failing = build();
      failing.store.put(businessRow({ ownerUserId: OWNER }));
      await failing.rbac.grant({ userId: OWNER, role: 'business.owner', scopeId: BUSINESS });
      failing.rbac.revoke = async () => {
        throw failure;
      };
      const row = await failing.store.insertSubmission({
        kind: 'relinquish',
        payload: { kind: 'relinquish', businessId: BUSINESS },
        submittedBy: OWNER,
      });
      await failing.submissions.decide(row.id, { status: 'approved' }, ADMIN);
      expect(failing.store.businesses.get(BUSINESS)?.ownerUserId).toBeNull();
    }
  });
});

describe('rebrand and relocation', () => {
  it('renames and recategorises in place when the rebrand keeps the listing', async () => {
    const h = build();
    h.store.put(businessRow({ ownerUserId: OWNER }));
    h.store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);
    const row = await h.store.insertSubmission({
      kind: 'rebrand',
      payload: {
        kind: 'rebrand',
        businessId: BUSINESS,
        name: 'Sourdough Room',
        categoryIds: [RESTAURANT],
        preferredOutcome: 'update_existing',
      },
      submittedBy: OWNER,
    });
    const decided = await h.submissions.decide(row.id, { status: 'approved' }, ADMIN);
    expect(decided.businessId).toBe(BUSINESS);
    expect(h.store.businesses.get(BUSINESS)?.name).toBe('Sourdough Room');
  });

  it('creates a new listing from the old categories when the rebrand names none', async () => {
    const h = build();
    h.store.put(businessRow({ ownerUserId: null }));
    h.store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);
    const row = await h.store.insertSubmission({
      kind: 'rebrand',
      payload: {
        kind: 'rebrand',
        businessId: BUSINESS,
        name: 'New Name',
        preferredOutcome: 'new_listing',
      },
      submittedBy: OWNER,
    });
    const decided = await h.submissions.decide(row.id, { status: 'approved' }, ADMIN);
    expect(decided.businessId).not.toBe(BUSINESS);
    expect(h.rbac.grants).toEqual([]);
  });

  it('moves to a new listing on a relocation, carrying the owner and the name', async () => {
    const h = build();
    h.store.put(businessRow({ ownerUserId: OWNER }));
    h.store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);
    const row = await h.store.insertSubmission({
      kind: 'relocation',
      payload: {
        kind: 'relocation',
        businessId: BUSINESS,
        address: { line1: '9 New Road', country: 'GB' },
        coordinates: SHOREDITCH,
        preferredOutcome: 'new_listing',
      },
      submittedBy: OWNER,
    });
    const decided = await h.submissions.decide(row.id, { status: 'approved' }, ADMIN);
    const created = h.store.businesses.get(decided.businessId as string);
    expect(created?.name).toBe("Joe's Bakery");
    expect(h.rbac.grants.at(-1)).toMatchObject({ userId: OWNER, scopeId: decided.businessId });
    expect(
      [...h.store.closures.values()].some(
        (closure) => closure.businessId === BUSINESS && closure.reason === 'Relocated',
      ),
    ).toBe(true);
  });
});

describe('reads and withdrawal', () => {
  it('lists a submitter’s own and the whole queue', async () => {
    const h = build();
    await h.store.insertSubmission({ kind: 'claim', payload: {}, submittedBy: OWNER });
    expect((await h.submissions.listForUser(OWNER, 10, 0)).total).toBe(1);
    expect((await h.submissions.list({ limit: 10, offset: 0 })).total).toBe(1);
    expect(await rejection(h.submissions.get('nope'))).toBe('not_found');
  });

  it('refuses to withdraw a decided request, or one that vanished mid-write', async () => {
    const h = build();
    const decided = await h.store.insertSubmission({
      kind: 'claim',
      payload: {},
      submittedBy: OWNER,
      status: 'rejected',
    });
    expect(await rejection(h.submissions.withdraw(decided.id, OWNER))).toBe('decided');

    const open = await h.store.insertSubmission({ kind: 'claim', payload: {}, submittedBy: OWNER });
    h.store.updateSubmission = async () => undefined;
    expect(await rejection(h.submissions.withdraw(open.id, OWNER))).toBe('not_found');
  });
});
