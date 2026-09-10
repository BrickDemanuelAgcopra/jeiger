/**
 * The unified intake — `TS-1`, feature map §31 row 1 (P25 · TASK-025).
 *
 * The first half of TASK-025's "**report → case → action → audit chain**"
 * acceptance criterion, in its unit form: N reports collapse into one case, the
 * reason catalogue narrows per entity type, and the ceilings are the config
 * rows rather than constants. The SQL that makes the collapse safe under
 * concurrency — the partial unique index and the `xmax` upsert — is the
 * integration suite's; these are the rules.
 */

import { describe, expect, it } from 'vitest';

import { CaseRoutingService } from '../../../src/modules/trust/cases/case-routing.service.js';
import { ReportReasonService } from '../../../src/modules/trust/reasons/report-reason.service.js';
import {
  ReportRejectedError,
  ReportService,
} from '../../../src/modules/trust/reports/report.service.js';
import {
  ALICE,
  BOB,
  CAROL,
  FakeCaseStore,
  FakeCatalog,
  FakeReportStore,
  PHOTO,
  fakeConfig,
  fakeDataSource,
} from './support/trust-fakes.js';

function build(
  options: {
    reasons?: Parameters<FakeCatalog['set']>[0];
    config?: Record<string, unknown>;
  } = {},
) {
  const catalog = new FakeCatalog(options.reasons ?? []);
  const config = fakeConfig(options.config ?? {});
  const reasons = new ReportReasonService(catalog as never, config);
  const cases = new FakeCaseStore();
  const reports = new FakeReportStore();
  const routing = new CaseRoutingService(config, reasons);
  const service = new ReportService(
    fakeDataSource(),
    reports as never,
    cases as never,
    reasons,
    routing,
    config,
  );
  return { service, cases, reports, catalog, reasons, routing };
}

const REPORT = { entityType: 'media', entityId: PHOTO, reason: 'nudity' } as const;

describe('filing a report', () => {
  it('opens a case on the entity’s default desk', async () => {
    const { service, cases } = build();

    await service.file(BOB, REPORT);

    const [row] = [...cases.rows.values()];
    expect(row?.entityType).toBe('media');
    expect(row?.entityId).toBe(PHOTO);
    // `DEFAULT_QUEUE_FOR_ENTITY.media` — a photo is content.
    expect(row?.queue).toBe('content');
    expect(row?.reporterId).toBe(BOB);
    expect(row?.reportCount).toBe(1);
  });

  it('collapses many reporters into one case and counts them', async () => {
    const { service, cases, reports } = build();

    await service.file(BOB, REPORT);
    await service.file(CAROL, REPORT);
    await service.file(ALICE, REPORT);

    // The property that makes the model *unified*: fifty reports of one photo
    // are one queue item.
    expect(cases.rows.size).toBe(1);
    expect([...cases.rows.values()][0]?.reportCount).toBe(3);
    expect(reports.rows).toHaveLength(3);
  });

  it('does not move the count when the same person reports twice', async () => {
    const { service, cases, reports } = build();

    await service.file(BOB, REPORT);
    await service.file(BOB, { ...REPORT, reason: 'spam' });

    // `report_count` measures agreement, not persistence: one determined
    // person must not be able to satisfy a `minReports` threshold alone.
    expect([...cases.rows.values()][0]?.reportCount).toBe(1);
    expect(reports.rows).toHaveLength(1);
    expect(reports.rows[0]?.reason).toBe('spam');
  });

  it('opens a fresh case once the previous one was decided', async () => {
    const { service, cases } = build();

    await service.file(BOB, REPORT);
    const first = [...cases.rows.values()][0];
    await cases.setStatus(first?.id ?? '', 'actioned');

    await service.file(CAROL, REPORT);

    // An account that was warned and then does it again is a second case, with
    // the first one visible beside it — not an append to a decided one.
    expect(cases.rows.size).toBe(2);
  });

  it('refuses an account reporting itself, and only for a user', async () => {
    const { service } = build();

    await expect(
      service.file(BOB, { entityType: 'user', entityId: BOB, reason: 'spam' }),
    ).rejects.toThrow(ReportRejectedError);

    // A person reporting their own photo is legitimate — which is why the
    // database CHECK is an implication rather than an inequality.
    await expect(
      service.file(BOB, { entityType: 'media', entityId: BOB, reason: 'nudity' }),
    ).resolves.toBeDefined();
  });

  it('enforces `trust.report_rate_per_day`', async () => {
    const { service } = build({ config: { 'trust.report_rate_per_day': 2 } });

    await service.file(BOB, { ...REPORT, entityId: PHOTO });
    await service.file(BOB, { entityType: 'user', entityId: CAROL, reason: 'spam' });

    await expect(
      service.file(BOB, { entityType: 'user', entityId: ALICE, reason: 'spam' }),
    ).rejects.toMatchObject({ reason: 'rate_limited' });
  });

  it('attaches evidence up to `trust.evidence_max_items` and drops the rest', async () => {
    const { service, cases } = build({ config: { 'trust.evidence_max_items': 2 } });

    await service.file(BOB, {
      ...REPORT,
      evidence: [
        { kind: 'url', value: 'http://example.test/1' },
        { kind: 'url', value: 'http://example.test/2' },
        { kind: 'url', value: 'http://example.test/3' },
      ],
    });

    const row = [...cases.rows.values()][0];
    // A full case drops the extra rather than refusing the report — otherwise
    // anybody could make an entity unreportable by filling its case with links.
    expect(row?.evidenceJson).toHaveLength(2);
    // And every entry is attributed by the *server*.
    expect(row?.evidenceJson[0]?.addedBy).toBe(BOB);
  });
});

describe('report reasons, per entity type', () => {
  const REASONS = [
    { key: 'nudity', label: 'Nudity', metadata: { entityTypes: ['media'] } },
    { key: 'fake_review', label: 'Fake review', metadata: { entityTypes: ['review'] } },
    { key: 'other', label: 'Other', metadata: { requiresNote: true } },
  ];

  it('lists only the reasons whose metadata names the entity type', async () => {
    const { reasons } = build({ reasons: REASONS });

    expect((await reasons.forEntityType('media')).map((reason) => reason.key)).toEqual([
      'nudity',
      // An empty `entityTypes` means every type — an administrator writing
      // their first reason need not enumerate seventeen.
      'other',
    ]);
    expect((await reasons.forEntityType('review')).map((reason) => reason.key)).toEqual([
      'fake_review',
      'other',
    ]);
  });

  it('refuses a reason that does not apply to the entity type', async () => {
    const { service } = build({ reasons: REASONS });

    await expect(
      service.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'fake_review' }),
    ).rejects.toMatchObject({ reason: 'reason_not_applicable' });
  });

  it('accepts anything while the catalogue has nothing for that entity type', async () => {
    /*
     * The `media_reports.reason` posture: a constraint against an empty
     * catalogue would refuse every report. Note that `other` in `REASONS` names
     * no entity types and therefore applies to *every* one — so this fixture
     * narrows every reason, which is what leaves `gift` uncurated.
     */
    const { service } = build({
      reasons: REASONS.map((reason) => ({
        ...reason,
        metadata: { ...reason.metadata, entityTypes: reason.metadata?.entityTypes ?? ['media'] },
      })),
    });

    await expect(
      service.file(BOB, { entityType: 'gift', entityId: PHOTO, reason: 'whatever' }),
    ).resolves.toBeDefined();
  });

  it('requires a note when the reason’s metadata says so', async () => {
    const { service } = build({ reasons: REASONS });

    await expect(
      service.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'other' }),
    ).rejects.toMatchObject({ reason: 'note_required' });

    await expect(
      service.file(BOB, {
        entityType: 'media',
        entityId: PHOTO,
        reason: 'other',
        note: 'It is a picture of my neighbour.',
      }),
    ).resolves.toBeDefined();
  });

  it('honours `social.report_note_required_for` as well, so the two intakes agree', async () => {
    // P24 made this a config row when there was no catalogue to hang it on, and
    // `POST /blocks/reports` still reads it. Either source requiring a note
    // requires one.
    const { service } = build({
      reasons: [{ key: 'scam', label: 'Scam' }],
      config: { 'social.report_note_required_for': ['scam'] },
    });

    await expect(
      service.file(BOB, { entityType: 'media', entityId: PHOTO, reason: 'scam' }),
    ).rejects.toMatchObject({ reason: 'note_required' });
  });

  it('keeps a reason whose metadata does not parse, permissively', async () => {
    // An administrator who mistypes a field loses the narrowing they meant to
    // write, not the reason itself — a missing reason is a report nobody can
    // file.
    const { reasons } = build({
      reasons: [{ key: 'broken', label: 'Broken', metadata: { entityTypes: 'media' } }],
    });

    expect((await reasons.forEntityType('user')).map((reason) => reason.key)).toEqual(['broken']);
  });
});

describe('routing', () => {
  it('sends a reported account to Trust & Safety whatever the reason says', async () => {
    const { service, cases } = build();

    await service.file(BOB, { entityType: 'user', entityId: CAROL, reason: 'spam' });

    expect([...cases.rows.values()][0]?.queue).toBe('trust_safety');
  });

  it('lets the reason’s catalogue metadata override the desk and the priority', async () => {
    const { service, cases } = build({
      reasons: [
        {
          key: 'impersonation',
          label: 'Impersonation',
          metadata: { entityTypes: ['listing'], queue: 'trust_safety', priority: 'urgent' },
        },
      ],
    });

    await service.file(BOB, { entityType: 'listing', entityId: PHOTO, reason: 'impersonation' });

    const row = [...cases.rows.values()][0];
    // `DEFAULT_QUEUE_FOR_ENTITY.listing` is `business`; the reason moves it.
    expect(row?.queue).toBe('trust_safety');
    expect(row?.priority).toBe('urgent');
  });

  it('applies a `minReports` rule only once enough people have reported', async () => {
    const { service, cases } = build({
      config: {
        'trust.routing_rules': [
          {
            id: 'brigaded',
            entityTypes: [],
            reasons: [],
            minReports: 2,
            queue: 'trust_safety',
            priority: 'high',
            enabled: true,
          },
        ],
      },
    });

    await service.file(BOB, REPORT);
    expect([...cases.rows.values()][0]?.queue).toBe('content');

    await service.file(CAROL, REPORT);
    expect([...cases.rows.values()][0]?.queue).toBe('trust_safety');
  });

  it('never lowers a priority an earlier report already raised', async () => {
    const { service, cases } = build({
      reasons: [
        {
          key: 'nudity',
          label: 'Nudity',
          metadata: { entityTypes: ['media'], priority: 'urgent' },
        },
        {
          key: 'off_topic',
          label: 'Off topic',
          metadata: { entityTypes: ['media'], priority: 'low' },
        },
      ],
    });

    await service.file(BOB, REPORT);
    expect([...cases.rows.values()][0]?.priority).toBe('urgent');

    await service.file(CAROL, { ...REPORT, reason: 'off_topic' });

    /*
     * Somebody reporting a picture as "off topic" after somebody else reported
     * it for nudity must not de-escalate the case. `worstPriority` in
     * `recordReport` — in SQL in production, as `GREATEST` over the rank — is
     * what makes that true, and `reroute` applies the same rule.
     */
    expect([...cases.rows.values()][0]?.priority).toBe('urgent');
  });

  it('lets a routing rule override the reason’s metadata, in both directions', async () => {
    // The resolution order every resolver in this repository uses: the most
    // specific statement wins, and a rule is more specific than a catalogue
    // default because an administrator wrote it against this situation.
    const { service, cases } = build({
      reasons: [
        {
          key: 'nudity',
          label: 'Nudity',
          metadata: { entityTypes: ['media'], priority: 'urgent' },
        },
      ],
      config: {
        'trust.routing_rules': [
          { id: 'calm-down', entityTypes: ['media'], reasons: [], priority: 'low', enabled: true },
        ],
      },
    });

    await service.file(BOB, REPORT);

    expect([...cases.rows.values()][0]?.priority).toBe('low');
  });

  it('leaves a case somebody is already working alone', async () => {
    const { service, cases } = build({
      config: {
        'trust.routing_rules': [
          { id: 'all', entityTypes: [], reasons: [], queue: 'trust_safety', enabled: true },
        ],
      },
    });

    await service.file(BOB, REPORT);
    const row = [...cases.rows.values()][0];
    await cases.assign(row?.id ?? '', 'moderator');
    await cases.route(row?.id ?? '', { queue: 'content', priority: 'normal', tier: 2 });

    await service.file(CAROL, REPORT);

    // A moderator who escalated a case would not thank us for the next report
    // un-escalating it.
    expect(row?.queue).toBe('content');
    expect(row?.tier).toBe(2);
  });

  it('raises to urgent at `trust.auto_escalate_report_count`, which is off by default', async () => {
    const off = build();
    await off.service.file(BOB, REPORT);
    await off.service.file(CAROL, REPORT);
    await off.service.file(ALICE, REPORT);
    // Null by default: a brigade of reporters must not be able to move a case
    // up the ladder on its own.
    expect([...off.cases.rows.values()][0]?.priority).toBe('normal');

    const on = build({ config: { 'trust.auto_escalate_report_count': 2 } });
    await on.service.file(BOB, REPORT);
    await on.service.file(CAROL, REPORT);
    expect([...on.cases.rows.values()][0]?.priority).toBe('urgent');
  });
});
