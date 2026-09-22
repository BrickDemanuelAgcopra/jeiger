/**
 * Working a case — `TS-1`, feature map §31 row 2 (P25 · TASK-025).
 *
 * The queue, the assignment, the tiered review and the decision. Two properties
 * are asserted here that no other file can:
 *
 * - **A case on somebody else's desk is a 404, not a 403.** Telling a Review
 *   Moderator that case `…c3f1` exists and sits in the Trust & Safety queue is
 *   a disclosure, and it is the only thing they would learn from the
 *   difference.
 * - **Deciding is one transaction.** The status change, the action, the audit
 *   row and the reporters' rows all move together — the window in which a case
 *   is `actioned` with no action is precisely the row an auditor would ask
 *   about.
 */

import { describe, expect, it } from 'vitest';

import { CaseService } from '../../../src/modules/trust/cases/case.service.js';
import { EnforcementService } from '../../../src/modules/trust/enforcement/enforcement.service.js';
import { RestrictionService } from '../../../src/modules/trust/enforcement/restriction.service.js';
import {
  CAROL,
  FakeAudit,
  FakeCaseStore,
  FakeNotifications,
  FakeReportStore,
  FakeRestrictionStore,
  FakeTrustEvents,
  MODERATOR,
  caseRow,
  fakeConfig,
  fakeDataSource,
  fakeRbac,
} from './support/trust-fakes.js';

function build(options: { role?: string; config?: Record<string, unknown> } = {}) {
  const cases = new FakeCaseStore();
  const reports = new FakeReportStore();
  const restrictions = new RestrictionService(new FakeRestrictionStore() as never);
  const audit = new FakeAudit();
  const rbac = fakeRbac();
  const events = new FakeTrustEvents();
  const config = fakeConfig(options.config ?? {});

  if (options.role !== undefined) rbac.grantRole(MODERATOR, options.role);

  const enforcement = new EnforcementService(
    cases as never,
    restrictions,
    audit as never,
    rbac as never,
    events as never,
    config,
    new FakeNotifications() as never,
  );

  const service = new CaseService(
    fakeDataSource(),
    cases as never,
    reports as never,
    enforcement,
    rbac as never,
    audit as never,
    config,
    // P85b: a decision is also feedback on the detector that opened the case.
    // A fake, because this suite is about the case machine and not about it.
    { fromCaseDecision: async () => undefined } as never,
  );

  return { service, cases, reports, audit, rbac, events, enforcement };
}

describe('the queue', () => {
  it('shows only the desks this operator may work', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    cases.seed(caseRow({ id: 'a', queue: 'content' }));
    cases.seed(caseRow({ id: 'b', queue: 'reviews', entityType: 'review' }));
    cases.seed(caseRow({ id: 'c', queue: 'trust_safety', entityType: 'user' }));

    expect(await service.queuesFor(MODERATOR)).toEqual(['content']);

    const { items } = await service.list(MODERATOR, { limit: 25, offset: 0 });
    expect(items.map((row) => row.id)).toEqual(['a']);
  });

  it('answers an empty page rather than a 403 for a queue the caller cannot work', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    cases.seed(caseRow({ id: 'c', queue: 'trust_safety', entityType: 'user' }));

    // Refusing would tell them that a queue they cannot work exists and has
    // items in it.
    const { items, total } = await service.list(MODERATOR, {
      queue: 'trust_safety',
      limit: 25,
      offset: 0,
    });
    expect(items).toEqual([]);
    expect(total).toBe(0);
  });

  it('is empty, not an error, for somebody who may work nothing', async () => {
    const { service, cases } = build();
    cases.seed(caseRow());

    expect(await service.queuesFor(MODERATOR)).toEqual([]);
    expect((await service.list(MODERATOR, { limit: 25, offset: 0 })).items).toEqual([]);
  });

  it('hides decided cases unless they are asked for', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    cases.seed(caseRow({ id: 'open', queue: 'content' }));
    cases.seed(caseRow({ id: 'done', queue: 'content', status: 'actioned' }));

    expect(
      (await service.list(MODERATOR, { limit: 25, offset: 0 })).items.map((r) => r.id),
    ).toEqual(['open']);
    expect(
      (await service.list(MODERATOR, { includeClosed: true, limit: 25, offset: 0 })).items.length,
    ).toBe(2);
  });
});

describe('reaching one case', () => {
  it('is a 404 when it is on another desk', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user' }));

    await expect(service.detail(MODERATOR, row.id)).rejects.toThrow(/No such case/u);
  });

  it('is the same 404 for an id that was never real', async () => {
    const { service } = build({ role: 'content_moderator' });

    await expect(service.detail(MODERATOR, 'nope')).rejects.toThrow(/No such case/u);
  });
});

describe('assignment', () => {
  it('takes a case into review and hands it back to the queue', async () => {
    const { service, cases, audit } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'content' }));

    await service.assign(MODERATOR, row.id, MODERATOR);
    expect(row.status).toBe('in_review');
    expect(row.assigneeId).toBe(MODERATOR);

    await service.assign(MODERATOR, row.id, null);
    expect(row.status).toBe('open');
    expect(row.assigneeId).toBeNull();

    expect(audit.actions()).toEqual(['trust.case.assign', 'trust.case.assign']);
  });

  it('refuses to assign a decided case', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'content', status: 'actioned' }));

    await expect(service.assign(MODERATOR, row.id, MODERATOR)).rejects.toThrow(
      /cannot become in_review/u,
    );
  });
});

describe('tiered review', () => {
  it('raises the tier and returns the case to its queue', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(
      caseRow({ queue: 'content', assigneeId: MODERATOR, status: 'in_review' }),
    );

    await service.escalate(MODERATOR, row.id, 'Needs a second opinion.');

    expect(row.tier).toBe(2);
    expect(row.status).toBe('escalated');
    // "Tiered review" means it goes back to a queue, not that the same person
    // keeps it and calls it senior.
    expect(row.assigneeId).toBeNull();
  });

  it('records the escalation reason as a note', async () => {
    const { service, cases } = build({ role: 'content_moderator' });
    const row = cases.seed(caseRow({ queue: 'content' }));

    await service.escalate(MODERATOR, row.id, 'Needs a second opinion.');

    expect(row.notes.map((note) => note.body)).toEqual(['Needs a second opinion.']);
  });

  it('refuses to escalate past `trust.case_max_tier`', async () => {
    const { service, cases } = build({
      role: 'content_moderator',
      config: { 'trust.case_max_tier': 2 },
    });
    const row = cases.seed(caseRow({ queue: 'content', tier: 2 }));

    // A case that can always be escalated is a case that is never decided.
    await expect(service.escalate(MODERATOR, row.id, 'Higher still.')).rejects.toThrow(
      /already at the top tier/u,
    );
  });
});

describe('deciding', () => {
  it('actions the case, closes the reporters’ rows and records the audit row', async () => {
    const { service, cases, reports, audit } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user', entityId: CAROL }));
    await reports.file({
      caseId: row.id,
      reporterId: 'reporter',
      entityType: 'user',
      entityId: CAROL,
      reason: 'harassment',
      note: null,
    });

    await service.decide(MODERATOR, row.id, {
      action: 'suspend_user',
      reason: 'Harassment, repeated.',
    });

    expect(row.status).toBe('actioned');
    expect(row.resolvedAt).toBeInstanceOf(Date);
    expect(row.actionsJson).toHaveLength(1);
    expect(reports.rows[0]?.state).toBe('actioned');
    expect(audit.actions()).toContain('trust.action.suspend_user');
  });

  it('dismisses on ignore, and the reporters see that', async () => {
    const { service, cases, reports } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user', entityId: CAROL }));
    await reports.file({
      caseId: row.id,
      reporterId: 'reporter',
      entityType: 'user',
      entityId: CAROL,
      reason: 'harassment',
      note: null,
    });

    await service.decide(MODERATOR, row.id, { action: 'ignore', reason: 'Looked; it is fine.' });

    // The action decides the closing status, so a ban cannot be filed under
    // "dismissed" and §34 counts the columns apart.
    expect(row.status).toBe('dismissed');
    expect(reports.rows[0]?.state).toBe('dismissed');
  });

  it('publishes the delegated action after the commit', async () => {
    const { service, cases, events } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user', entityId: CAROL }));

    await service.decide(MODERATOR, row.id, { action: 'ban_user', reason: 'Repeated scams.' });

    expect(events.published).toHaveLength(1);
    expect(row.actionsJson[0]?.delivered).toBe(true);
  });

  it('refuses to decide a case already decided', async () => {
    const { service, cases } = build({ role: 'trust_safety' });
    const row = cases.seed(
      caseRow({ queue: 'trust_safety', entityType: 'user', status: 'actioned' }),
    );

    await expect(
      service.decide(MODERATOR, row.id, { action: 'warn', reason: 'Once more.' }),
    ).rejects.toThrow(/cannot become actioned/u);
  });

  it('lets a moderator act without closing, and refuses once it is closed', async () => {
    const { service, cases } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user', entityId: CAROL }));

    await service.act(MODERATOR, row.id, { action: 'warn', reason: 'Please read the rules.' });
    expect(row.status).toBe('open');
    expect(row.actionsJson).toHaveLength(1);

    await service.decide(MODERATOR, row.id, { action: 'ignore', reason: 'Watched; nothing more.' });
    await expect(
      service.act(MODERATOR, row.id, { action: 'warn', reason: 'Again.' }),
    ).rejects.toThrow(/closed/u);
  });
});

describe('reopening', () => {
  it('moves a decided case to reopened, clears the resolution and reopens the reports', async () => {
    const { service, cases, reports } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user', entityId: CAROL }));
    await reports.file({
      caseId: row.id,
      reporterId: 'reporter',
      entityType: 'user',
      entityId: CAROL,
      reason: 'harassment',
      note: null,
    });
    await service.decide(MODERATOR, row.id, { action: 'ignore', reason: 'Nothing to do.' });

    await service.reopen(MODERATOR, row.id, 'New evidence arrived from the reporter.');

    // Not `open`: "this was decided once already" is what the next moderator
    // most needs to know.
    expect(row.status).toBe('reopened');
    expect(row.resolvedAt).toBeNull();
    expect(row.assigneeId).toBeNull();
    expect(reports.rows[0]?.state).toBe('open');
  });

  it('refuses to reopen a case that is not closed', async () => {
    const { service, cases } = build({ role: 'trust_safety' });
    const row = cases.seed(caseRow({ queue: 'trust_safety', entityType: 'user' }));

    await expect(service.reopen(MODERATOR, row.id, 'Because.')).rejects.toThrow(
      /cannot become reopened/u,
    );
  });
});
