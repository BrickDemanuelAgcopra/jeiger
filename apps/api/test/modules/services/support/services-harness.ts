/**
 * The services module's real classes, wired over the fakes (P80). Every test
 * builds one harness and drives the services the controllers call.
 */

import type { CategoryPathNode } from '../../../../src/modules/taxonomy/categories/category.store.js';
import { AppointmentProviderRegistry } from '../../../../src/modules/services/appointments/appointment-providers.js';
import { AppointmentService } from '../../../../src/modules/services/appointments/appointment.service.js';
import { LeadRouter } from '../../../../src/modules/services/leads/lead-router.service.js';
import { LeadCreditService } from '../../../../src/modules/services/leads/lead-credit.service.js';
import { LeadService } from '../../../../src/modules/services/leads/lead.service.js';
import {
  ProjectService,
  type ServiceCaller,
} from '../../../../src/modules/services/projects/project.service.js';
import { QuestionnaireService } from '../../../../src/modules/services/questionnaires/questionnaire.service.js';
import { ServicesAnnouncer } from '../../../../src/modules/services/services.announcer.js';
import { ServicesMessageListener } from '../../../../src/modules/services/services.listener.js';
import { ServiceTargetsService } from '../../../../src/modules/services/targets/service-targets.service.js';
import {
  FakeEvents,
  FakeNotifications,
  FakeProviders,
  FakeRbac,
  FakeResolver,
  FakeServicesStore,
  FakeThreads,
  fakeConfig,
  uuid,
} from './services-fakes.js';

export const ROOT_CATEGORY = '80808080-aaaa-4000-8000-000000000001';
export const PAINTERS = '80808080-aaaa-4000-8000-000000000002';
export const CLOSED_CATEGORY = '80808080-aaaa-4000-8000-000000000003';

export interface HarnessOptions {
  readonly flagOn?: boolean;
  readonly config?: Record<string, unknown>;
}

export function servicesHarness(options: HarnessOptions = {}) {
  const store = new FakeServicesStore();
  const providers = new FakeProviders();
  const resolver = new FakeResolver();
  const rbac = new FakeRbac();
  const threads = new FakeThreads();
  const notifications = new FakeNotifications();
  const events = new FakeEvents();
  const config = fakeConfig(options.config);
  const flags = { on: options.flagOn ?? true, isOn: async () => flags.on };
  /** `TAX-4`'s rule as the registry answers it: every category open but `CLOSED_CATEGORY`. */
  const modes = {
    closed: new Set([CLOSED_CATEGORY]),
    async eligible(_key: string, context: { categoryIds?: readonly string[] }) {
      return { eligible: !(context.categoryIds ?? []).some((id) => modes.closed.has(id)) };
    },
  };
  const categories = {
    paths: new Map<string, CategoryPathNode[]>([
      [ROOT_CATEGORY, [node(ROOT_CATEGORY)]],
      [PAINTERS, [node(ROOT_CATEGORY), node(PAINTERS)]],
      [CLOSED_CATEGORY, [node(ROOT_CATEGORY), node(CLOSED_CATEGORY)]],
    ]),
    async get(id: string) {
      if (!categories.paths.has(id)) throw new Error('no such category');
      return { id, kind: 'business', status: 'active', name: id, synonyms: [] };
    },
    async ancestors(id: string) {
      return categories.paths.get(id) ?? [];
    },
    async list() {
      return [];
    },
  };
  const media = {
    owned: new Set<string>(),
    async mediaIdsFor() {
      return [...media.owned];
    },
  };
  const audit = {
    records: [] as unknown[],
    async record(entry: unknown) {
      audit.records.push(entry);
    },
  };

  const announcer = new ServicesAnnouncer(
    events as never,
    notifications as never,
    config as never,
    threads as never,
  );
  const targets = new ServiceTargetsService(
    providers as never,
    store as never,
    resolver as never,
    rbac as never,
  );
  const questionnaires = new QuestionnaireService(
    store as never,
    categories as never,
    audit as never,
  );
  // P84b: the lead summary is enqueued after a thread opens. Recorded here
  // and never drained — the job is `lead-summary.test.ts`'s.
  const summaryJobs: { name: string; data: unknown }[] = [];
  const router = new LeadRouter(store as never, announcer, {
    add: async (_queue: string, name: string, data: unknown) => {
      summaryJobs.push({ name, data });
    },
  } as never);
  /**
   * TASK-322 · the ads module as `ProjectService` sees it: which businesses a
   * campaign promotes (served only among the ones it is asked about), and the
   * clicks recorded for a delivery. Empty, it promotes nobody.
   */
  const sponsoredAds = {
    promoting: new Map<string, { campaignId: string; costMillis: number; valid: boolean }>(),
    served: [] as { onlySubjectIds: readonly string[]; placement: string }[],
    clicks: [] as { impressionId: string; userId?: string }[],
    expired: new Set<string>(),
    async unitsFor(request: { onlySubjectIds?: readonly string[]; placement: string }) {
      sponsoredAds.served.push({
        onlySubjectIds: request.onlySubjectIds ?? [],
        placement: request.placement,
      });
      return {
        units: (request.onlySubjectIds ?? [])
          .filter((id) => sponsoredAds.promoting.has(id))
          .map((id) => ({ impressionId: `imp-${id}`, subject: { type: 'business', id } })),
        adFree: false,
        upgradePrompt: null,
      };
    },
    async subjectOf(impressionId: string) {
      return sponsoredAds.expired.has(impressionId) ? null : impressionId.slice('imp-'.length);
    },
    async record(request: { impressionId: string; userId?: string }) {
      sponsoredAds.clicks.push(request);
      if (sponsoredAds.expired.has(request.impressionId)) return null;
      const subjectId = request.impressionId.slice('imp-'.length);
      const terms = sponsoredAds.promoting.get(subjectId);
      if (terms === undefined) return null;
      return {
        campaignId: terms.campaignId,
        subjectId,
        charged: terms.valid,
        costMillis: terms.valid ? terms.costMillis : 0,
      };
    },
  };

  const projects = new ProjectService(
    store as never,
    questionnaires,
    targets,
    router,
    announcer,
    config as never,
    flags as never,
    modes as never,
    media as never,
    sponsoredAds as never,
    sponsoredAds as never,
  );
  const leads = new LeadService(
    store as never,
    projects,
    targets,
    router,
    announcer,
    config as never,
  );
  const appointments = new AppointmentService(
    store as never,
    targets,
    new AppointmentProviderRegistry(),
    announcer,
    config as never,
    flags as never,
  );
  const listener = new ServicesMessageListener(leads);

  /**
   * TASK-323 · `AD_LEAD_CREDITS` as the credit service sees it: who bought a
   * campaign, and the grants it was asked to write.
   */
  const adCredits = {
    campaigns: new Map<string, { businessId: string; currency: string }>(),
    granted: [] as { businessId: string; currency: string; amountMinor: number; reason: string }[],
    fail: false,
    async campaignOf(campaignId: string) {
      return adCredits.campaigns.get(campaignId) ?? null;
    },
    async grant(input: {
      businessId: string;
      currency: string;
      amountMinor: number;
      reason: string;
    }) {
      if (adCredits.fail) throw new Error('the ledger refused');
      adCredits.granted.push(input);
      return { creditId: uuid() };
    },
  };
  const leadCredits = new LeadCreditService(
    store as never,
    targets,
    config as never,
    adCredits as never,
  );

  const consumerId = uuid();
  const caller: ServiceCaller = { userId: consumerId, country: 'GB', flags: {} };

  /** A published, owned, accepting business in `PAINTERS`. */
  function business(overrides: Parameters<FakeProviders['add']>[0] | Record<string, never> = {}) {
    const businessId = 'businessId' in overrides ? overrides.businessId : uuid();
    const fact = providers.add({
      categoryIds: [ROOT_CATEGORY, PAINTERS],
      ...overrides,
      businessId,
    });
    store.accept(businessId);
    return fact;
  }

  /** A draft project in `PAINTERS`. */
  async function draft(overrides: Record<string, unknown> = {}) {
    return projects.createDraft(caller, {
      categoryId: PAINTERS,
      title: 'Paint two rooms',
      description: 'Walls and ceilings, about 40 m².',
      timing: 'flexible',
      location: { coordinates: { latitude: 51.53412, longitude: -0.10567 }, label: 'Islington' },
      ...overrides,
    });
  }

  return {
    sponsoredAds,
    adCredits,
    leadCredits,
    store,
    providers,
    resolver,
    rbac,
    threads,
    notifications,
    events,
    config,
    flags,
    modes,
    categories,
    media,
    audit,
    targets,
    questionnaires,
    projects,
    leads,
    appointments,
    listener,
    caller,
    consumerId,
    business,
    draft,
  };
}

function node(id: string): CategoryPathNode {
  return { id, kind: 'business', name: id, slug: id };
}
