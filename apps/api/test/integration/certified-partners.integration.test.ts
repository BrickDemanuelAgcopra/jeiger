/**
 * The Certified Partner Program against a real PostgreSQL with **every**
 * migration applied (TASK-106a · `MON-3`).
 *
 * Real: the store, the five tables and their CHECKs and triggers, `admin_audit`
 * and the **fee engine** (`FeeResolverService` over `fee_schedule`), so the
 * commission is resolved the way production resolves it — the program as the
 * row's partner, the listing's country as its region, the won instant as its
 * date.
 *
 * Faked: the other modules' ports — the flag, the category tree, the listing's
 * facts and the lead (their own suites prove them).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  CertificationPageSchema,
  CertificationSchema,
  CertifiedProgramSchema,
  configKey,
  FairPriceEstimatesSchema,
  ReferralJobListSchema,
  ReferralJobSchema,
  type CertifiedProgramInput,
  type ConfigKey,
  type DomainEventEnvelope,
  type PublicApiLead,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../src/infra/data-rights/data-rights.types.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CertifiedPartnerProgram1789010700000 } from '../../src/migrations/1789010700000-CertifiedPartnerProgram.js';
import { PartnerBilling1789010800000 } from '../../src/migrations/1789010800000-PartnerBilling.js';
import type { ServiceProvidersPort } from '../../src/modules/business/service-providers/service-providers.port.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { PartnerBillingStore } from '../../src/modules/monetization/partners/billing/partner-billing.store.js';
import { CertifiedProgramsService } from '../../src/modules/monetization/partners/certified-programs.service.js';
import { PartnersDataRightsContributor } from '../../src/modules/monetization/partners/partners-data-rights.contributor.js';
import { PartnersStore } from '../../src/modules/monetization/partners/partners.store.js';
import { PartnerRejectedError } from '../../src/modules/monetization/partners/partners.types.js';
import { ReferralJobsService } from '../../src/modules/monetization/partners/referral-jobs.service.js';
import type { BusinessLeadsPort } from '../../src/modules/services/public-api/business-leads.port.js';
import type { CategoryService } from '../../src/modules/taxonomy/categories/category.service.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

const ADMIN = 'a2f1c9d4-0000-4000-8000-000000000001';
const OWNER = 'a2f1c9d4-0000-4000-8000-000000000002';
const PLUMBER = 'b0000000-0000-4000-8000-000000000001';
const BAKERY = 'b0000000-0000-4000-8000-000000000002';
const HOME = 'c0000000-0000-4000-8000-000000000001';
const PLUMBING = 'c0000000-0000-4000-8000-000000000002';
const DRAINS = 'c0000000-0000-4000-8000-000000000003';
const BREAD = 'c0000000-0000-4000-8000-000000000004';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    // oxlint-disable-next-line no-await-in-loop -- in order, once
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

/** The fee resolver's config: every key at its catalogued default. */
const config = {
  async get(key: ConfigKey): Promise<unknown> {
    const fallback = configKey(key)?.default;
    if (fallback !== undefined) return fallback;
    throw new ConfigValueUnavailableError(key);
  },
};

const TREE: Record<string, string[]> = {
  [HOME]: [HOME],
  [PLUMBING]: [HOME, PLUMBING],
  [DRAINS]: [HOME, PLUMBING, DRAINS],
  [BREAD]: [BREAD],
};

const categories = {
  async get(id: string) {
    if (TREE[id] === undefined) throw new Error('no such category');
    return { id };
  },
  async ancestors(id: string) {
    const path = TREE[id];
    if (path === undefined) throw new Error('no such category');
    return path.map((node) => ({ id: node }));
  },
} as unknown as CategoryService;

const listings: Record<string, { categoryIds: string[]; country: string }> = {
  [PLUMBER]: { categoryIds: [DRAINS], country: 'CA' },
  [BAKERY]: { categoryIds: [BREAD], country: 'CA' },
};

const providers: ServiceProvidersPort = {
  async describe(ids) {
    return new Map(
      ids.flatMap((id) => {
        const listing = listings[id];
        return listing === undefined
          ? []
          : [
              [
                id,
                {
                  businessId: id,
                  name: id,
                  published: true,
                  ownerUserId: OWNER,
                  categoryIds: listing.categoryIds,
                  coordinates: null,
                  country: listing.country,
                  timezone: 'America/Toronto',
                },
              ] as const,
            ];
      }),
    );
  },
  // TASK-321 · this suite sends no project, so nothing is ever near.
  async near() {
    return [];
  },
};

const leadCategories = new Map<string, string>();
const leads: BusinessLeadsPort = {
  async get(_businessId, leadId): Promise<PublicApiLead | null> {
    const categoryId = leadCategories.get(leadId);
    return categoryId === undefined ? null : { id: leadId, status: 'won', categoryId };
  },
  async list() {
    return { items: [], nextAfter: null };
  },
};

let flagOn = true;
const flags = { isOn: async () => flagOn } as unknown as FlagsService;

const plumbingProgram: CertifiedProgramInput = {
  categoryId: PLUMBING,
  name: 'Certified Plumbers',
  description: null,
  badgeLabel: 'Certified Plumber',
  criteria: [
    { key: 'licensed', label: 'Holds a current licence' },
    { key: 'insured', label: 'Carries liability insurance' },
  ],
  estimates: [
    {
      key: 'drain_clear',
      label: 'Clear a blocked drain',
      region: 'CA',
      currency: 'CAD',
      lowMinor: 15_000,
      highMinor: 40_000,
    },
  ],
};

let dataSource: DataSource;
let store: PartnersStore;
let programs: CertifiedProgramsService;
let jobs: ReferralJobsService;
let leadCounter = 0;

function wonEvent(businessId: string, leadId: string, change = 'won'): DomainEventEnvelope {
  return {
    id: crypto.randomUUID(),
    version: 1,
    name: 'service_lead.updated',
    occurredAt: '2026-10-01T12:00:00.000Z',
    actor: { type: 'user', id: OWNER },
    subject: { type: 'service_lead', id: leadId },
    payload: {
      leadId,
      projectId: crypto.randomUUID(),
      businessId,
      source: 'direct',
      status: change,
      change,
    },
  } as DomainEventEnvelope;
}

function newLead(categoryId: string): string {
  leadCounter += 1;
  const id = `d0000000-0000-4000-8000-${String(leadCounter).padStart(12, '0')}`;
  leadCategories.set(id, categoryId);
  return id;
}

async function rejection(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof PartnerRejectedError) return error.reason;
    throw error;
  }
  return 'accepted';
}

/** A plumber certified in the plumbing program, ready to earn on referred jobs. */
async function certifiedPlumber(): Promise<{ programId: string; certificationId: string }> {
  const program = await programs.createProgram(plumbingProgram, ADMIN);
  await programs.transitionProgram(program.id, 'open', ADMIN);
  const applied = await programs.apply(PLUMBER, program.id, OWNER);
  await programs.decide(applied.id, { action: 'review', reason: null }, ADMIN);
  await programs.recordAudit(
    applied.id,
    {
      results: [
        { criterionKey: 'licensed', passed: true, note: null },
        { criterionKey: 'insured', passed: true, note: null },
      ],
      note: null,
    },
    ADMIN,
  );
  await programs.decide(applied.id, { action: 'certify', reason: null }, ADMIN);
  return { programId: program.id, certificationId: applied.id };
}

async function feeRow(input: {
  partnerId: string | null;
  region: string | null;
  feeType: 'pct' | 'fixed';
  value: number;
  currency?: string;
  effective?: string;
}): Promise<void> {
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
     VALUES ('referral_commission', $1, $2, $3, $4, $5, $6)`,
    [
      input.region,
      input.partnerId,
      input.effective ?? '2026-01-01',
      input.feeType,
      input.value,
      input.currency ?? 'CAD',
    ],
  );
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    // oxlint-disable-next-line no-await-in-loop -- migrations run in order
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }
}, 300_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // This migration's tables are append-only in part (no TRUNCATE), so each
  // test gets them fresh by taking the migration down and up again — and
  // P106b's partner billing first, whose tables reference these.
  await dataSource.query(`DELETE FROM fee_schedule`);
  const runner = dataSource.createQueryRunner();
  try {
    await new PartnerBilling1789010800000().down(runner);
    await new CertifiedPartnerProgram1789010700000().down(runner);
    await new CertifiedPartnerProgram1789010700000().up(runner);
    await new PartnerBilling1789010800000().up(runner);
  } finally {
    await runner.release();
  }
  flagOn = true;
  store = new PartnersStore(dataSource);
  const audit = new AuditService(dataSource);
  programs = new CertifiedProgramsService(store, audit, flags, categories, providers);
  jobs = new ReferralJobsService(
    store,
    programs,
    audit,
    flags,
    new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      config as never,
    ),
    leads,
    providers,
  );
});

describe('migration', () => {
  it('goes down and up again', async () => {
    const tables = async () =>
      (
        (await dataSource.query(
          `SELECT table_name FROM information_schema.tables
            WHERE table_name IN ('certified_programs', 'certifications', 'certification_audits',
              'referral_jobs', 'referral_commission_entries') ORDER BY table_name`,
        )) as { table_name: string }[]
      ).map((row) => row.table_name);
    expect(await tables()).toHaveLength(5);
    const runner = dataSource.createQueryRunner();
    try {
      await new PartnerBilling1789010800000().down(runner);
      await new CertifiedPartnerProgram1789010700000().down(runner);
      expect(await tables()).toEqual([]);
      await new CertifiedPartnerProgram1789010700000().up(runner);
      await new PartnerBilling1789010800000().up(runner);
      expect(await tables()).toHaveLength(5);
    } finally {
      await runner.release();
    }
  });
});

describe('programs and certification', () => {
  it('keeps one program per category, freezes criteria once open, and audits every write', async () => {
    const program = await programs.createProgram(plumbingProgram, ADMIN);
    expect(program.state).toBe('draft');
    expect(await rejection(programs.createProgram(plumbingProgram, ADMIN))).toBe('conflict');
    expect(
      await rejection(
        programs.createProgram({ ...plumbingProgram, categoryId: crypto.randomUUID() }, ADMIN),
      ),
    ).toBe('invalid');

    await programs.transitionProgram(program.id, 'open', ADMIN);
    const { categoryId: _category, ...fields } = plumbingProgram;
    expect(
      await rejection(
        programs.updateProgram(
          program.id,
          { ...fields, criteria: fields.criteria.slice(0, 1) },
          ADMIN,
        ),
      ),
    ).toBe('frozen');
    const renamed = await programs.updateProgram(
      program.id,
      { ...fields, badgeLabel: 'Pro Plumber' },
      ADMIN,
    );
    expect(renamed.badgeLabel).toBe('Pro Plumber');

    const audit = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_id = $1 ORDER BY at, id`,
      [program.id],
    )) as { action: string }[];
    expect(audit.map((row) => row.action).toSorted()).toEqual(
      [
        'certified_program.create',
        'certified_program.transition',
        'certified_program.update',
      ].toSorted(),
    );
  });

  it('answers fair-price ranges only for an open program', async () => {
    const program = await programs.createProgram(plumbingProgram, ADMIN);
    expect(await rejection(programs.estimates(program.id, 'CA'))).toBe('not_found');
    await programs.transitionProgram(program.id, 'open', ADMIN);
    expect((await programs.estimates(program.id, 'CA')).estimates).toHaveLength(1);
    expect((await programs.estimates(program.id, 'US')).estimates).toEqual([]);
  });

  it('admits only an eligible business, once, and certifies only after a passing audit', async () => {
    const program = await programs.createProgram(plumbingProgram, ADMIN);
    expect(await rejection(programs.apply(PLUMBER, program.id, OWNER))).toBe('not_open');
    await programs.transitionProgram(program.id, 'open', ADMIN);

    flagOn = false;
    expect(await rejection(programs.apply(PLUMBER, program.id, OWNER))).toBe('switched_off');
    flagOn = true;
    // A bakery is not under Plumbing; a drains business is (a narrower category).
    expect(await rejection(programs.apply(BAKERY, program.id, OWNER))).toBe('not_eligible');
    expect((await programs.programsFor(PLUMBER)).map((row) => row.id)).toEqual([program.id]);
    expect(await programs.programsFor(BAKERY)).toEqual([]);

    const applied = await programs.apply(PLUMBER, program.id, OWNER);
    expect(applied.state).toBe('applied');
    expect(await rejection(programs.apply(PLUMBER, program.id, OWNER))).toBe('conflict');

    expect(
      await rejection(programs.decide(applied.id, { action: 'certify', reason: null }, ADMIN)),
    ).toBe('invalid_transition');
    await programs.decide(applied.id, { action: 'review', reason: null }, ADMIN);
    expect(
      await rejection(programs.decide(applied.id, { action: 'certify', reason: null }, ADMIN)),
    ).toBe('audit_required');
    expect(
      await rejection(
        programs.recordAudit(
          applied.id,
          { results: [{ criterionKey: 'licensed', passed: true, note: null }], note: null },
          ADMIN,
        ),
      ),
    ).toBe('invalid');

    await programs.recordAudit(
      applied.id,
      {
        results: [
          { criterionKey: 'licensed', passed: true, note: null },
          { criterionKey: 'insured', passed: false, note: 'expired policy' },
        ],
        note: null,
      },
      ADMIN,
    );
    expect(
      await rejection(programs.decide(applied.id, { action: 'certify', reason: null }, ADMIN)),
    ).toBe('audit_required');
    await programs.recordAudit(
      applied.id,
      {
        results: [
          { criterionKey: 'licensed', passed: true, note: null },
          { criterionKey: 'insured', passed: true, note: 'renewed' },
        ],
        note: 'second visit',
      },
      ADMIN,
    );
    const certified = await programs.decide(applied.id, { action: 'certify', reason: null }, ADMIN);
    // What the routes answer is what the contracts' strict schemas read (P51's drift rule).
    CertificationSchema.parse(certified);
    CertifiedProgramSchema.parse(await programs.getProgram(program.id));
    FairPriceEstimatesSchema.parse(await programs.estimates(program.id, 'CA'));
    // The admin list is a keyset page (TASK-106f's console reads it with this schema).
    CertificationPageSchema.parse(
      await programs.listCertifications({
        programId: program.id,
        state: null,
        after: null,
        limit: 10,
      }),
    );
    expect(certified.state).toBe('certified');
    expect(certified.audits.map((audit) => audit.passed)).toEqual([false, true]);
    expect(await programs.certifiedAmong([PLUMBER, BAKERY])).toEqual(new Set([PLUMBER]));
    // TASK-106o · q1101: the page and the search card show the program's own label.
    expect(await programs.certifiedProgramsAmong([PLUMBER, BAKERY])).toEqual(
      new Map([[PLUMBER, [{ programId: program.id, badgeLabel: program.badgeLabel }]]]),
    );

    await programs.decide(applied.id, { action: 'suspend', reason: 'complaints' }, ADMIN);
    expect(await programs.certifiedAmong([PLUMBER])).toEqual(new Set());
    expect(await programs.certifiedProgramsAmong([PLUMBER])).toEqual(new Map());
    await programs.decide(applied.id, { action: 'reinstate', reason: null }, ADMIN);
    expect(await programs.certifiedAmong([PLUMBER])).toEqual(new Set([PLUMBER]));

    // Withdrawing frees the place: a new application is a new row.
    await programs.withdraw(PLUMBER, applied.id);
    expect(await programs.certifiedAmong([PLUMBER])).toEqual(new Set());
    const again = await programs.apply(PLUMBER, program.id, OWNER);
    expect(again.id).not.toBe(applied.id);
    expect(await rejection(programs.withdraw(BAKERY, again.id))).toBe('not_found');
  });

  it('refuses to edit or delete an audit', async () => {
    const { certificationId } = await certifiedPlumber();
    await expect(
      dataSource.query(
        `UPDATE certification_audits SET passed = false WHERE certification_id = $1`,
        [certificationId],
      ),
    ).rejects.toThrow(/append-only/u);
    await expect(
      dataSource.query(`DELETE FROM certification_audits WHERE certification_id = $1`, [
        certificationId,
      ]),
    ).rejects.toThrow(/append-only/u);
  });
});

describe('referred jobs and the commission engine', () => {
  it('opens one job for a certified member’s won lead, under the most specific program', async () => {
    const { programId } = await certifiedPlumber();
    const lead = newLead(DRAINS);

    expect(await jobs.openFromLeadEvent(wonEvent(PLUMBER, lead, 'quoted'))).toEqual({
      outcome: 'ignored',
      why: 'not_won',
    });
    const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, lead));
    expect(opened.outcome).toBe('opened');
    if (opened.outcome !== 'opened') return;
    expect(opened.job.programId).toBe(programId);
    expect(opened.job.region).toBe('CA');
    expect(opened.job.state).toBe('awaiting_value');
    expect(await jobs.openFromLeadEvent(wonEvent(PLUMBER, lead))).toEqual({
      outcome: 'ignored',
      why: 'duplicate',
    });

    expect(await jobs.openFromLeadEvent(wonEvent(BAKERY, newLead(BREAD)))).toEqual({
      outcome: 'ignored',
      why: 'not_certified',
    });
    expect(await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(BREAD)))).toEqual({
      outcome: 'ignored',
      why: 'no_program',
    });
    flagOn = false;
    expect(await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)))).toEqual({
      outcome: 'ignored',
      why: 'switched_off',
    });
  });

  it('fixes the program’s fee row on the first report, then charges and claws back the difference', async () => {
    const { programId } = await certifiedPlumber();
    // A region-wide row and a program-specific one: the program's (partner) wins.
    await feeRow({ partnerId: null, region: 'CA', feeType: 'pct', value: 500 });
    await feeRow({ partnerId: programId, region: 'CA', feeType: 'pct', value: 1_000 });

    const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)));
    if (opened.outcome !== 'opened') throw new Error('no job');
    const jobId = opened.job.id;

    const reported = await jobs.report(
      PLUMBER,
      jobId,
      { valueMinor: 200_000, currency: 'CAD' },
      OWNER,
    );
    expect(reported.priced).toBe(true);
    expect(reported.commissionMinor).toBe(20_000);
    expect(reported.entries.map((entry) => [entry.kind, entry.cause, entry.amountMinor])).toEqual([
      ['charge', 'reported', 20_000],
    ]);

    // The schedule changes; the job's terms do not.
    await dataSource.query(`UPDATE fee_schedule SET active = false WHERE partner_id = $1`, [
      programId,
    ]);
    await feeRow({ partnerId: programId, region: 'CA', feeType: 'pct', value: 3_000 });

    const revised = await jobs.report(
      PLUMBER,
      jobId,
      { valueMinor: 150_000, currency: 'CAD' },
      OWNER,
    );
    expect(revised.commissionMinor).toBe(15_000);
    expect(revised.entries.at(-1)).toMatchObject({
      kind: 'clawback',
      cause: 'revised',
      amountMinor: 5_000,
    });

    expect(
      await rejection(jobs.report(PLUMBER, jobId, { valueMinor: 150_000, currency: 'USD' }, OWNER)),
    ).toBe('invalid');
    expect(
      await rejection(jobs.report(BAKERY, jobId, { valueMinor: 1, currency: 'CAD' }, OWNER)),
    ).toBe('not_found');

    // A dispute: the value is frozen while it is open; upheld at zero claws back everything.
    const disputed = await jobs.dispute(PLUMBER, jobId, 'the customer cancelled');
    expect(disputed.state).toBe('disputed');
    expect(
      await rejection(jobs.report(PLUMBER, jobId, { valueMinor: 1, currency: 'CAD' }, OWNER)),
    ).toBe('invalid_transition');
    const upheld = await jobs.resolve(
      jobId,
      { outcome: 'upheld', valueMinor: 0, note: 'confirmed with the customer' },
      ADMIN,
    );
    expect(upheld.state).toBe('reported');
    ReferralJobSchema.parse(upheld);
    ReferralJobListSchema.parse(await jobs.jobsOfBusiness(PLUMBER, { after: null, limit: 10 }));
    expect(upheld.commissionMinor).toBe(0);
    expect(upheld.entries.at(-1)).toMatchObject({
      kind: 'clawback',
      cause: 'dispute_upheld',
      amountMinor: 15_000,
    });

    // A rejected dispute moves nothing.
    await jobs.report(PLUMBER, jobId, { valueMinor: 50_000, currency: 'CAD' }, OWNER);
    await jobs.dispute(PLUMBER, jobId, 'too high');
    const rejected = await jobs.resolve(
      jobId,
      { outcome: 'rejected', valueMinor: null, note: 'stands' },
      ADMIN,
    );
    expect(rejected.commissionMinor).toBe(5_000);
    expect(
      rejected.entries.reduce(
        (sum, e) => sum + (e.kind === 'charge' ? e.amountMinor : -e.amountMinor),
        0,
      ),
    ).toBe(5_000);

    const [row] = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_type = 'referral_job' AND entity_id = $1 LIMIT 1`,
      [jobId],
    )) as { action: string }[];
    expect(row?.action).toBe('referral_job.dispute_resolve');
  });

  it('caps a fixed fee at the job’s value', async () => {
    const { programId } = await certifiedPlumber();
    await feeRow({ partnerId: programId, region: 'CA', feeType: 'fixed', value: 5_000 });
    const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)));
    if (opened.outcome !== 'opened') throw new Error('no job');
    const cheap = await jobs.report(
      PLUMBER,
      opened.job.id,
      { valueMinor: 3_000, currency: 'CAD' },
      OWNER,
    );
    expect(cheap.commissionMinor).toBe(3_000);
    const dear = await jobs.report(
      PLUMBER,
      opened.job.id,
      { valueMinor: 90_000, currency: 'CAD' },
      OWNER,
    );
    expect(dear.commissionMinor).toBe(5_000);
  });

  it('fixes an unpriced job as unpriced, even after a row is written', async () => {
    const { programId } = await certifiedPlumber();
    const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)));
    if (opened.outcome !== 'opened') throw new Error('no job');
    const reported = await jobs.report(
      PLUMBER,
      opened.job.id,
      { valueMinor: 80_000, currency: 'CAD' },
      OWNER,
    );
    expect(reported).toMatchObject({ priced: false, commissionMinor: 0, entries: [] });
    await feeRow({ partnerId: programId, region: 'CA', feeType: 'pct', value: 1_000 });
    const revised = await jobs.report(
      PLUMBER,
      opened.job.id,
      { valueMinor: 90_000, currency: 'CAD' },
      OWNER,
    );
    expect(revised).toMatchObject({ priced: false, commissionMinor: 0 });
  });

  it('fixes a job unpriced when the row prices in another currency', async () => {
    const { programId } = await certifiedPlumber();
    await feeRow({
      partnerId: programId,
      region: 'CA',
      feeType: 'pct',
      value: 1_000,
      currency: 'USD',
    });
    const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)));
    if (opened.outcome !== 'opened') throw new Error('no job');
    const reported = await jobs.report(
      PLUMBER,
      opened.job.id,
      { valueMinor: 80_000, currency: 'CAD' },
      OWNER,
    );
    expect(reported).toMatchObject({ priced: false, commissionMinor: 0 });
  });

  it('holds the fee terms and the entries in the database, past the service', async () => {
    const { programId } = await certifiedPlumber();
    await feeRow({ partnerId: programId, region: 'CA', feeType: 'pct', value: 1_000 });
    const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)));
    if (opened.outcome !== 'opened') throw new Error('no job');
    await jobs.report(PLUMBER, opened.job.id, { valueMinor: 10_000, currency: 'CAD' }, OWNER);

    await expect(
      dataSource.query(`UPDATE referral_jobs SET fee_terms_json = NULL WHERE id = $1`, [
        opened.job.id,
      ]),
    ).rejects.toThrow(/fixed at the first report/u);
    await expect(
      dataSource.query(
        `UPDATE referral_commission_entries SET amount_minor = 1 WHERE job_id = $1`,
        [opened.job.id],
      ),
    ).rejects.toThrow(/append-only/u);
    // P106b's statement lines reference the entries, so the trigger is reached with them.
    await expect(
      dataSource.query(`TRUNCATE referral_commission_entries, partner_statement_lines`),
    ).rejects.toThrow(/append-only/u);
    await expect(
      dataSource.query(`UPDATE referral_jobs SET value_minor = NULL WHERE id = $1`, [
        opened.job.id,
      ]),
    ).rejects.toThrow(/referral_jobs_/u);
  });

  it('pages a business’s own jobs and the dispute queue', async () => {
    await certifiedPlumber();
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- three jobs, in order
      const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)));
      if (opened.outcome === 'opened') ids.push(opened.job.id);
    }
    const first = await jobs.jobsOfBusiness(PLUMBER, { after: null, limit: 2 });
    expect(first.items).toHaveLength(2);
    const second = await jobs.jobsOfBusiness(PLUMBER, { after: first.nextAfter, limit: 2 });
    expect(second.items).toHaveLength(1);
    expect(second.nextAfter).toBe(null);
    expect([...first.items, ...second.items].map((job) => job.id).toSorted()).toEqual(
      ids.toSorted(),
    );
    expect((await jobs.jobsOfBusiness(BAKERY, { after: null, limit: 10 })).items).toEqual([]);

    const [one] = ids as [string];
    await jobs.report(PLUMBER, one, { valueMinor: 1_000, currency: 'CAD' }, OWNER);
    await jobs.dispute(PLUMBER, one, 'wrong job');
    expect(
      (await jobs.list({ state: 'disputed', after: null, limit: 10 })).items.map((job) => job.id),
    ).toEqual([one]);
  });
});

describe('data rights', () => {
  it('detaches an erased member of staff and keeps the business’s obligations', async () => {
    const { programId } = await certifiedPlumber();
    await feeRow({ partnerId: programId, region: 'CA', feeType: 'pct', value: 1_000 });
    const opened = await jobs.openFromLeadEvent(wonEvent(PLUMBER, newLead(DRAINS)));
    if (opened.outcome !== 'opened') throw new Error('no job');
    await jobs.report(PLUMBER, opened.job.id, { valueMinor: 10_000, currency: 'CAD' }, OWNER);

    let contributor: DataRightsContributor | undefined;
    const registry = {
      register: (registered: DataRightsContributor) => {
        contributor = registered;
      },
    } as unknown as DataRightsRegistry;
    new PartnersDataRightsContributor(
      registry,
      store,
      new PartnerBillingStore(dataSource),
    ).onModuleInit();
    if (contributor?.name !== 'certified_partners') throw new Error('not registered');

    const exported = (await contributor.exportFor(OWNER)) as {
      applications: unknown[];
      valueReports: unknown[];
    };
    expect(exported.applications).toHaveLength(1);
    expect(exported.valueReports).toHaveLength(1);

    expect(await contributor.erase(OWNER)).toEqual({
      removed: {},
      retained: {
        'certifications.applied_by': 1,
        'referral_jobs.reported_by': 1,
        'partner_billing_accounts.billing_user_id': 0,
        'partner_statements.billing_user_id': 0,
      },
    });
    expect(await contributor.erase(OWNER)).toEqual({
      removed: {},
      retained: {
        'certifications.applied_by': 0,
        'referral_jobs.reported_by': 0,
        'partner_billing_accounts.billing_user_id': 0,
        'partner_statements.billing_user_id': 0,
      },
    });
    const job = await jobs.get(opened.job.id);
    expect(job.commissionMinor).toBe(1_000);
    expect(await programs.certifiedAmong([PLUMBER])).toEqual(new Set([PLUMBER]));
  });
});
