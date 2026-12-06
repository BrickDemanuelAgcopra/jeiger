/**
 * The §8 queue, and P19's third acceptance criterion: **claim approval flow
 * test** (`BIZ-2`, feature map §8).
 *
 * The flow end to end is submit → duplicate check → email verify → queue →
 * approve, and each step is asserted for what it *decides* rather than for what
 * it writes:
 *
 * 1. **A claim on an owned listing never reaches the queue.** Refused at
 *    submission, because two people cannot both be told to wait for a decision
 *    on something already decided.
 * 2. **An unverified claim is not claimed by an approval.** The email proof
 *    is still a precondition of the *effect*: since TASK-254 an early Approve
 *    is held and applied when the link is opened, never applied without it.
 * 3. **Approval grants `business.owner` in the same act.** The module README
 *    has said since P13 that the first Owner grant comes from the claim flow;
 *    a listing that ended up claimed by an account that cannot open its
 *    dashboard is the failure this asserts against.
 * 4. **Rejection grants nothing and claims nothing.** The negative half, which
 *    is the one an implementation gets wrong by writing the effect before
 *    reading the decision.
 * 5. **`business.claimed` is published, and `business.updated` beside it.**
 *    Two names because the consumers differ — onboarding and billing on one,
 *    the search index on the other.
 * 6. **The token is single-use and hashed.** Redeeming it twice fails, and the
 *    stored value is never the token.
 *
 * Plus the duplicate refusal on `add`, which is where the engine of P19's
 * *second* acceptance criterion meets the queue — the scoring itself is
 * asserted in `packages/contracts/test/business.test.ts`.
 */

import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';

import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { BUSINESS_AUDIT_ACTIONS } from '../../../src/modules/business/business.constants.js';
import { DuplicateDetectionService } from '../../../src/modules/business/submissions/duplicate-detection.service.js';
import {
  SubmissionRejectedError,
  SubmissionService,
} from '../../../src/modules/business/submissions/submission.service.js';
import { BusinessService } from '../../../src/modules/business/listing/business.service.js';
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
  OTHER_BUSINESS,
  OWNER,
  RESTAURANT,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

const SHOREDITCH = { latitude: 51.5265, longitude: -0.0785 };

function build(configOverrides: Record<string, unknown> = {}) {
  const store = new FakeBusinessStore();
  const audit = new FakeAudit();
  const bus = new FakeEventBus();
  const rbac = new FakeRbac();
  const notifications = new FakeNotifications();
  const accounts = new FakeAccountEmailProof();
  const config = fakeConfig(configOverrides);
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

/** An unclaimed listing, which is what a claim needs to exist. */
function seedUnclaimed(store: FakeBusinessStore): void {
  store.put(businessRow({ id: BUSINESS, ownerUserId: null, claimedAt: null }));
  store.categories.set(BUSINESS, [
    { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
  ]);
}

const claim = {
  kind: 'claim' as const,
  businessId: BUSINESS,
  contactEmail: 'owner@joesbakery.example',
  evidenceMediaIds: [],
  statement: 'I have run this bakery since 2019 and hold the lease.',
};

describe('claim approval — the whole flow', () => {
  let harness: ReturnType<typeof build>;

  beforeEach(() => {
    harness = build();
    seedUnclaimed(harness.store);
  });

  it('queues a claim and sends the verification link', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);

    expect(submission.status).toBe('pending');
    expect(submission.emailVerifiedAt).toBeNull();
    expect(harness.notifications.triggers.map((entry) => entry.templateKey)).toEqual([
      'business.submission_verify',
    ]);
    expect(harness.notifications.triggers[0]?.variables).toMatchObject({
      businessName: "Joe's Bakery",
      expiresInHours: 48,
    });
    expect(verifyToken).toBeDefined();
  });

  it('stores the token only as a hash', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);

    expect(submission.verifyTokenHash).not.toBe(verifyToken);
    expect(submission.verifyTokenHash).toBe(
      createHash('sha256')
        .update(verifyToken as string)
        .digest('hex'),
    );
  });

  it('holds an approval of an unverified claim, and claims nothing until the link is opened', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);

    const held = await harness.submissions.decide(
      submission.id,
      { status: 'approved', note: 'Lease checks out' },
      ADMIN,
    );

    // TASK-254: the approval is kept, the row stays pending, nothing is claimed yet.
    expect(held.status).toBe('pending');
    expect(held.approvalHeldAt).not.toBeNull();
    expect(held.approvalHeldBy).toBe(ADMIN);
    expect(harness.store.businesses.get(BUSINESS)?.ownerUserId).toBeNull();
    expect(harness.rbac.grants).toHaveLength(0);
    expect(harness.audit.records.at(-1)?.after).toMatchObject({ held: 'approved' });

    // Opening the link applies it, as the administrator who pressed Approve.
    const decided = await harness.submissions.verifyEmail(verifyToken as string);
    expect(decided.status).toBe('approved');
    expect(decided.decidedBy).toBe(ADMIN);
    expect(decided.decisionNote).toBe('Lease checks out');
    expect(decided.approvalHeldAt).toBeNull();
    expect(harness.store.businesses.get(BUSINESS)?.ownerUserId).toBe(CLAIMANT);
  });

  it('claims the listing, grants business.owner and audits the decision', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);

    const decided = await harness.submissions.decide(
      submission.id,
      { status: 'approved', note: 'Lease checked against the register.' },
      ADMIN,
    );

    expect(decided.status).toBe('approved');
    expect(decided.decidedBy).toBe(ADMIN);
    expect(decided.decidedAt).not.toBeNull();

    const listing = harness.store.businesses.get(BUSINESS);
    expect(listing?.ownerUserId).toBe(CLAIMANT);
    expect(listing?.claimedAt).toBeInstanceOf(Date);

    // The whole reason the claim flow exists here rather than in P13.
    expect(harness.rbac.grants).toEqual([
      { userId: CLAIMANT, role: 'business.owner', scopeId: BUSINESS },
    ]);

    expect(
      harness.audit.records.filter(
        (record) => record.action === BUSINESS_AUDIT_ACTIONS.submissionDecide,
      ),
    ).toHaveLength(1);
  });

  it('publishes business.claimed, and business.updated beside it', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    const names = harness.bus.published.map((event) => event.name);
    expect(names).toContain('business.claimed');
    expect(names).toContain('business.updated');
    expect(
      harness.bus.published.find((event) => event.name === 'business.claimed')?.payload,
    ).toEqual({ businessId: BUSINESS, ownerUserId: CLAIMANT });
  });

  it('tells the submitter what was decided', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    expect(harness.notifications.triggers.map((entry) => entry.templateKey)).toContain(
      'business.approval',
    );
  });

  it('gives the decision notice every variable its copy uses (TASK-267)', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);
    await harness.submissions.decide(submission.id, { status: 'approved', note: 'Welcome' }, ADMIN);

    const notice = harness.notifications.triggers.find(
      (entry) => entry.templateKey === 'business.approval',
    ) as unknown as { variables: Record<string, unknown> };
    expect(notice.variables).toEqual({
      businessName: "Joe's Bakery",
      approved: true,
      rejected: false,
      needsInfo: false,
      isAdd: false,
      note: 'Welcome',
      dashboardUrl: `https://business.jeiger.com/b/${BUSINESS}`,
    });
  });

  it('grants nothing and claims nothing on a rejection', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);

    const decided = await harness.submissions.decide(
      submission.id,
      { status: 'rejected', note: 'Could not confirm the lease.' },
      ADMIN,
    );

    expect(decided.status).toBe('rejected');
    expect(harness.store.businesses.get(BUSINESS)?.ownerUserId).toBeNull();
    expect(harness.rbac.grants).toHaveLength(0);
    expect(harness.bus.published.map((event) => event.name)).not.toContain('business.claimed');
  });

  it('refuses a second decision on the same submission', async () => {
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    await expect(
      harness.submissions.decide(submission.id, { status: 'rejected' }, ADMIN),
    ).rejects.toMatchObject({ reason: 'decided' });
  });
});

describe('the email proof', () => {
  it('proves once; a second press says confirmed and changes nothing', async () => {
    const harness = build();
    seedUnclaimed(harness.store);

    const { verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    const verified = await harness.submissions.verifyEmail(verifyToken as string);

    expect(verified.emailVerifiedAt).toBeInstanceOf(Date);
    expect(verified.verifyExpiresAt).toBeNull();
    const provenAt = verified.emailVerifiedAt;

    const again = await harness.submissions.verifyEmail(verifyToken as string);
    expect(again.id).toBe(verified.id);
    expect(again.emailVerifiedAt).toEqual(provenAt);
  });

  it('a used link on a withdrawn submission is no longer recognised', async () => {
    const harness = build();
    seedUnclaimed(harness.store);

    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);
    await harness.submissions.withdraw(submission.id, CLAIMANT);

    await expect(harness.submissions.verifyEmail(verifyToken as string)).rejects.toMatchObject({
      reason: 'token_invalid',
    });
  });

  it('refuses an expired link', async () => {
    const harness = build({ 'business.submission_verify_ttl_hours': 1 });
    seedUnclaimed(harness.store);

    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.store.updateSubmission(submission.id, {
      verifyExpiresAt: new Date(Date.now() - 1000),
    });

    await expect(harness.submissions.verifyEmail(verifyToken as string)).rejects.toMatchObject({
      reason: 'token_invalid',
    });
  });

  it('refuses a token nobody issued', async () => {
    const harness = build();
    await expect(harness.submissions.verifyEmail('not-a-real-token')).rejects.toBeInstanceOf(
      SubmissionRejectedError,
    );
  });

  it('auto-approves only when an operator has turned it on', async () => {
    // The default is `false`, and that is a safety decision: a claim hands
    // somebody a dashboard, an inbox and eventually a billing relationship.
    const off = build();
    seedUnclaimed(off.store);
    const first = await off.submissions.submit(claim, CLAIMANT);
    const stillPending = await off.submissions.verifyEmail(first.verifyToken as string);
    expect(stillPending.status).toBe('pending');
    expect(off.rbac.grants).toHaveLength(0);

    const on = build({ 'business.claim_auto_approve': true });
    seedUnclaimed(on.store);
    const second = await on.submissions.submit(claim, CLAIMANT);
    const approved = await on.submissions.verifyEmail(second.verifyToken as string);
    expect(approved.status).toBe('approved');
    expect(on.store.businesses.get(BUSINESS)?.ownerUserId).toBe(CLAIMANT);
  });
});

describe('submission preconditions', () => {
  it('refuses a claim on a listing somebody already owns', async () => {
    const harness = build();
    harness.store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));

    await expect(harness.submissions.submit(claim, CLAIMANT)).rejects.toMatchObject({
      reason: 'already_claimed',
    });
  });

  it('refuses a second open claim on one listing', async () => {
    const harness = build();
    seedUnclaimed(harness.store);
    await harness.submissions.submit(claim, CLAIMANT);

    await expect(harness.submissions.submit(claim, OWNER)).rejects.toMatchObject({
      reason: 'already_pending',
    });
  });

  it('refuses a claim on a listing that does not exist', async () => {
    const harness = build();
    await expect(harness.submissions.submit(claim, CLAIMANT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses a payload that is not one of the seven shapes', async () => {
    const harness = build();
    await expect(
      harness.submissions.submit({ kind: 'annexe', businessId: BUSINESS }, CLAIMANT),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });
});

describe('add-a-business and the duplicate-detection engine', () => {
  const add = {
    kind: 'add' as const,
    name: "Joe's Bakery",
    categoryIds: [RESTAURANT],
    address: { line1: '1 High Street', country: 'GB' },
    coordinates: SHOREDITCH,
    contactEmail: 'new@example.com',
  };

  it('refuses a submission the engine calls a duplicate, and says which listing', async () => {
    const harness = build();
    // The same shop, at the same address, with a legal suffix on the end —
    // which `foldBusinessName` removes, so the two names are identical.
    harness.store.duplicateRows = [
      { id: BUSINESS, name: "Joe's Bakery Ltd.", coordinates: SHOREDITCH, phone: null },
    ];

    await expect(harness.submissions.submit(add, CLAIMANT)).rejects.toMatchObject({
      reason: 'duplicate',
      details: { businessId: BUSINESS },
    });
  });

  it('lets a different bakery on the same street through', async () => {
    // The other half of the same rule, and the one an over-eager engine gets
    // wrong: "The Bakery" is not "Joe's Bakery", however close it is.
    const harness = build();
    harness.store.duplicateRows = [
      { id: BUSINESS, name: 'The Bakery Ltd.', coordinates: SHOREDITCH, phone: null },
    ];

    const { submission } = await harness.submissions.submit(add, CLAIMANT);
    expect(submission.status).toBe('pending');
    expect(submission.duplicateOfId).toBeNull();
  });

  it('records a review-grade match on the row and still queues it', async () => {
    const harness = build();
    // Same name, no pin on the existing listing: a name-only match, which
    // reaches review and never an automatic refusal.
    harness.store.duplicateRows = [
      { id: BUSINESS, name: "Joe's Bakery", coordinates: null, phone: null },
    ];

    const { submission } = await harness.submissions.submit(add, CLAIMANT);
    expect(submission.status).toBe('pending');
    expect(submission.duplicateOfId).toBe(BUSINESS);
    expect(submission.duplicateScore).toBeGreaterThan(0);
  });

  it('creates a hidden, pending listing at submission and makes the submitter its owner (TASK-266)', async () => {
    const harness = build();
    const { submission } = await harness.submissions.submit(add, CLAIMANT);

    expect(submission.businessId).not.toBeNull();
    const created = harness.store.businesses.get(submission.businessId as string);
    expect(created).toMatchObject({ name: "Joe's Bakery", status: 'pending' });
    expect(created?.ownerUserId).toBe(CLAIMANT);
    expect(harness.rbac.grants).toEqual([
      { userId: CLAIMANT, role: 'business.owner', scopeId: submission.businessId },
    ]);
  });

  it('publishes that same listing on approval, with what its owner prepared meanwhile', async () => {
    const harness = build();
    const { submission, verifyToken } = await harness.submissions.submit(add, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);
    const before = harness.store.businesses.size;

    const decided = await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    expect(decided.businessId).toBe(submission.businessId);
    expect(harness.store.businesses.size).toBe(before);
    expect(harness.store.businesses.get(submission.businessId as string)?.status).toBe('published');
    // The owner was granted once, at submission — not again at approval.
    expect(harness.rbac.grants).toHaveLength(1);
  });

  it('leaves a rejected add hidden as `rejected`, never published', async () => {
    const harness = build();
    const { submission } = await harness.submissions.submit(add, CLAIMANT);

    await harness.submissions.decide(submission.id, { status: 'rejected', note: 'No' }, ADMIN);

    expect(harness.store.businesses.get(submission.businessId as string)?.status).toBe('rejected');
  });

  it('leaves a withdrawn add hidden as `rejected`', async () => {
    const harness = build();
    const { submission } = await harness.submissions.submit(add, CLAIMANT);

    await harness.submissions.withdraw(submission.id, CLAIMANT);

    expect(harness.store.businesses.get(submission.businessId as string)?.status).toBe('rejected');
  });

  it('still creates the listing on approval for a submission made before TASK-266', async () => {
    const harness = build();
    const { submission, verifyToken } = await harness.submissions.submit(add, CLAIMANT);
    await harness.submissions.verifyEmail(verifyToken as string);
    // As a row from before the change: no listing yet.
    harness.store.businesses.delete(submission.businessId as string);
    await harness.store.updateSubmission(submission.id, { businessId: null });

    const decided = await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    const created = harness.store.businesses.get(decided.businessId as string);
    expect(created).toMatchObject({ name: "Joe's Bakery", status: 'published' });
    expect(created?.ownerUserId).toBe(CLAIMANT);
  });

  it('never names another person’s unreviewed listing in a refusal; the reviewer sees the match', async () => {
    const harness = build();
    harness.store.duplicateRows = [
      {
        id: BUSINESS,
        name: "Joe's Bakery Ltd.",
        coordinates: SHOREDITCH,
        phone: null,
        status: 'pending',
      },
    ];

    const { submission } = await harness.submissions.submit(add, CLAIMANT);
    expect(submission.status).toBe('pending');
    expect(submission.duplicateOfId).toBe(BUSINESS);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Duplicate suggestions — `BIZ-2`, feature map §8's review queue
 * ---------------------------------------------------------------------------
 */

describe('duplicate suggestions for the console', () => {
  const add = {
    kind: 'add' as const,
    name: "Joe's Bakery",
    categoryIds: [RESTAURANT],
    address: { line1: '1 High Street', country: 'GB' },
    coordinates: SHOREDITCH,
    contactEmail: 'new@example.com',
  };

  /** A submission plus two listings the candidate query would return for it. */
  async function queued() {
    const harness = build();
    harness.store.put(businessRow({ id: BUSINESS, name: "Joe's Bakery", slug: 'joes-bakery' }));
    harness.store.put(businessRow({ id: OTHER_BUSINESS, name: 'The Bakery', slug: 'the-bakery' }));
    harness.store.duplicateRows = [
      // A name-only match: same name, no pin on the existing row. Reaches
      // review and never an automatic refusal, so the submission is queued.
      { id: BUSINESS, name: "Joe's Bakery", coordinates: null, phone: null },
      { id: OTHER_BUSINESS, name: 'The Bakery', coordinates: SHOREDITCH, phone: null },
    ];

    const { submission } = await harness.submissions.submit(add, CLAIMANT);
    return { harness, submission };
  }

  it('scores every candidate the query returned, including the ones that do not match', async () => {
    /*
     * The distinct one is the point. `check` drops it — it is deciding whether
     * to refuse — but a human approving this submission needs "we looked at
     * these two and only one is close", and an empty list that might mean
     * "nothing similar" or might mean "the query found nothing" is the one
     * shape a review screen must not have.
     */
    const { harness, submission } = await queued();

    const result = await harness.submissions.suggestionsFor(submission.id);

    expect(result.items).toHaveLength(2);
    expect(result.items.map((row) => row.verdict)).toEqual(['review', 'distinct']);
  });

  it('sorts strongest first', async () => {
    const { harness, submission } = await queued();

    const result = await harness.submissions.suggestionsFor(submission.id);

    expect(result.items[0]?.businessId).toBe(BUSINESS);
    expect(result.items[0]?.score).toBeGreaterThan(result.items[1]?.score ?? 1);
  });

  it('carries the three signals, not only the score', async () => {
    // "The names are identical and neither has a pin" is something an operator
    // can act on. "0.66" on its own is not.
    const { harness, submission } = await queued();

    const result = await harness.submissions.suggestionsFor(submission.id);

    expect(result.items[0]).toMatchObject({
      name: "Joe's Bakery",
      slug: 'joes-bakery',
      nameSimilarity: 1,
      distanceM: null,
      phoneMatches: false,
    });
  });

  it('marks the candidate the row recorded at intake, and reports it separately', async () => {
    /*
     * The list is recomputed at today's thresholds; `duplicate_of_id` was
     * written once, at the thresholds in force then. Showing both is what lets
     * somebody tell a rule change from a data change.
     */
    const { harness, submission } = await queued();

    const result = await harness.submissions.suggestionsFor(submission.id);

    expect(result.recordedDuplicateOfId).toBe(BUSINESS);
    expect(result.items.find((row) => row.recordedAtIntake)?.businessId).toBe(BUSINESS);
    expect(result.items.filter((row) => row.recordedAtIntake)).toHaveLength(1);
  });

  it('answers an empty list for a kind that already names a listing', async () => {
    // A claim, a transfer, a relocation: the listing is already there, so
    // "which listing is this a duplicate of" is a question with no content.
    const harness = build();
    seedUnclaimed(harness.store);
    const { submission } = await harness.submissions.submit(claim, CLAIMANT);

    const result = await harness.submissions.suggestionsFor(submission.id);

    expect(result.items).toEqual([]);
    expect(result.recordedDuplicateOfId).toBeNull();
  });

  it('drops a candidate whose listing has gone', async () => {
    // The candidate query and the listing read are two statements. A row that
    // vanished between them would otherwise be a dead link in a queue somebody
    // is deciding from.
    const { harness, submission } = await queued();
    harness.store.businesses.delete(OTHER_BUSINESS);

    const result = await harness.submissions.suggestionsFor(submission.id);

    expect(result.items.map((row) => row.businessId)).toEqual([BUSINESS]);
  });

  it('refuses a submission id that does not exist', async () => {
    const harness = build();

    await expect(harness.submissions.suggestionsFor(BUSINESS)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('the other five kinds', () => {
  it('renames on an approved name change', async () => {
    const harness = build();
    seedUnclaimed(harness.store);
    harness.store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));

    const { submission } = await harness.submissions.submit(
      { kind: 'name_change', businessId: BUSINESS, name: 'Joe & Daughters' },
      OWNER,
    );
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    const listing = harness.store.businesses.get(BUSINESS);
    expect(listing?.name).toBe('Joe & Daughters');
    // The slug follows the name, so the URL says what the business is called.
    expect(listing?.slug).toBe('joe-daughters');
  });

  it('moves ownership on a transfer, and takes the old grant away', async () => {
    const harness = build();
    harness.store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));
    await harness.rbac.grant({ userId: OWNER, role: 'business.owner', scopeId: BUSINESS });

    const { submission } = await harness.submissions.submit(
      { kind: 'transfer', businessId: BUSINESS, toUserId: CLAIMANT, statement: 'Sold the shop.' },
      OWNER,
    );
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    expect(harness.store.businesses.get(BUSINESS)?.ownerUserId).toBe(CLAIMANT);
    expect(harness.rbac.revoked).toHaveLength(1);
    expect(harness.rbac.grants.at(-1)).toEqual({
      userId: CLAIMANT,
      role: 'business.owner',
      scopeId: BUSINESS,
    });
  });

  it('unclaims on a relinquish', async () => {
    const harness = build();
    harness.store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));
    await harness.rbac.grant({ userId: OWNER, role: 'business.owner', scopeId: BUSINESS });

    const { submission } = await harness.submissions.submit(
      { kind: 'relinquish', businessId: BUSINESS, statement: 'Closing down.' },
      OWNER,
    );
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    const listing = harness.store.businesses.get(BUSINESS);
    expect(listing?.ownerUserId).toBeNull();
    expect(listing?.claimedAt).toBeNull();
    expect(harness.rbac.revoked).toHaveLength(1);
  });

  it('lets the administrator override the outcome a rebrand asked for', async () => {
    // Feature map §8's "new-listing vs existing decision". The business asked
    // to keep the listing; the administrator says it is a new one.
    const harness = build();
    harness.store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));
    harness.store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    const { submission } = await harness.submissions.submit(
      {
        kind: 'rebrand',
        businessId: BUSINESS,
        name: 'The Sourdough Room',
        preferredOutcome: 'update_existing',
        statement: 'New brand, same shop.',
      },
      OWNER,
    );

    const decided = await harness.submissions.decide(
      submission.id,
      { status: 'approved', outcome: 'new_listing' },
      ADMIN,
    );

    expect(decided.businessId).not.toBe(BUSINESS);
    expect(harness.store.businesses.get(decided.businessId as string)?.name).toBe(
      'The Sourdough Room',
    );
    // The old listing is closed permanently, not removed: somebody searching
    // for the former name has to be able to find out what happened.
    expect(
      [...harness.store.closures.values()].filter(
        (row) => row.businessId === BUSINESS && row.kind === 'permanent',
      ),
    ).toHaveLength(1);
    expect(harness.store.businesses.get(BUSINESS)?.status).toBe('published');
  });

  it('updates the address in place on a relocation the administrator keeps', async () => {
    const harness = build();
    harness.store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));

    const { submission } = await harness.submissions.submit(
      {
        kind: 'relocation',
        businessId: BUSINESS,
        address: { line1: '9 New Road', country: 'GB' },
        coordinates: SHOREDITCH,
        preferredOutcome: 'update_existing',
        statement: 'Moved two streets over.',
      },
      OWNER,
    );
    const decided = await harness.submissions.decide(
      submission.id,
      { status: 'approved', outcome: 'update_existing' },
      ADMIN,
    );

    expect(decided.businessId).toBe(BUSINESS);
    expect(harness.store.businesses.get(BUSINESS)?.address).toMatchObject({
      line1: '9 New Road',
    });
    expect(harness.store.pins.get(BUSINESS)).toEqual(SHOREDITCH);
  });
});

describe('withdrawal', () => {
  it('lets the submitter withdraw their own undecided request', async () => {
    const harness = build();
    seedUnclaimed(harness.store);
    const { submission } = await harness.submissions.submit(claim, CLAIMANT);

    const withdrawn = await harness.submissions.withdraw(submission.id, CLAIMANT);
    expect(withdrawn.status).toBe('withdrawn');
    // A withdrawal is not a decision, so nothing pretends one was made.
    expect(withdrawn.decidedAt).toBeNull();
    expect(withdrawn.verifyTokenHash).toBeNull();
  });

  it('refuses to withdraw somebody else’s', async () => {
    const harness = build();
    seedUnclaimed(harness.store);
    const { submission } = await harness.submissions.submit(claim, CLAIMANT);

    await expect(harness.submissions.withdraw(submission.id, OWNER)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

/**
 * TASK-254 · `BIZ-2`. A merchant proved their address at sign-up, typed it
 * again as the business contact, was mailed a second link, and the approval
 * pressed before they clicked it was refused. Neither may happen again.
 */
describe('no second proof, and no wasted approval', () => {
  const add = {
    kind: 'add' as const,
    name: 'Casa Lumbre Kitchen',
    categoryIds: [RESTAURANT],
    address: { line1: '600 Guerrero St', country: 'GB' },
    coordinates: SHOREDITCH,
    contactEmail: 'owner@casalumbre.example',
  };

  it('takes the account’s own verified address as proof, and mails nothing', async () => {
    const harness = build();
    harness.accounts.verified.set(CLAIMANT, 'Owner@CasaLumbre.example');

    const { submission, verifyToken } = await harness.submissions.submit(add, CLAIMANT);

    expect(submission.emailVerifiedAt).not.toBeNull();
    expect(submission.verifyTokenHash).toBeNull();
    expect(verifyToken).toBeUndefined();
    expect(harness.notifications.triggers).toEqual([]);

    // And Approve then publishes at once.
    const decided = await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);
    expect(decided.status).toBe('approved');
    expect(decided.businessId).not.toBeNull();
  });

  it('still mails one link for an address the account never proved', async () => {
    const harness = build();
    harness.accounts.verified.set(CLAIMANT, 'someone-else@example.com');

    const { submission, verifyToken } = await harness.submissions.submit(add, CLAIMANT);

    expect(submission.emailVerifiedAt).toBeNull();
    expect(verifyToken).toBeDefined();
    expect(harness.notifications.triggers.map((entry) => entry.templateKey)).toEqual([
      'business.submission_verify',
    ]);
  });

  it('sends the link rather than failing the submission when the account cannot be read', async () => {
    const harness = build();
    harness.accounts.verified.set(CLAIMANT, add.contactEmail);
    harness.accounts.failing = true;

    const { submission, verifyToken } = await harness.submissions.submit(add, CLAIMANT);

    expect(submission.status).toBe('pending');
    expect(submission.emailVerifiedAt).toBeNull();
    expect(verifyToken).toBeDefined();
  });

  it('publishes a held approval the moment the link is opened', async () => {
    const harness = build();
    const { submission, verifyToken } = await harness.submissions.submit(add, CLAIMANT);

    const held = await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);
    expect(held.status).toBe('pending');
    // TASK-266: the listing exists from intake, and stays hidden while held.
    expect(harness.store.businesses.get(held.businessId as string)?.status).toBe('pending');
    // The link the merchant holds still works, so no second email.
    expect(harness.notifications.triggers).toHaveLength(1);

    const decided = await harness.submissions.verifyEmail(verifyToken as string);
    expect(decided.status).toBe('approved');
    expect(decided.decidedBy).toBe(ADMIN);
    expect(decided.businessId).not.toBeNull();
    expect(harness.store.businesses.get(decided.businessId as string)?.ownerUserId).toBe(CLAIMANT);
  });

  it('re-issues an expired link when it holds an approval, so the merchant has one that works', async () => {
    const harness = build();
    const { submission } = await harness.submissions.submit(add, CLAIMANT);
    await harness.store.updateSubmission(submission.id, {
      verifyExpiresAt: new Date(Date.now() - 1000),
    });

    const held = await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    expect(held.status).toBe('pending');
    expect(held.approvalHeldAt).not.toBeNull();
    expect(held.verifyExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect(harness.notifications.triggers.map((entry) => entry.templateKey)).toEqual([
      'business.submission_verify',
      'business.submission_verify',
    ]);
  });

  it('applies a held approval at once when the address was proven while it was being written', async () => {
    const harness = build();
    const { submission } = await harness.submissions.submit(add, CLAIMANT);
    // The link opened between the decision's read and its write.
    const original = harness.store.updateSubmission.bind(harness.store);
    harness.store.updateSubmission = async (id, patch) =>
      original(id, 'approvalHeldAt' in patch ? { ...patch, emailVerifiedAt: new Date() } : patch);

    const decided = await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    expect(decided.status).toBe('approved');
    expect(decided.businessId).not.toBeNull();
  });

  it('drops a held approval that can no longer apply, and leaves the row for a person', async () => {
    const harness = build();
    seedUnclaimed(harness.store);
    const { submission, verifyToken } = await harness.submissions.submit(claim, CLAIMANT);
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);
    // Somebody else claimed the listing in the meantime.
    harness.store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER }));

    const row = await harness.submissions.verifyEmail(verifyToken as string);

    expect(row.status).toBe('pending');
    expect(row.emailVerifiedAt).not.toBeNull();
    expect(row.approvalHeldAt).toBeNull();
    expect(harness.store.businesses.get(BUSINESS)?.ownerUserId).toBe(OWNER);
  });

  it('lets a later rejection replace a held approval', async () => {
    const harness = build();
    const { submission, verifyToken } = await harness.submissions.submit(add, CLAIMANT);
    await harness.submissions.decide(submission.id, { status: 'approved' }, ADMIN);

    const rejected = await harness.submissions.decide(
      submission.id,
      { status: 'rejected', note: 'Not a real address' },
      ADMIN,
    );
    expect(rejected.status).toBe('rejected');
    expect(rejected.approvalHeldAt).toBeNull();

    // Opening the link afterwards publishes nothing.
    const after = await harness.submissions.verifyEmail(verifyToken as string);
    expect(after.status).toBe('rejected');
    // TASK-266: the intake listing is `rejected`, never published.
    expect(harness.store.businesses.get(after.businessId as string)?.status).toBe('rejected');
  });
});
