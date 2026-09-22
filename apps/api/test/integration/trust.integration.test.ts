/* oxlint-disable no-await-in-loop -- the loops here write to PostgreSQL in an
   order the assertions depend on; running them together would make the report
   counts and the case-open race nondeterministic. */
/**
 * Trust & Safety against a real PostgreSQL (`TS-1`, `TS-2`) — TASK-025's first
 * acceptance criterion end to end, plus the four database properties a fake
 * cannot have.
 *
 * **"Report → case → action → audit chain."** The unit suite proves the rules
 * against fakes. What only a real database can prove is the chain itself: a
 * report opens a case, a moderator's action appends to `cases.actions_json`
 * *and* writes an `admin_audit` row in the same transaction, and that audit row
 * **cannot afterwards be changed** — which is a trigger P07 installed, not a
 * convention this module follows.
 *
 * The four database properties:
 *
 * 1. **One open case per entity**, `cases_open_entity_unique`. Asserted by
 *    racing two reports at the same photo through `Promise.all` — the
 *    check-then-act window a fake cannot have — and by showing that a *closed*
 *    case does not block a new one.
 * 2. **`report_count` measures agreement**, `reports_reporter_entity_unique`
 *    plus the `xmax` upsert: the same person reporting twice is one row and one
 *    count.
 * 3. **A closed case has a resolution time and an open one has none**, which is
 *    a `CHECK` that makes a status change without the timestamp impossible
 *    rather than merely unusual.
 * 4. **One live restriction of each kind per account**,
 *    `user_restrictions_live_unique`, with expiry evaluated in the *query* — so
 *    a lapsed restriction stops applying at the moment it lapses.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateTrustTables1789001800000 } from '../../src/migrations/1789001800000-CreateTrustTables.js';
import { CreateTrustDetections1789006800000 } from '../../src/migrations/1789006800000-CreateTrustDetections.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { AdminAudit } from '../../src/modules/config/entities/admin-audit.entity.js';
import { CaseRoutingService } from '../../src/modules/trust/cases/case-routing.service.js';
import { CaseService } from '../../src/modules/trust/cases/case.service.js';
import { CaseStore } from '../../src/modules/trust/cases/case.store.js';
import { CaseRow } from '../../src/modules/trust/entities/case.entity.js';
import { ReportRow } from '../../src/modules/trust/entities/report.entity.js';
import { UserRestrictionRow } from '../../src/modules/trust/entities/user-restriction.entity.js';
import { EnforcementService } from '../../src/modules/trust/enforcement/enforcement.service.js';
import { RestrictionService } from '../../src/modules/trust/enforcement/restriction.service.js';
import { RestrictionStore } from '../../src/modules/trust/enforcement/restriction.store.js';
import { ReportReasonService } from '../../src/modules/trust/reasons/report-reason.service.js';
import { ReportService } from '../../src/modules/trust/reports/report.service.js';
import { DetectionFeedbackService } from '../../src/modules/trust/detections/detection-feedback.service.js';
import {
  DetectionStore,
  type NewDetection,
} from '../../src/modules/trust/detections/detection.store.js';
import {
  DetectionFeedbackRow,
  DetectionModelRow,
  TrustDetectionRow,
} from '../../src/modules/trust/detections/detection.entity.js';
import { ReportStore } from '../../src/modules/trust/reports/report.store.js';
import {
  fakeConfig,
  FakeCatalog,
  FakeRbac,
  FakeTrustEvents,
} from '../modules/trust/support/trust-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALICE = 'aaaaaaaa-0000-4000-8000-00000000002a';
const BOB = 'bbbbbbbb-0000-4000-8000-00000000002b';
const CAROL = 'cccccccc-0000-4000-8000-00000000002c';
const MODERATOR = 'dddddddd-0000-4000-8000-00000000002d';
const PHOTO = 'eeeeeeee-0000-4000-8000-00000000002e';

let dataSource: DataSource;
let cases: CaseStore;
let reports: ReportStore;
let restrictionStore: RestrictionStore;
let restrictions: RestrictionService;
let reportService: ReportService;
let caseService: CaseService;
let enforcement: EnforcementService;
let events: FakeTrustEvents;
let detections: DetectionStore;

const config = fakeConfig();
const catalog = new FakeCatalog();

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();

  // Each integration file owns the database while it runs (`fileParallelism`
  // is off), so it starts from an empty schema.
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');

  const runner = dataSource.createQueryRunner();
  for (const Migration of [
    CreateConfigAndAdminAudit1789000000000,
    CreateTrustTables1789001800000,
    CreateTrustDetections1789006800000,
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();

  cases = new CaseStore(dataSource.getRepository(CaseRow));
  detections = new DetectionStore(
    dataSource.getRepository(TrustDetectionRow),
    dataSource.getRepository(DetectionModelRow),
    dataSource.getRepository(DetectionFeedbackRow),
  );
  reports = new ReportStore(dataSource.getRepository(ReportRow));
  restrictionStore = new RestrictionStore(dataSource.getRepository(UserRestrictionRow));
  restrictions = new RestrictionService(restrictionStore);

  const reasons = new ReportReasonService(catalog as never, config);
  const routing = new CaseRoutingService(config, reasons);
  reportService = new ReportService(dataSource, reports, cases, reasons, routing, config);

  const audit = new AuditService(dataSource);
  const rbac = new FakeRbac().grantRole(MODERATOR, 'trust_safety');
  events = new FakeTrustEvents();

  enforcement = new EnforcementService(
    cases,
    restrictions,
    audit,
    rbac as never,
    events as never,
    config,
    { trigger: async () => ({ notificationId: 'n', enqueued: 0 }) } as never,
  );

  caseService = new CaseService(
    dataSource,
    cases,
    reports,
    enforcement,
    rbac as never,
    audit,
    config,
    // P85b · `TS-3`: the real one, over the real tables, so the "a dismissal
    // records a false positive" claim below is about the shipped path.
    new DetectionFeedbackService(detections),
  );
}, 300_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query(
    'TRUNCATE cases, reports, user_restrictions, trust_detections, detection_models CASCADE',
  );
  // `admin_audit` has no DELETE and no TRUNCATE — that is the point of the
  // table — so the assertions below count rows added *during* each test.
  events.published.length = 0;
});

/** Rows in `admin_audit` for one case, newest last. */
async function auditFor(caseId: string): Promise<AdminAudit[]> {
  return dataSource
    .getRepository(AdminAudit)
    .find({ where: { entityId: caseId }, order: { at: 'ASC' } });
}

describe('report → case → action → audit', () => {
  it('runs the whole chain and leaves an immutable receipt', async () => {
    // 1 — a report.
    const receipt = await reportService.file(BOB, {
      entityType: 'user',
      entityId: CAROL,
      reason: 'harassment',
      note: 'Repeated unwanted messages.',
    });
    expect(receipt.state).toBe('open');

    // 2 — a case, on Trust & Safety's desk because the entity is an account.
    const opened = await cases.findOpenFor('user', CAROL);
    expect(opened).not.toBeNull();
    expect(opened?.queue).toBe('trust_safety');
    expect(opened?.reportCount).toBe(1);
    expect(opened?.reporterId).toBe(BOB);

    // 3 — a decision.
    const decided = await caseService.decide(MODERATOR, opened?.id ?? '', {
      action: 'suspend_user',
      reason: 'Harassment, repeated after a warning.',
    });

    expect(decided.status).toBe('actioned');
    expect(decided.resolvedAt).toBeInstanceOf(Date);
    expect(decided.actionsJson).toHaveLength(1);
    expect(decided.actionsJson[0]).toMatchObject({
      action: 'suspend_user',
      actorId: MODERATOR,
      // Delegated, published after the commit, and marked delivered by the
      // publish rather than by the append.
      delivered: true,
    });

    // The reporter's own row moved with it.
    const [mine] = await reports.listBy(BOB, 10, 0);
    expect(mine[0]?.state).toBe('actioned');

    // 4 — the audit row, written inside the same transaction as the action.
    const rows = await auditFor(decided.id);
    expect(rows.map((row) => row.action)).toEqual(['trust.action.suspend_user']);
    expect(rows[0]?.actorId).toBe(MODERATOR);
    expect(rows[0]?.afterJson).toMatchObject({ reason: 'Harassment, repeated after a warning.' });

    // …and it cannot be changed. This is a trigger, not a convention.
    await expect(
      dataSource.query(`UPDATE admin_audit SET action = 'trust.action.warn' WHERE id = $1`, [
        rows[0]?.id,
      ]),
    ).rejects.toThrow();
    await expect(
      dataSource.query(`DELETE FROM admin_audit WHERE id = $1`, [rows[0]?.id]),
    ).rejects.toThrow();
  });

  it('records the whole ladder in order when a moderator acts more than once', async () => {
    await reportService.file(BOB, { entityType: 'user', entityId: CAROL, reason: 'spam' });
    const opened = await cases.findOpenFor('user', CAROL);
    const id = opened?.id ?? '';

    await caseService.act(MODERATOR, id, { action: 'warn', reason: 'Please read the rules.' });
    await caseService.act(MODERATOR, id, {
      action: 'restrict_messaging',
      reason: 'Still sending unsolicited messages.',
    });
    await caseService.decide(MODERATOR, id, { action: 'ban_user', reason: 'Enough.' });

    const row = await cases.findById(id);
    // `actions_json` is appended to, never rewritten — three actions, in order.
    expect(row?.actionsJson.map((action) => action.action)).toEqual([
      'warn',
      'restrict_messaging',
      'ban_user',
    ]);
    expect((await auditFor(id)).map((entry) => entry.action)).toEqual([
      'trust.action.warn',
      'trust.action.restrict_messaging',
      'trust.action.ban_user',
    ]);
  });
});

describe('one open case per entity', () => {
  it('collapses two simultaneous first reports into one case', async () => {
    /*
     * The race `CaseStore.openOrAttach` exists for: both callers find no open
     * case and both insert. `cases_open_entity_unique` makes one of them fail,
     * and the loser re-reads into the winner's case rather than erroring.
     */
    await Promise.all([
      reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' }),
      reportService.file(CAROL, { entityType: 'media', entityId: PHOTO, reason: 'nudity' }),
    ]);

    const all = await dataSource.getRepository(CaseRow).find();
    expect(all).toHaveLength(1);
    expect(all[0]?.reportCount).toBe(2);
    expect(await dataSource.getRepository(ReportRow).count()).toBe(2);
  });

  it('lets a new case open once the previous one is decided', async () => {
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });
    const first = await cases.findOpenFor('media', PHOTO);
    await caseService.decide(MODERATOR, first?.id ?? '', {
      action: 'ignore',
      reason: 'Looked; there is nothing wrong with it.',
    });

    await reportService.file(CAROL, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });

    // Partial index: an account that was warned and does it again is a second
    // case, with the first visible beside it.
    expect(await dataSource.getRepository(CaseRow).count()).toBe(2);
  });
});

describe('report_count measures agreement, not persistence', () => {
  it('keeps one row and one count when the same person reports twice', async () => {
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'spam' });

    const row = await cases.findOpenFor('media', PHOTO);
    expect(row?.reportCount).toBe(1);

    const stored = await dataSource.getRepository(ReportRow).find();
    expect(stored).toHaveLength(1);
    // The newer reason and note win — the `ON CONFLICT DO UPDATE`.
    expect(stored[0]?.reason).toBe('spam');
  });

  it('counts three different reporters as three', async () => {
    for (const reporter of [ALICE, BOB, CAROL]) {
      await reportService.file(reporter, {
        entityType: 'media',
        entityId: PHOTO,
        reason: 'nudity',
      });
    }

    expect((await cases.findOpenFor('media', PHOTO))?.reportCount).toBe(3);
  });
});

describe('the database’s own rules', () => {
  it('refuses an account reporting itself', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO reports (case_id, reporter_id, entity_type, entity_id, reason)
           VALUES (gen_random_uuid(), $1, 'user', $1, 'spam')`,
        [BOB],
      ),
    ).rejects.toThrow();
  });

  it('refuses a closed case with no resolution time, and an open one with one', async () => {
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });
    const row = await cases.findOpenFor('media', PHOTO);

    await expect(
      dataSource.query(`UPDATE cases SET status = 'actioned' WHERE id = $1`, [row?.id]),
    ).rejects.toThrow();
    await expect(
      dataSource.query(`UPDATE cases SET resolved_at = now() WHERE id = $1`, [row?.id]),
    ).rejects.toThrow();
  });

  it('refuses an appeal status with no appeal time', async () => {
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });
    const row = await cases.findOpenFor('media', PHOTO);

    await expect(
      dataSource.query(`UPDATE cases SET appeal_status = 'requested' WHERE id = $1`, [row?.id]),
    ).rejects.toThrow();
  });

  it('refuses an entity type outside the catalogue', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO cases (entity_type, entity_id, queue) VALUES ('spaceship', $1, 'content')`,
        [PHOTO],
      ),
    ).rejects.toThrow();
  });
});

describe('restrictions', () => {
  it('holds one live row per kind and extends rather than stacking', async () => {
    await reportService.file(BOB, { entityType: 'user', entityId: CAROL, reason: 'harassment' });
    const row = await cases.findOpenFor('user', CAROL);
    const id = row?.id ?? '';

    await caseService.act(MODERATOR, id, {
      action: 'restrict_messaging',
      reason: 'Unsolicited messages.',
      durationDays: 3,
    });
    await caseService.act(MODERATOR, id, {
      action: 'restrict_messaging',
      reason: 'Still going.',
      durationDays: 30,
    });

    const live = await restrictionStore.listLive(CAROL);
    expect(live).toHaveLength(1);
    // `GREATEST`, so re-imposing can only ever lengthen it.
    expect(live[0]?.reason).toBe('Still going.');
    expect(await restrictions.liveKinds(CAROL)).toEqual(['messaging']);
  });

  it('never shortens an indefinite restriction', async () => {
    await reportService.file(BOB, { entityType: 'user', entityId: CAROL, reason: 'harassment' });
    const id = (await cases.findOpenFor('user', CAROL))?.id ?? '';

    await caseService.act(MODERATOR, id, { action: 'restrict_messaging', reason: 'Indefinite.' });
    await caseService.act(MODERATOR, id, {
      action: 'restrict_messaging',
      reason: 'A week on top.',
      durationDays: 7,
    });

    expect((await restrictionStore.listLive(CAROL))[0]?.expiresAt).toBeNull();
  });

  it('stops applying the moment it lapses, with no sweep', async () => {
    await restrictionStore.impose({
      userId: CAROL,
      kind: 'event_creation',
      caseId: null,
      reason: 'Spam events.',
      imposedBy: MODERATOR,
      expiresAt: new Date(Date.now() + 900),
    });
    expect(await restrictions.liveKinds(CAROL)).toEqual(['event_creation']);

    await new Promise((resolve) => {
      setTimeout(resolve, 1200);
    });

    // Evaluated in the query — `expires_at > now()` — so there is no window in
    // which a lapsed restriction is still enforced.
    expect(await restrictions.liveKinds(CAROL)).toEqual([]);
    // And the row stays: it is moderation history.
    expect(await restrictionStore.listAll(CAROL, 10)).toHaveLength(1);
  });

  it('lets a lifted restriction be imposed again', async () => {
    await restrictionStore.impose({
      userId: CAROL,
      kind: 'messaging',
      caseId: null,
      reason: 'Harassment.',
      imposedBy: MODERATOR,
      expiresAt: null,
    });
    expect(await restrictionStore.lift(CAROL, 'messaging', MODERATOR)).toBe(true);
    expect(await restrictionStore.lift(CAROL, 'messaging', MODERATOR)).toBe(false);

    await restrictionStore.impose({
      userId: CAROL,
      kind: 'messaging',
      caseId: null,
      reason: 'Again.',
      imposedBy: MODERATOR,
      expiresAt: null,
    });

    // The partial unique index only covers live rows, so history accumulates.
    expect(await restrictionStore.listAll(CAROL, 10)).toHaveLength(2);
    expect(await restrictionStore.listLive(CAROL)).toHaveLength(1);
  });

  it('keeps a restriction when the case that imposed it is deleted', async () => {
    await reportService.file(BOB, { entityType: 'user', entityId: CAROL, reason: 'harassment' });
    const id = (await cases.findOpenFor('user', CAROL))?.id ?? '';
    await caseService.act(MODERATOR, id, { action: 'restrict_messaging', reason: 'Harassment.' });

    await dataSource.query('DELETE FROM cases WHERE id = $1', [id]);

    // `ON DELETE SET NULL`, not `CASCADE`: deleting a case must not silently
    // give an account its messaging back.
    const live = await restrictionStore.listLive(CAROL);
    expect(live).toHaveLength(1);
    expect(live[0]?.caseId).toBeNull();
  });
});

describe('the queue read', () => {
  it('orders worst priority first and oldest first within a priority', async () => {
    catalog.set([
      { key: 'urgent_thing', label: 'Urgent', metadata: { priority: 'urgent' } },
      { key: 'minor_thing', label: 'Minor', metadata: { priority: 'low' } },
    ]);

    await reportService.file(BOB, {
      entityType: 'media',
      entityId: PHOTO,
      reason: 'minor_thing',
    });
    await reportService.file(BOB, {
      entityType: 'comment',
      entityId: ALICE,
      reason: 'urgent_thing',
    });

    const { items } = await cases.list({
      queues: ['content'],
      includeClosed: false,
      limit: 25,
      offset: 0,
    });

    expect(items.map((row) => row.priority)).toEqual(['urgent', 'low']);
    catalog.set([]);
  });

  it('answers an empty page for a caller who may work nothing', async () => {
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });

    expect(await cases.list({ queues: [], includeClosed: false, limit: 25, offset: 0 })).toEqual({
      items: [],
      total: 0,
    });
  });
});

describe('evidence and notes', () => {
  it('appends rather than rewriting, under concurrent writers', async () => {
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });
    const id = (await cases.findOpenFor('media', PHOTO))?.id ?? '';

    /*
     * Two moderators annotating at the same time. `jsonb || …` in SQL keeps
     * both; a read-modify-write in JavaScript would silently lose one.
     */
    await Promise.all([
      caseService.note(MODERATOR, id, 'Looks like the same account as case 91.'),
      caseService.note(MODERATOR, id, 'Reporter has a good history.'),
    ]);

    const row = await cases.findById(id);
    expect(row?.notes).toHaveLength(2);
  });

  it('carries the reporter’s evidence onto the case, attributed', async () => {
    await reportService.file(BOB, {
      entityType: 'media',
      entityId: PHOTO,
      reason: 'nudity',
      evidence: [{ kind: 'url', value: 'https://example.test/thread/1' }],
    });

    const row = await cases.findOpenFor('media', PHOTO);
    expect(row?.evidenceJson).toHaveLength(1);
    expect(row?.evidenceJson[0]).toMatchObject({ kind: 'url', addedBy: BOB });
  });
});

/*
 * ---------------------------------------------------------------------------
 * P85b · `TS-3` — the database properties the detector record depends on
 * ---------------------------------------------------------------------------
 *
 * The unit suite proves the thresholds against a mocked model. What only a real
 * PostgreSQL can prove is the record beneath them, and each of these is a
 * constraint rather than a convention:
 *
 * 1. **One finding per detector per subject per UTC day**,
 *    `trust_detections_unique` — what stops fifty edits becoming fifty cases,
 *    and what makes "file only a row this call inserted" mean anything.
 * 2. **A moderator's verdict replaces a derived one and never the reverse**,
 *    which is a `WHERE` on an upsert rather than a read-then-write.
 * 3. **One active model version per key**,
 *    `detection_models_one_active_per_key` — the `ai_prompts` arrangement.
 * 4. **A case decision becomes feedback**, through the real `CaseService` and
 *    the real tables, which is the loop that makes a threshold tunable.
 */

describe('the detector record (P85b)', () => {
  const REVIEW = 'a5a5a5a5-8585-4585-8585-858585858585';
  const CASE_A = 'b5b5b5b5-8585-4585-8585-858585858585';
  const CASE_B = 'c5c5c5c5-8585-4585-8585-858585858585';
  const TODAY = '2026-09-21';

  const finding = (overrides: Partial<NewDetection> = {}): NewDetection => ({
    detector: 'spam',
    entityType: 'review',
    entityId: REVIEW,
    foundOn: TODAY,
    score: 0.9,
    threshold: 0.5,
    detail: 'Scored 0.90 against a threshold of 0.50 on review.',
    surface: 'review',
    modelKey: 'trust.detectors',
    modelVersion: 1,
    ...overrides,
  });

  it('records one finding per detector per subject per day', async () => {
    const first = await detections.record(finding());
    const second = await detections.record(finding());
    expect(first).not.toBeNull();
    // The second insert is a no-op, so only the first is ever filed.
    expect(second).toBeNull();

    // A different detector, and the next day, are both new findings.
    expect(await detections.record(finding({ detector: 'scam' }))).not.toBeNull();
    expect(await detections.record(finding({ foundOn: '2026-09-22' }))).not.toBeNull();
  });

  it('keeps the score as an exact decimal rather than a float', async () => {
    const id = (await detections.record(finding({ score: 0.815, threshold: 0.8 }))) ?? '';
    const row = await detections.findById(id);
    expect(Number(row?.score)).toBe(0.815);
    expect(Number(row?.threshold)).toBe(0.8);
  });

  it('attaches a case once and never overwrites an earlier one', async () => {
    const id = (await detections.record(finding())) ?? '';
    await detections.attachCase(id, CASE_A);
    await detections.attachCase(id, CASE_B);
    expect((await detections.findById(id))?.caseId).toBe(CASE_A);
  });

  it('refuses a score outside 0…1, and a model key with no version', async () => {
    await expect(detections.record(finding({ score: 1.5 }))).rejects.toThrow();
    await expect(
      dataSource.query(
        'INSERT INTO trust_detections ' +
          '(detector, entity_type, entity_id, found_on, score, threshold, detail, model_key) ' +
          "VALUES ('spam','review',$1,$2,0.5,0.5,'x','trust.detectors')",
        [REVIEW, TODAY],
      ),
    ).rejects.toThrow();
  });

  it('lets a moderator overrule a derived verdict, and never the reverse', async () => {
    const id = (await detections.record(finding())) ?? '';

    await detections.recordFeedback({
      detectionId: id,
      verdict: 'true_positive',
      source: 'case_decision',
      actorId: null,
      note: null,
    });
    await detections.recordFeedback({
      detectionId: id,
      verdict: 'false_positive',
      source: 'moderator',
      actorId: MODERATOR,
      note: 'The reviewer was quoting somebody else.',
    });
    expect(await detections.feedbackFor(id)).toMatchObject({
      verdict: 'false_positive',
      source: 'moderator',
    });

    // A later case decision must not silently reverse the person's answer.
    await detections.recordFeedback({
      detectionId: id,
      verdict: 'true_positive',
      source: 'case_decision',
      actorId: null,
      note: null,
    });
    expect(await detections.feedbackFor(id)).toMatchObject({
      verdict: 'false_positive',
      source: 'moderator',
    });
  });

  it('turns a dismissal into a false positive through the real case service', async () => {
    await reportService.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'nudity' });
    const caseId = (await cases.findOpenFor('media', PHOTO))?.id ?? '';
    const id = (await detections.record(finding({ entityType: 'media', entityId: PHOTO }))) ?? '';
    await detections.attachCase(id, caseId);

    await caseService.decide(MODERATOR, caseId, {
      action: 'ignore',
      reason: 'Nothing wrong with this photograph.',
    });

    expect(await detections.feedbackFor(id)).toMatchObject({
      verdict: 'false_positive',
      source: 'case_decision',
      actorId: null,
    });
  });

  /*
   * The console's own read, against the real join.
   *
   * `DetectionStore.list` maps `detection_feedback` onto each row with
   * `leftJoinAndMapOne`, and its filters are the four the console offers. None
   * of that is exercised by a unit test, and "the first caller is what finds
   * out whether the query works" is the P83d lesson — a hand-written ON
   * condition over a snake_case column is exactly the kind of thing that
   * typechecks and returns nothing.
   */
  it('lists findings with their verdict, and filters the four ways the console does', async () => {
    const spam = (await detections.record(finding())) ?? '';
    const scam = (await detections.record(finding({ detector: 'scam' }))) ?? '';
    await detections.attachCase(scam, CASE_A);
    await detections.recordFeedback({
      detectionId: spam,
      verdict: 'false_positive',
      source: 'moderator',
      actorId: MODERATOR,
      note: 'Quoting somebody else.',
    });

    const all = await detections.list({ limit: 25, offset: 0 });
    expect(all.total).toBe(2);
    expect(all.rows.find((row) => row.detection.id === spam)?.feedback).toMatchObject({
      verdict: 'false_positive',
      source: 'moderator',
    });
    expect(all.rows.find((row) => row.detection.id === scam)?.feedback).toBeNull();

    expect((await detections.list({ detectors: ['scam'], limit: 25, offset: 0 })).total).toBe(1);
    expect(
      (await detections.list({ filed: true, limit: 25, offset: 0 })).rows[0]?.detection.id,
    ).toBe(scam);
    expect(
      (await detections.list({ filed: false, limit: 25, offset: 0 })).rows[0]?.detection.id,
    ).toBe(spam);
    expect(
      (await detections.list({ verdict: 'false_positive', limit: 25, offset: 0 })).rows[0]
        ?.detection.id,
    ).toBe(spam);
    expect(
      (await detections.list({ entityType: 'review', entityId: REVIEW, limit: 25, offset: 0 }))
        .total,
    ).toBe(2);
    expect(
      (await detections.list({ entityType: 'user', entityId: ALICE, limit: 25, offset: 0 })).total,
    ).toBe(0);
  });

  it('tallies per detector, and counts nothing where nobody has judged', async () => {
    await detections.record(finding());
    await detections.record(finding({ detector: 'scam' }));
    const judged = (await detections.record(finding({ detector: 'hate_harassment' }))) ?? '';
    await detections.recordFeedback({
      detectionId: judged,
      verdict: 'false_positive',
      source: 'moderator',
      actorId: MODERATOR,
      note: null,
    });

    const tally = await detections.tally(new Date('2020-01-01'));
    expect(tally.find((row) => row.detector === 'spam')).toMatchObject({
      detections: 1,
      falsePositives: 0,
      truePositives: 0,
    });
    expect(tally.find((row) => row.detector === 'hate_harassment')).toMatchObject({
      detections: 1,
      falsePositives: 1,
    });
  });

  it('holds one active model version per key, whichever order they are written', async () => {
    const first = await dataSource.transaction(async (manager) =>
      detections.createVersion(manager, 'deception', { weights: {} }, 'first', MODERATOR),
    );
    const second = await dataSource.transaction(async (manager) =>
      detections.createVersion(manager, 'deception', { weights: {} }, 'second', MODERATOR),
    );
    expect(first.version).toBe(1);
    expect(second.version).toBe(2);
    // A new version is inactive: drafting and deploying are two decisions.
    expect(first.active).toBe(false);
    expect(await detections.activeModel('deception')).toBeNull();

    await dataSource.transaction(async (manager) => detections.activate(manager, first.id));
    expect((await detections.activeModel('deception'))?.version).toBe(1);

    await dataSource.transaction(async (manager) => detections.activate(manager, second.id));
    expect((await detections.activeModel('deception'))?.version).toBe(2);

    // The partial unique index is what guarantees it, not the service's care.
    const active: { count: string }[] = await dataSource.query(
      "SELECT count(*) FROM detection_models WHERE key = 'deception' AND active",
    );
    expect(Number(active[0]?.count)).toBe(1);
  });

  it('deletes an unfiled finding on erasure and keeps one that opened a case', async () => {
    const unfiled =
      (await detections.record(finding({ entityType: 'user', entityId: ALICE }))) ?? '';
    const filed =
      (await detections.record(
        finding({ entityType: 'user', entityId: ALICE, detector: 'deception' }),
      )) ?? '';
    await detections.attachCase(filed, CASE_A);
    await detections.recordFeedback({
      detectionId: unfiled,
      verdict: 'true_positive',
      source: 'moderator',
      actorId: MODERATOR,
      note: null,
    });

    expect(await detections.eraseUnfiledFor(ALICE)).toBe(1);
    expect(await detections.findById(unfiled)).toBeNull();
    expect(await detections.findById(filed)).not.toBeNull();
    expect(await detections.filedCountFor(ALICE)).toBe(1);
    // The feedback went with the row it belonged to, by cascade.
    expect(await detections.feedbackFor(unfiled)).toBeNull();
  });
});
