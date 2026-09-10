/**
 * The appeal loop — `TS-1`, feature map §31 row 2 (P25 · TASK-025).
 *
 * TASK-025's third acceptance criterion, **"appeal state machine"**. The machine
 * itself — every allowed pair and every forbidden one — is enumerated in
 * `packages/contracts/test/trust.test.ts`, where it is a pure table. What this
 * file asserts is the three things a table cannot say and the one thing an
 * overturned appeal has to do:
 *
 * 1. only the *subject* may appeal, and only a *decided* case;
 * 2. only inside `trust.appeal_window_days`, measured from `resolved_at`;
 * 3. only `trust.appeal_max_per_case` times, withdrawn attempts included;
 * 4. an overturned appeal lifts the restrictions the case imposed and reopens
 *    it — and does **not** un-ban anybody, because that is a moderator's
 *    decision rather than a state machine's.
 */

import { describe, expect, it } from 'vitest';

import { AppealService } from '../../../src/modules/trust/appeals/appeal.service.js';
import { RestrictionService } from '../../../src/modules/trust/enforcement/restriction.service.js';
import {
  BOB,
  CAROL,
  FakeAudit,
  FakeCaseStore,
  FakeRestrictionStore,
  MODERATOR,
  caseRow,
  fakeConfig,
  fakeDataSource,
} from './support/trust-fakes.js';

const DAY = 24 * 60 * 60 * 1000;

function build(config: Record<string, unknown> = {}) {
  const cases = new FakeCaseStore();
  const restrictionStore = new FakeRestrictionStore();
  const restrictions = new RestrictionService(restrictionStore as never);
  const audit = new FakeAudit();
  const service = new AppealService(
    fakeDataSource(),
    cases as never,
    restrictions,
    audit as never,
    fakeConfig(config),
  );
  return { service, cases, restrictionStore, audit };
}

/** A case about CAROL that was decided `agoDays` ago. */
function decided(cases: FakeCaseStore, agoDays = 1) {
  return cases.seed(
    caseRow({
      entityType: 'user',
      entityId: CAROL,
      queue: 'trust_safety',
      status: 'actioned',
      resolvedAt: new Date(Date.now() - agoDays * DAY),
    }),
  );
}

describe('who may appeal', () => {
  it('lets the subject of the case appeal it', async () => {
    const { service, cases, audit } = build();
    const row = decided(cases);

    await service.request(CAROL, row.id, 'I was quoting somebody, not saying it.');

    expect(row.appealStatus).toBe('requested');
    expect(row.appealCount).toBe(1);
    expect(row.appealedAt).toBeInstanceOf(Date);
    // Audited with the subject as the actor — the one change to a case a person
    // outside the admin surface can make.
    expect(audit.rows[0]).toMatchObject({ actorId: CAROL, action: 'trust.appeal.request' });
  });

  it('is a 404 for anybody else, including the reporter', async () => {
    const { service, cases } = build();
    const row = decided(cases);

    // A reporter whose report was dismissed was not sanctioned; letting them
    // appeal would make the appeals queue a second reporting queue.
    await expect(service.request(BOB, row.id, 'I disagree with the outcome.')).rejects.toThrow(
      /No such case/u,
    );
  });

  it('is a 404 for a case that is not about an account at all', async () => {
    const { service, cases } = build();
    const row = cases.seed(caseRow({ status: 'actioned', resolvedAt: new Date() }));

    // A case about a photo is appealed by nobody today — appealing a removed
    // photo needs the owning module to say who owns it. PRD §12.
    await expect(service.request(CAROL, row.id, 'That was my photo.')).rejects.toThrow(
      /No such case/u,
    );
  });
});

describe('when an appeal may be filed', () => {
  it('refuses a case that has not been decided', async () => {
    const { service, cases } = build();
    const row = cases.seed(caseRow({ entityType: 'user', entityId: CAROL, queue: 'trust_safety' }));

    await expect(service.request(CAROL, row.id, 'Nothing has happened yet.')).rejects.toThrow(
      /not been decided/u,
    );
  });

  it('refuses one filed after `trust.appeal_window_days`', async () => {
    const { service, cases } = build({ 'trust.appeal_window_days': 30 });
    const row = decided(cases, 31);

    await expect(service.request(CAROL, row.id, 'I only just saw this.')).rejects.toThrow(
      /Appeals close 30 days/u,
    );
  });

  it('accepts one filed on the last day of the window', async () => {
    const { service, cases } = build({ 'trust.appeal_window_days': 30 });
    const row = decided(cases, 29);

    await expect(service.request(CAROL, row.id, 'I only just saw this.')).resolves.toBeDefined();
  });

  it('refuses a second appeal, and a withdrawal does not buy another', async () => {
    const { service, cases } = build({ 'trust.appeal_max_per_case': 1 });
    const row = decided(cases);

    await service.request(CAROL, row.id, 'The first time round.');
    await service.withdraw(CAROL, row.id);
    expect(row.appealStatus).toBe('withdrawn');
    expect(row.appealCount).toBe(1);

    // Withdrawing is declining to use an appeal now, not getting another one.
    await expect(service.request(CAROL, row.id, 'Actually, I do want to.')).rejects.toThrow(
      /already been appealed/u,
    );
  });

  it('lets a second appeal through when the ceiling allows it', async () => {
    const { service, cases } = build({ 'trust.appeal_max_per_case': 2 });
    const row = decided(cases);

    await service.request(CAROL, row.id, 'The first time round.');
    await service.withdraw(CAROL, row.id);

    await expect(service.request(CAROL, row.id, 'Actually, I do want to.')).resolves.toBeDefined();
    expect(row.appealCount).toBe(2);
  });
});

describe('reviewing an appeal', () => {
  it('runs the whole path: requested → under review → upheld', async () => {
    const { service, cases, audit } = build();
    const row = decided(cases);

    await service.request(CAROL, row.id, 'I was quoting somebody.');
    await service.review(MODERATOR, row.id);
    expect(row.appealStatus).toBe('under_review');

    await service.decide(MODERATOR, row.id, 'upheld', 'The original decision stands.');

    // `upheld` means the *case's* decision stands — the reading every appeals
    // process uses, and the case is left exactly as it was.
    expect(row.appealStatus).toBe('upheld');
    expect(row.status).toBe('actioned');
    expect(audit.actions()).toEqual([
      'trust.appeal.request',
      'trust.appeal.review',
      'trust.appeal.upheld',
    ]);
  });

  it('refuses a decision that skips review', async () => {
    const { service, cases } = build();
    const row = decided(cases);
    await service.request(CAROL, row.id, 'I was quoting somebody.');

    await expect(service.decide(MODERATOR, row.id, 'upheld', 'Stands.')).rejects.toThrow(
      /requested cannot become upheld/u,
    );
  });

  it('refuses to review a case nobody appealed', async () => {
    const { service, cases } = build();
    const row = decided(cases);

    await expect(service.review(MODERATOR, row.id)).rejects.toThrow(
      /none cannot become under_review/u,
    );
  });

  it('refuses to reconsider an appeal that was already decided', async () => {
    const { service, cases } = build();
    const row = decided(cases);
    await service.request(CAROL, row.id, 'I was quoting somebody.');
    await service.review(MODERATOR, row.id);
    await service.decide(MODERATOR, row.id, 'upheld', 'Stands.');

    // `upheld` is terminal: an appeal that can be re-opened by the person who
    // lost it is an appeal with no end.
    await expect(service.decide(MODERATOR, row.id, 'overturned', 'On reflection.')).rejects.toThrow(
      /upheld cannot become overturned/u,
    );
  });
});

describe('overturning', () => {
  it('lifts every restriction the case imposed and reopens it', async () => {
    const { service, cases, restrictionStore } = build();
    const row = decided(cases);
    row.actionsJson = [
      {
        action: 'restrict_messaging',
        actorId: MODERATOR,
        reason: 'Harassment.',
        delivered: true,
        at: new Date().toISOString(),
      },
    ];
    await restrictionStore.impose({
      userId: CAROL,
      kind: 'messaging',
      caseId: row.id,
      reason: 'Harassment.',
      imposedBy: MODERATOR,
      expiresAt: null,
    });

    await service.request(CAROL, row.id, 'It was not me who sent those.');
    await service.review(MODERATOR, row.id);
    await service.decide(MODERATOR, row.id, 'overturned', 'The account was compromised.');

    expect(await restrictionStore.liveKinds(CAROL)).toEqual([]);
    // Reopened rather than closed: what to do instead is a moderator's call.
    expect(row.status).toBe('reopened');
    expect(row.appealStatus).toBe('overturned');
  });

  it('does not un-ban anybody — that is a moderator’s decision', async () => {
    const { service, cases, restrictionStore } = build();
    const row = decided(cases);
    row.actionsJson = [
      {
        action: 'ban_user',
        actorId: MODERATOR,
        reason: 'Repeated scams.',
        delivered: true,
        at: new Date().toISOString(),
      },
    ];

    await service.request(CAROL, row.id, 'It was not me.');
    await service.review(MODERATOR, row.id);
    await service.decide(MODERATOR, row.id, 'overturned', 'The account was compromised.');

    /*
     * Nothing was lifted, because a ban is not a restriction row and undoing it
     * belongs to the module that carried it out. The case is reopened and a
     * person decides — automatically reversing an enforcement decision on a
     * state transition is exactly what this codebase does not do.
     */
    expect(restrictionStore.rows).toHaveLength(0);
    expect(row.status).toBe('reopened');
  });

  it('records the reviewer’s reasoning as a note on the case', async () => {
    const { service, cases } = build();
    const row = decided(cases);
    await service.request(CAROL, row.id, 'It was not me.');
    await service.review(MODERATOR, row.id);

    await service.decide(MODERATOR, row.id, 'overturned', 'The account was compromised.');

    expect(row.notes.map((note) => note.body)).toEqual(['The account was compromised.']);
  });
});

describe('the appeals desk', () => {
  it('lists what has been asked for and not yet answered', async () => {
    const { service, cases } = build();
    cases.seed(
      caseRow({
        id: 'asked',
        entityType: 'user',
        entityId: CAROL,
        queue: 'trust_safety',
        status: 'actioned',
        resolvedAt: new Date(),
      }),
    );
    const untouched = cases.seed(
      caseRow({
        id: 'untouched',
        entityType: 'user',
        entityId: BOB,
        queue: 'trust_safety',
        status: 'actioned',
        resolvedAt: new Date(),
      }),
    );

    await service.request(CAROL, 'asked', 'Please look again.');

    const [items] = await service.list(25, 0);
    expect(items.map((row) => row.id)).toEqual(['asked']);
    expect(untouched.appealStatus).toBe('none');
  });
});
