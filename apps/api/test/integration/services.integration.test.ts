/* oxlint-disable no-await-in-loop -- steps here run in the order the assertions depend on. */
/**
 * Request a Quote end to end against PostgreSQL + PostGIS (P80 · `SVC-1`;
 * feature map §21; ADR-088).
 *
 * The store's SQL is what these prove: `UNIQUE (project_id, business_id)` holds
 * under a race, Nearby Jobs' geography query honours the radius, the category
 * path, the opt-in, the expiry, the cap and what a business already holds; a
 * first response is recorded once through the conditional update; a
 * questionnaire write bumps its version and writes `admin_audit` in the same
 * transaction; the CHECKs refuse the rows the schemas refuse; an appointment
 * slot is held under the per-business advisory lock against concurrent
 * requests; an expired project is settled; and erasure removes a consumer's
 * projects with everything hanging off them.
 *
 * What is faked is what belongs to other modules: the listing facts
 * (`SERVICE_PROVIDERS`), `can()`, RBAC, the inbox threads, notifications, the
 * event bus, flags, the category tree and the eligibility registry.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateServices1789006100000 } from '../../src/migrations/1789006100000-CreateServices.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { AppointmentProviderRegistry } from '../../src/modules/services/appointments/appointment-providers.js';
import { AppointmentService } from '../../src/modules/services/appointments/appointment.service.js';
import { LeadRouter } from '../../src/modules/services/leads/lead-router.service.js';
import { LeadService } from '../../src/modules/services/leads/lead.service.js';
import {
  ProjectService,
  type ServiceCaller,
} from '../../src/modules/services/projects/project.service.js';
import { QuestionnaireService } from '../../src/modules/services/questionnaires/questionnaire.service.js';
import { ServicesAnnouncer } from '../../src/modules/services/services.announcer.js';
import { ServicesDataRightsContributor } from '../../src/modules/services/services-data-rights.contributor.js';
import { ServicesRejectedError } from '../../src/modules/services/services.errors.js';
import { ServicesStore } from '../../src/modules/services/services.store.js';
import { ServiceTargetsService } from '../../src/modules/services/targets/service-targets.service.js';
import {
  FakeEvents,
  FakeNotifications,
  FakeProviders,
  FakeRbac,
  FakeResolver,
  FakeThreads,
  fakeConfig,
} from '../modules/services/support/services-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const HOME = '80808080-bbbb-4bbb-8bbb-000000000001';
const PAINTERS = '80808080-bbbb-4bbb-8bbb-000000000002';
const MOVERS = '80808080-bbbb-4bbb-8bbb-000000000003';
const CONSUMER = '80808080-cccc-4ccc-8ccc-000000000001';
const OTHER_CONSUMER = '80808080-cccc-4ccc-8ccc-000000000002';
const ADMIN = '80808080-cccc-4ccc-8ccc-000000000003';
const MEMBER = '80808080-cccc-4ccc-8ccc-000000000004';

/** Islington, and places at known distances from it. */
const ISLINGTON = { latitude: 51.5362, longitude: -0.1033 };
const CAMDEN = { latitude: 51.539, longitude: -0.1426 }; // ~2.7 km
const BRIGHTON = { latitude: 50.8225, longitude: -0.1372 }; // ~79 km

let dataSource: DataSource;
let store: ServicesStore;
let providers: FakeProviders;
let resolver: FakeResolver;
let threads: FakeThreads;
let projects: ProjectService;
let leads: LeadService;
let appointments: AppointmentService;
let questionnaires: QuestionnaireService;
let erasure: { erase: (userId: string) => Promise<unknown> };
let targets: ServiceTargetsService;
let announcer: ServicesAnnouncer;

const caller = (userId = CONSUMER): ServiceCaller => ({ userId, country: 'GB', flags: {} });

let businessSeq = 0;
function business(overrides: Parameters<FakeProviders['add']>[0] | Record<string, never> = {}) {
  businessSeq += 1;
  const businessId =
    'businessId' in overrides
      ? overrides.businessId
      : `80808080-dddd-4ddd-8ddd-${String(businessSeq).padStart(12, '0')}`;
  return providers.add({
    categoryIds: [HOME, PAINTERS],
    coordinates: ISLINGTON,
    ...overrides,
    businessId,
  });
}

async function accept(businessId: string, extra: Record<string, unknown> = {}) {
  await store.putSettings({
    businessId,
    acceptingLeads: true,
    nearbyJobs: true,
    appointmentMode: 'off',
    bookingUrl: null,
    slotMinutes: null,
    windows: {},
    updatedBy: null,
    ...extra,
  });
}

async function draft(userId = CONSUMER, overrides: Record<string, unknown> = {}) {
  return projects.createDraft(caller(userId), {
    categoryId: PAINTERS,
    title: 'Paint the hallway',
    description: 'Hallway, stairs and landing.',
    timing: 'flexible',
    location: { coordinates: ISLINGTON, label: 'Islington, N1' },
    ...overrides,
  });
}

async function rejection(work: Promise<unknown>): Promise<ServicesRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ServicesRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  // `DROP SCHEMA` took PostGIS with it (the P65 note).
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  for (const Migration of [CreateConfigAndAdminAudit1789000000000, CreateServices1789006100000]) {
    await new Migration().up(runner);
  }
  await runner.release();
}, 120_000);

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query('ALTER TABLE admin_audit DISABLE TRIGGER USER');
  await dataSource.query(
    `TRUNCATE service_appointments, service_project_updates, service_quotes, service_leads,
              service_projects, service_settings, service_questionnaires, admin_audit CASCADE`,
  );
  await dataSource.query('ALTER TABLE admin_audit ENABLE TRIGGER USER');

  store = new ServicesStore(dataSource);
  providers = new FakeProviders();
  resolver = new FakeResolver();
  threads = new FakeThreads();
  const rbac = new FakeRbac();
  const config = fakeConfig();
  const flags = { isOn: async () => true };
  const modes = { eligible: async () => ({ eligible: true }) };
  const paths = new Map([
    [HOME, [HOME]],
    [PAINTERS, [HOME, PAINTERS]],
    [MOVERS, [HOME, MOVERS]],
  ]);
  const categories = {
    get: async (id: string) => ({ id, kind: 'business', status: 'active' }),
    ancestors: async (id: string) =>
      (paths.get(id) ?? []).map((node) => ({ id: node, kind: 'business', name: node, slug: node })),
  };
  const media = { mediaIdsFor: async () => [] };
  announcer = new ServicesAnnouncer(
    new FakeEvents() as never,
    new FakeNotifications() as never,
    config as never,
    threads as never,
  );
  targets = new ServiceTargetsService(providers as never, store, resolver as never, rbac as never);
  questionnaires = new QuestionnaireService(
    store,
    categories as never,
    new AuditService(dataSource),
  );
  const router = new LeadRouter(store, announcer, recordingQueue() as never);
  projects = new ProjectService(
    store,
    questionnaires,
    targets,
    router,
    announcer,
    config as never,
    flags as never,
    modes as never,
    media as never,
  );
  leads = new LeadService(store, projects, targets, router, announcer, config as never);
  appointments = new AppointmentService(
    store,
    targets,
    new AppointmentProviderRegistry(),
    announcer,
    config as never,
    flags as never,
  );
  const registered: { erase: (userId: string) => Promise<unknown> }[] = [];
  new ServicesDataRightsContributor(
    { register: (entry: never) => registered.push(entry) } as never,
    store,
  ).onModuleInit();
  erasure = registered[0]!;
});

/**
 * `QueueService`, recording. P84b's lead summary is enqueued after a lead's
 * thread opens, and nothing in this suite drains it — the job is
 * `test/modules/services/lead-summary.test.ts`'s.
 */
function recordingQueue() {
  const added: { queue: string; name: string; data: unknown }[] = [];
  return {
    added,
    add: async (queue: string, name: string, data: unknown) => {
      added.push({ queue, name, data });
    },
  };
}

describe('leads on the real tables', () => {
  it('delivers once per business under concurrent sends — the unique key is the last word', async () => {
    const a = business();
    await accept(a.businessId);
    const project = await draft();
    await projects.send(caller(), project.id, { businessIds: [], nearbyOptIn: true });

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, async () =>
        projects.send(caller(), project.id, { businessIds: [a.businessId] }),
      ),
    );
    const delivered = results.flatMap((result) =>
      result.status === 'fulfilled' ? result.value.delivered : [],
    );
    expect(delivered).toEqual([a.businessId]);
    const rows = await dataSource.query(
      `SELECT count(*)::int AS n FROM service_leads WHERE project_id = $1`,
      [project.id],
    );
    expect(rows[0].n).toBe(1);
  });

  it('stores the point rounded and freezes the category path', async () => {
    const project = await draft(CONSUMER, {
      location: {
        coordinates: { latitude: 51.536_249, longitude: -0.103_349 },
        label: 'Islington',
      },
    });
    const [row] = await dataSource.query(
      `SELECT ST_Y(geom) AS lat, ST_X(geom) AS lon, category_path FROM service_projects WHERE id = $1`,
      [project.id],
    );
    expect(Number(row.lat)).toBe(51.536);
    expect(Number(row.lon)).toBe(-0.103);
    expect(row.category_path).toEqual([HOME, PAINTERS]);
  });

  it('records the first response once, whatever answers second', async () => {
    const a = business();
    await accept(a.businessId);
    const project = await draft();
    await projects.send(caller(), project.id, { businessIds: [a.businessId] });
    const [lead] = await store.leadsOfProject(project.id);

    const first = new Date(lead!.deliveredAt.getTime() + 12 * 60_000);
    expect(await store.markFirstResponse(lead!.id, first, 'message')).toBe(true);
    expect(await store.markFirstResponse(lead!.id, new Date(), 'quote')).toBe(false);
    const again = await store.findLead(lead!.id);
    expect(again).toMatchObject({ firstResponseAt: first, respondedVia: 'message' });

    // The quote still stands; the response it records was already taken.
    await leads.quote(
      a.businessId,
      lead!.id,
      {
        priceType: 'range',
        amountMinor: 30_000,
        maxAmountMinor: 40_000,
        currency: 'GBP',
        message: 'Two days.',
      },
      MEMBER,
    );
    expect(await store.findLead(lead!.id)).toMatchObject({
      status: 'quoted',
      respondedVia: 'message',
    });
    const metrics = await leads.metrics(a.businessId);
    expect(metrics).toMatchObject({ leads: 1, counted: 1, responded: 1, enoughData: false });
  });
});

describe('Nearby Jobs', () => {
  it('offers open, opted-in projects within the radius and under the business’s categories, nearest first', async () => {
    // Filed under Painters alone: a business under the parent would see Movers' projects too.
    const here = business({
      businessId: '80808080-eeee-4eee-8eee-000000000001',
      coordinates: ISLINGTON,
      categoryIds: [PAINTERS],
    });
    await accept(here.businessId);
    // In range, opted in, painters: offered.
    const near = await draft(CONSUMER, { location: { coordinates: CAMDEN, label: 'Camden' } });
    await projects.send(caller(), near.id, { businessIds: [], nearbyOptIn: true });
    const nearer = await draft(OTHER_CONSUMER, {
      location: { coordinates: ISLINGTON, label: 'Islington' },
    });
    await projects.send(caller(OTHER_CONSUMER), nearer.id, { businessIds: [], nearbyOptIn: true });
    // Too far.
    const far = await draft(CONSUMER, { location: { coordinates: BRIGHTON, label: 'Brighton' } });
    await projects.send(caller(), far.id, { businessIds: [], nearbyOptIn: true });
    // Another category.
    const movers = await draft(CONSUMER, { categoryId: MOVERS });
    await projects.send(caller(), movers.id, { businessIds: [], nearbyOptIn: true });
    // Not opted in (sent directly to somebody else).
    const other = business();
    await accept(other.businessId);
    const direct = await draft(CONSUMER);
    await projects.send(caller(), direct.id, { businessIds: [other.businessId] });
    // Expired.
    const stale = await draft(CONSUMER);
    await projects.send(caller(), stale.id, { businessIds: [], nearbyOptIn: true });
    await dataSource.query(
      `UPDATE service_projects SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [stale.id],
    );

    const jobs = await leads.nearby(here.businessId, { limit: 20, offset: 0 });
    expect(jobs.map((job) => job.projectId)).toEqual([nearer.id, near.id]);
    expect(jobs[0]!.distanceKm).toBe(0);
    expect(jobs[1]!.distanceKm).toBeGreaterThan(2);
    expect(jobs[1]!.distanceKm).toBeLessThan(4);
    expect(jobs[1]).toMatchObject({ locationLabel: 'Camden', leadsRemaining: 5 });
    // The business's view carries no coordinates and no answers.
    expect(Object.keys(jobs[0]!)).not.toContain('coordinates');

    // Claiming one takes it off the list; a far one cannot be claimed.
    const lead = await leads.claim(here.businessId, near.id, MEMBER);
    expect(lead.source).toBe('nearby');
    expect(
      (await leads.nearby(here.businessId, { limit: 20, offset: 0 })).map((job) => job.projectId),
    ).toEqual([nearer.id]);
    expect((await rejection(leads.claim(here.businessId, far.id, MEMBER))).reason).toBe(
      'not_nearby',
    );
  });

  it('closes a project to Nearby Jobs once it has taken its cap', async () => {
    const project = await draft();
    await projects.send(caller(), project.id, { businessIds: [], nearbyOptIn: true });
    const claimants = Array.from({ length: 6 }, () => business());
    for (const claimant of claimants) await accept(claimant.businessId);

    // As above: pause after counting the project's leads, so only the project's
    // row lock can stop six claims all counting four.
    const slow = Object.create(store) as ServicesStore;
    slow.leadsOfProject = async (...args: Parameters<ServicesStore['leadsOfProject']>) => {
      const held = await store.leadsOfProject(...args);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return held;
    };
    const router = new LeadRouter(slow, announcer, recordingQueue() as never);
    const racing = new LeadService(
      slow,
      projects,
      targets,
      router,
      announcer,
      fakeConfig() as never,
    );
    const outcomes = await Promise.allSettled(
      claimants.map(async (claimant) => racing.claim(claimant.businessId, project.id, MEMBER)),
    );
    const taken = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    // `maxNearbyLeadsPerProject` is 5 by default; the sixth is refused under the project lock.
    expect(taken).toHaveLength(5);
    const refused = outcomes.find(
      (outcome) => outcome.status === 'rejected',
    ) as PromiseRejectedResult;
    expect((refused.reason as ServicesRejectedError).reason).toBe('nearby_full');
  });
});

describe('the questionnaire', () => {
  it('bumps its version and is audited in the same transaction', async () => {
    const questions = [
      { key: 'rooms', type: 'number', label: 'Rooms', required: true, min: 1, max: 30 },
    ];
    const first = await questionnaires.put(PAINTERS, { questions, active: true }, ADMIN);
    const second = await questionnaires.put(PAINTERS, { questions, active: true }, ADMIN);
    expect([first.version, second.version]).toEqual([1, 2]);
    const audit = await dataSource.query(
      `SELECT action, entity_id FROM admin_audit WHERE entity_type = 'service_questionnaire' ORDER BY at`,
    );
    expect(audit).toHaveLength(2);
    expect(audit[0].action).toBe('services.questionnaire.put');

    const project = await draft(CONSUMER, { answers: { rooms: 3 } });
    expect(project.questions[0]).toMatchObject({ key: 'rooms', type: 'number', max: 30 });
    // A later edit does not change what the stored answer was asked against.
    await questionnaires.put(
      PAINTERS,
      { questions: [{ ...questions[0], max: 5 }], active: true },
      ADMIN,
    );
    expect((await projects.get(CONSUMER, project.id)).questions[0]).toMatchObject({ max: 30 });
  });
});

describe('the constraints', () => {
  it('refuses a quote row whose shape its schema refuses', async () => {
    const a = business();
    await accept(a.businessId);
    const project = await draft();
    await projects.send(caller(), project.id, { businessIds: [a.businessId] });
    const [lead] = await store.leadsOfProject(project.id);
    await expect(
      dataSource.query(
        `INSERT INTO service_quotes (lead_id, business_id, price_type, amount_minor, currency, message, valid_until)
         VALUES ($1, $2, 'range', 100, 'GBP', 'x', now())`,
        [lead!.id, a.businessId],
      ),
    ).rejects.toThrow(/service_quotes_shape_check/);
    await expect(
      dataSource.query(`UPDATE service_leads SET first_response_at = now() WHERE id = $1`, [
        lead!.id,
      ]),
    ).rejects.toThrow(/service_leads_response_pair_check/);
    await expect(
      dataSource.query(`UPDATE service_projects SET status = 'draft' WHERE id = $1`, [project.id]),
    ).rejects.toThrow(/service_projects_opened_check/);
  });
});

describe('appointments', () => {
  it('holds a slot against concurrent requests: exactly one is requested', async () => {
    const a = business();
    const windows = Object.fromEntries(
      ['0', '1', '2', '3', '4', '5', '6'].map((d) => [d, [{ opens: '09:00', closes: '17:00' }]]),
    );
    await accept(a.businessId, { appointmentMode: 'jeiger', slotMinutes: 60, windows });
    const { slots } = await appointments.options(a.businessId, {});
    const slot = slots[0]!;

    // `Promise.all` makes requests concurrent, not simultaneous (the P57 note):
    // a store that pauses after reading the held slots, inside the transaction,
    // forces every request to have read before any inserts — unless the
    // calendar lock serialises them, which is the thing under test.
    const slow = Object.create(store) as ServicesStore;
    slow.holdingBetween = async (...args: Parameters<ServicesStore['holdingBetween']>) => {
      const held = await store.holdingBetween(...args);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return held;
    };
    const racing = new AppointmentService(
      slow,
      targets,
      new AppointmentProviderRegistry(),
      announcer,
      fakeConfig() as never,
      { isOn: async () => true } as never,
    );
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, async (_, index) =>
        racing.request(
          `80808080-ffff-4fff-8fff-00000000000${index}`,
          a.businessId,
          { startsAt: slot },
          {},
        ),
      ),
    );
    const invariant = await dataSource.query(
      `SELECT count(*)::int AS n FROM service_appointments WHERE business_id = $1 AND starts_at = $2`,
      [a.businessId, slot],
    );
    expect(invariant[0].n).toBe(1);
    const refusals = outcomes.filter((outcome) => outcome.status === 'rejected');
    for (const refusal of refusals) {
      expect(((refusal as PromiseRejectedResult).reason as ServicesRejectedError).details).toEqual({
        slot: 'taken',
      });
    }
  });
});

describe('expiry and erasure', () => {
  it('settles an expired project and its open leads on the next read', async () => {
    const a = business();
    await accept(a.businessId);
    const project = await draft();
    await projects.send(caller(), project.id, { businessIds: [a.businessId] });
    await dataSource.query(
      `UPDATE service_projects SET expires_at = now() - interval '1 hour' WHERE id = $1`,
      [project.id],
    );
    expect((await projects.get(CONSUMER, project.id)).status).toBe('expired');
    const [lead] = await store.leadsOfProject(project.id);
    expect(lead!.status).toBe('lost');
  });

  it('erases a consumer’s projects with their leads, quotes and updates, and detaches their appointments', async () => {
    const a = business();
    const windows = Object.fromEntries(
      ['0', '1', '2', '3', '4', '5', '6'].map((d) => [d, [{ opens: '09:00', closes: '17:00' }]]),
    );
    await accept(a.businessId, { appointmentMode: 'jeiger', slotMinutes: 60, windows });
    const project = await draft();
    await projects.send(caller(), project.id, { businessIds: [a.businessId] });
    const [lead] = await store.leadsOfProject(project.id);
    await leads.quote(
      a.businessId,
      lead!.id,
      { priceType: 'on_site', message: 'Need to see it.' },
      MEMBER,
    );
    await projects.broadcast(caller(), project.id, 'Stairs are narrow.');
    const { slots } = await appointments.options(a.businessId, {});
    await appointments.request(
      CONSUMER,
      a.businessId,
      { startsAt: slots[0]!, note: 'Ring twice' },
      {},
    );

    await erasure.erase(CONSUMER);

    for (const table of [
      'service_projects',
      'service_leads',
      'service_quotes',
      'service_project_updates',
    ]) {
      const [row] = await dataSource.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(row.n, table).toBe(0);
    }
    const [appointment] = await dataSource.query(`SELECT user_id, note FROM service_appointments`);
    expect(appointment).toEqual({ user_id: null, note: null });
  });
});
