/**
 * The enforcement ladder and moderator role separation — `TS-2`, feature map
 * §31 row 3 and §38 (P25 · TASK-025).
 *
 * Two of TASK-025's four acceptance criteria live here:
 *
 * - the second half of **"report → case → action → audit chain"**: every action
 *   writes `cases.actions_json` *and* an `admin_audit` row, and the audit row
 *   joins the caller's transaction — which is the property that makes the two
 *   unable to disagree;
 * - **"moderator role separation"**, as behaviour rather than as a catalogue
 *   assertion (`packages/contracts/test/trust.test.ts` covers the catalogue).
 *   The roles are seeded from `roleDefinition(...)`, so these tests assert
 *   against the grants feature map §38 actually describes.
 */

import { describe, expect, it } from 'vitest';

import { EnforcementService } from '../../../src/modules/trust/enforcement/enforcement.service.js';
import { RestrictionService } from '../../../src/modules/trust/enforcement/restriction.service.js';
import {
  BOB,
  CAROL,
  FakeAudit,
  FakeCaseStore,
  FakeNotifications,
  FakeRestrictionStore,
  FakeTrustEvents,
  MODERATOR,
  PHOTO,
  caseRow,
  fakeConfig,
  fakeRbac,
} from './support/trust-fakes.js';

function build(options: { role?: string; config?: Record<string, unknown> } = {}) {
  const cases = new FakeCaseStore();
  const restrictionStore = new FakeRestrictionStore();
  const restrictions = new RestrictionService(restrictionStore as never);
  const audit = new FakeAudit();
  const rbac = fakeRbac();
  const events = new FakeTrustEvents();
  const notifications = new FakeNotifications();

  if (options.role !== undefined) rbac.grantRole(MODERATOR, options.role);

  const service = new EnforcementService(
    cases as never,
    restrictions,
    audit as never,
    rbac as never,
    events as never,
    fakeConfig(options.config ?? {}),
    notifications as never,
  );

  return { service, cases, restrictionStore, restrictions, audit, rbac, events, notifications };
}

/** The manager `CaseService` would pass. Its presence is what the audit asserts on. */
const MANAGER = {} as never;

describe('the action → audit chain', () => {
  it('writes the case action and an admin_audit row, in the caller’s transaction', async () => {
    const { service, cases, audit } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow());

    await service.apply(
      MODERATOR,
      row,
      { action: 'warn', reason: 'Please read the rules.' },
      MANAGER,
    );

    expect(row.actionsJson).toHaveLength(1);
    expect(row.actionsJson[0]).toMatchObject({
      action: 'warn',
      actorId: MODERATOR,
      reason: 'Please read the rules.',
      // Not delegated, so it is carried out here and delivered by definition.
      delivered: true,
    });

    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      actorId: MODERATOR,
      action: 'trust.action.warn',
      entityType: 'case',
      entityId: row.id,
      // The property that matters: it commits with the change it describes.
      inTransaction: true,
    });
  });

  it('puts the reason on the audit row, not only in a log line', async () => {
    const { service, cases, audit } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow());

    await service.apply(MODERATOR, row, { action: 'warn', reason: 'Third strike.' }, MANAGER);

    // `admin_audit` is append-only and is what an appeal is reviewed from.
    expect(audit.rows[0]?.after).toMatchObject({ reason: 'Third strike.' });
  });
});

describe('delegated actions', () => {
  it('records suspend as not delivered until the event reaches the bus', async () => {
    const { service, cases, events } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    const { record } = await service.apply(
      MODERATOR,
      row,
      { action: 'suspend_user', reason: 'Harassment, repeated.' },
      MANAGER,
    );

    // Inside the transaction it cannot be known, so it is recorded false.
    expect(record.delivered).toBe(false);
    expect(row.actionsJson[0]?.delivered).toBe(false);

    await service.announce(row, [record]);

    expect(events.published).toHaveLength(1);
    expect(events.published[0]).toMatchObject({
      action: 'suspend_user',
      targetType: 'user',
      targetId: CAROL,
      actorId: MODERATOR,
    });
    expect(row.actionsJson[0]?.delivered).toBe(true);
  });

  it('publishes remove_content, so the module owning the comment or discussion takes it down (P50)', async () => {
    const { service, cases, events } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'comment', queue: 'content' }));

    const { record } = await service.apply(
      MODERATOR,
      row,
      { action: 'remove_content', reason: 'Hate speech.' },
      MANAGER,
    );
    expect(record.delivered).toBe(false);

    await service.announce(row, [record]);

    expect(events.published).toEqual([
      expect.objectContaining({
        action: 'remove_content',
        targetType: 'comment',
        targetId: row.entityId,
        reason: 'Hate speech.',
      }),
    ]);
    expect(row.actionsJson[0]?.delivered).toBe(true);
  });

  it('leaves it false when the bus is unreachable, so the console can say so', async () => {
    const { service, cases, events } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));
    events.deliver = false;

    const { record } = await service.apply(
      MODERATOR,
      row,
      { action: 'ban_user', reason: 'Repeated scam attempts.' },
      MANAGER,
    );
    await service.announce(row, [record]);

    /*
     * A moderator looking at the case sees "ban — not delivered" rather than
     * believing the account is banned. That is the whole reason the field
     * exists, and the whole reason the publish is outside the transaction.
     */
    expect(row.actionsJson[0]?.delivered).toBe(false);
  });

  it('publishes nothing for an action this module carries out itself', async () => {
    const { service, cases, events } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    const { record } = await service.apply(
      MODERATOR,
      row,
      { action: 'restrict_messaging', reason: 'Unsolicited messages.' },
      MANAGER,
    );
    await service.announce(row, [record]);

    expect(events.published).toHaveLength(0);
  });
});

describe('restrictions', () => {
  it('writes a live row in the same transaction as the action', async () => {
    const { service, cases, restrictionStore } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    await service.apply(
      MODERATOR,
      row,
      { action: 'restrict_event_creation', reason: 'Spam events.' },
      MANAGER,
    );

    expect(restrictionStore.rows).toHaveLength(1);
    expect(restrictionStore.rows[0]).toMatchObject({
      userId: CAROL,
      kind: 'event_creation',
      caseId: row.id,
      imposedBy: MODERATOR,
    });
  });

  it('is indefinite by default, because an expiry nobody typed is a decision nobody made', async () => {
    const { service, cases, restrictionStore } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    await service.apply(
      MODERATOR,
      row,
      { action: 'restrict_messaging', reason: 'Harassment.' },
      MANAGER,
    );

    // `trust.restriction_default_days` defaults to null.
    expect(restrictionStore.rows[0]?.expiresAt).toBeNull();
  });

  it('takes a duration from the moderator, and from the config row when they name none', async () => {
    const explicit = build({ role: 'trust_safety' });
    const row = explicit.cases.seed(
      caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }),
    );
    await explicit.service.apply(
      MODERATOR,
      row,
      { action: 'restrict_messaging', reason: 'Harassment.', durationDays: 7 },
      MANAGER,
    );
    expect(explicit.restrictionStore.rows[0]?.expiresAt).toBeInstanceOf(Date);

    const configured = build({
      role: 'trust_safety',
      config: { 'trust.restriction_default_days': 30 },
    });
    const other = configured.cases.seed(
      caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }),
    );
    await configured.service.apply(
      MODERATOR,
      other,
      { action: 'restrict_messaging', reason: 'Harassment.' },
      MANAGER,
    );
    expect(configured.restrictionStore.rows[0]?.expiresAt).toBeInstanceOf(Date);
  });

  it('refuses to restrict anything that is not an account', async () => {
    const { service, cases } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow());

    await expect(
      service.apply(MODERATOR, row, { action: 'restrict_messaging', reason: 'Spam.' }, MANAGER),
    ).rejects.toThrow(/only be placed on an account/u);
  });

  it('extends rather than stacking, and never shortens an indefinite one', async () => {
    const { service, cases, restrictionStore } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    await service.apply(
      MODERATOR,
      row,
      { action: 'restrict_messaging', reason: 'Harassment.' },
      MANAGER,
    );
    await service.apply(
      MODERATOR,
      row,
      { action: 'restrict_messaging', reason: 'Again.', durationDays: 7 },
      MANAGER,
    );

    expect(restrictionStore.rows).toHaveLength(1);
    // A moderator adding a week to an indefinite restriction must not turn it
    // into a week.
    expect(restrictionStore.rows[0]?.expiresAt).toBeNull();
  });
});

describe('moderator role separation', () => {
  it('lets a Content Moderator warn and remove on the content desk', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'content' }));

    await expect(
      service.apply(MODERATOR, row, { action: 'warn', reason: 'Off topic.' }, MANAGER),
    ).resolves.toBeDefined();
    await expect(
      service.apply(MODERATOR, row, { action: 'remove_content', reason: 'Nudity.' }, MANAGER),
    ).resolves.toBeDefined();
  });

  it('refuses a Content Moderator a case on the reviews desk', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'reviews', entityType: 'review' }));

    // `CASE_QUEUE_PERMISSION.reviews` is `permission.review.moderate`, which
    // this role does not hold.
    await expect(
      service.apply(MODERATOR, row, { action: 'warn', reason: 'Off topic.' }, MANAGER),
    ).rejects.toThrow(/not on your desk/u);
  });

  it('refuses a Content Moderator a ban on their own desk', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'content' }));

    await expect(
      service.apply(MODERATOR, row, { action: 'ban_user', reason: 'Enough.' }, MANAGER),
    ).rejects.toThrow(/permission\.user\.ban/u);
  });

  it('refuses a Review Moderator the content desk', async () => {
    const { service, cases } = build({ role: 'review_moderator' });
    const row = cases.seed(caseRow({ queue: 'content' }));

    await expect(
      service.apply(MODERATOR, row, { action: 'warn', reason: 'Off topic.' }, MANAGER),
    ).rejects.toThrow(/not on your desk/u);
  });

  it('lets Trust & Safety suspend and ban, and not revoke a badge', async () => {
    const { service, cases } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    await expect(
      service.apply(MODERATOR, row, { action: 'suspend_user', reason: 'Harassment.' }, MANAGER),
    ).resolves.toBeDefined();
    await expect(
      service.apply(MODERATOR, row, { action: 'ban_user', reason: 'Harassment.' }, MANAGER),
    ).resolves.toBeDefined();

    /*
     * The hand-off `ENFORCEMENT_PERMISSION` documents, asserted rather than
     * left to be discovered: `permission.badge.manage` is Community Manager's,
     * because a recognition is awarded rather than enforced. PRD §12 records
     * the question.
     */
    await expect(
      service.apply(
        MODERATOR,
        row,
        { action: 'revoke_badges', reason: 'Under investigation.' },
        MANAGER,
      ),
    ).rejects.toThrow(/permission\.badge\.manage/u);
  });

  it('offers a moderator only the actions they can actually take', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'content' }));

    const allowed = await service.allowedActions(MODERATOR, row);

    // A console that showed thirteen buttons and refused four would turn the
    // hand-off into something a moderator discovers rather than sees.
    expect([...allowed].toSorted()).toEqual(['ignore', 'remove_content', 'warn']);
  });

  it('offers nothing at all for a desk the operator cannot work', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user' }));

    expect(await service.allowedActions(MODERATOR, row)).toEqual([]);
  });

  it('refuses everything to an operator holding no role at all', async () => {
    const { service, cases } = build();
    const row = cases.seed(caseRow());

    await expect(
      service.apply(BOB, row, { action: 'warn', reason: 'Off topic.' }, MANAGER),
    ).rejects.toThrow(/not on your desk/u);
  });
});

describe('notifying the subject', () => {
  it('fires the catalogued moderation-result template', async () => {
    const { service, cases, notifications } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    const { record } = await service.apply(
      MODERATOR,
      row,
      { action: 'warn', reason: 'Please read the rules.' },
      MANAGER,
    );
    await service.notifySubject(row, record, CAROL);

    // `reviews_content.moderation_result` — feature map §32's "moderation
    // result", catalogued by P09 and still a placeholder, so this produces an
    // answerable `notification_log` refusal rather than an email.
    expect(notifications.triggered).toHaveLength(1);
    expect(notifications.triggered[0]?.templateKey).toBe('reviews_content.moderation_result');
  });

  it('says nothing when the subject is not an account', async () => {
    const { service, cases, notifications } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow());

    const { record } = await service.apply(
      MODERATOR,
      row,
      { action: 'warn', reason: 'Off topic.' },
      MANAGER,
    );
    await service.notifySubject(row, record, null);

    expect(notifications.triggered).toHaveLength(0);
  });

  it('never fails the enforcement because a notification failed', async () => {
    const { service, cases, notifications } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));
    notifications.trigger = async () => {
      throw new Error('smtp pool exhausted');
    };

    const { record } = await service.apply(
      MODERATOR,
      row,
      { action: 'warn', reason: 'Please read the rules.' },
      MANAGER,
    );

    // The decision is committed; refusing to record a ban because an SMTP pool
    // was busy would be the tail wagging the dog.
    await expect(service.notifySubject(row, record, CAROL)).resolves.toBeUndefined();
  });
});

describe('what closes a case', () => {
  it('dismisses only on ignore', async () => {
    const { service, cases } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user', entityId: PHOTO }));

    expect(
      (
        await service.apply(
          MODERATOR,
          row,
          { action: 'ignore', reason: 'Looked; it is fine.' },
          MANAGER,
        )
      ).dismisses,
    ).toBe(true);
    expect(
      (
        await service.apply(
          MODERATOR,
          row,
          { action: 'warn', reason: 'Please read the rules.' },
          MANAGER,
        )
      ).dismisses,
    ).toBe(false);
  });
});
