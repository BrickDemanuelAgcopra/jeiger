/**
 * In-memory stand-ins for the services module's collaborators (P80). The store
 * keeps rows in maps and runs a "transaction" by calling the work with a token
 * manager; the ports record what they were asked, so a test can assert what a
 * business was told as well as what was written.
 */

import { randomUUID } from 'node:crypto';

import type {
  Coordinates,
  Decision,
  FeatureKey,
  ServiceLeadSource,
  ServiceQuestion,
  ServiceResponseKind,
} from '@jeiger/contracts';
import {
  DEFAULT_APPOINTMENT_RULES,
  DEFAULT_SERVICE_LEAD_RULES,
  DEFAULT_SERVICE_METRICS_RULES,
} from '@jeiger/contracts';

import type { ServiceProviderFacts } from '../../../../src/modules/business/service-providers/service-providers.port.js';
import { ConfigValueUnavailableError } from '../../../../src/modules/config/config-store.types.js';
import type {
  ServiceAppointmentRow,
  ServiceLeadRow,
  ServiceProjectRow,
  ServiceQuestionnaireRow,
  ServiceQuoteRow,
  ServiceSettingsRow,
} from '../../../../src/modules/services/entities/services.entities.js';
import type {
  LeadCreditRequestRow,
  LeadPatch,
  NewProject,
  ProjectPatch,
  QuoteWrite,
} from '../../../../src/modules/services/services.store.js';

let sequence = 0;
export function uuid(): string {
  sequence += 1;
  return `80808080-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}

const MANAGER = {} as never;

export class FakeServicesStore {
  readonly projects = new Map<string, ServiceProjectRow>();
  readonly points = new Map<string, Coordinates>();
  readonly leads = new Map<string, ServiceLeadRow>();
  readonly quotes = new Map<string, ServiceQuoteRow>();
  readonly settings = new Map<string, ServiceSettingsRow>();
  readonly questionnaires = new Map<string, ServiceQuestionnaireRow>();
  readonly appointments = new Map<string, ServiceAppointmentRow>();
  readonly updates: { id: string; projectId: string; body: string; createdAt: Date }[] = [];
  now = new Date('2026-09-19T12:00:00Z');

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    // Rows are copied in and out so a refusal thrown mid-transaction leaves nothing written.
    const snapshot = {
      projects: new Map([...this.projects].map(([id, row]) => [id, { ...row }])),
      leads: new Map([...this.leads].map(([id, row]) => [id, { ...row }])),
      quotes: new Map([...this.quotes].map(([id, row]) => [id, { ...row }])),
    };
    try {
      return await work(MANAGER);
    } catch (error) {
      this.projects.clear();
      for (const [id, row] of snapshot.projects) this.projects.set(id, row);
      this.leads.clear();
      for (const [id, row] of snapshot.leads) this.leads.set(id, row);
      this.quotes.clear();
      for (const [id, row] of snapshot.quotes) this.quotes.set(id, row);
      throw error;
    }
  }

  async lockUser(): Promise<void> {}
  async lockCalendar(): Promise<void> {}

  /* questionnaires */
  async questionnaireFor(categoryId: string) {
    return [...this.questionnaires.values()].find((row) => row.categoryId === categoryId) ?? null;
  }
  async questionnairesFor(categoryIds: readonly string[]) {
    return [...this.questionnaires.values()].filter((row) => categoryIds.includes(row.categoryId));
  }
  putQuestionnaireRow(categoryId: string, questions: ServiceQuestion[], active = true): void {
    const id = uuid();
    this.questionnaires.set(id, {
      id,
      categoryId,
      version: 1,
      active,
      questions,
      updatedBy: null,
      createdAt: this.now,
      updatedAt: this.now,
    });
  }

  /* settings */
  async settingsOf(businessId: string) {
    return this.settings.get(businessId) ?? null;
  }
  async settingsFor(ids: readonly string[]) {
    return new Map(
      ids.flatMap((id) => (this.settings.has(id) ? [[id, this.settings.get(id)!] as const] : [])),
    );
  }
  async putSettings(row: Omit<ServiceSettingsRow, 'createdAt' | 'updatedAt'>) {
    const saved = { ...row, createdAt: this.now, updatedAt: this.now };
    this.settings.set(row.businessId, saved);
    return saved;
  }
  accept(businessId: string, overrides: Partial<ServiceSettingsRow> = {}): void {
    this.settings.set(businessId, {
      businessId,
      acceptingLeads: true,
      nearbyJobs: false,
      appointmentMode: 'off',
      bookingUrl: null,
      slotMinutes: null,
      windows: {},
      updatedBy: null,
      createdAt: this.now,
      updatedAt: this.now,
      ...overrides,
    });
  }

  /* projects */
  async insertProject(input: NewProject) {
    const id = uuid();
    const row: ServiceProjectRow = {
      id,
      userId: input.userId,
      categoryId: input.categoryId,
      categoryPath: [...input.categoryPath],
      status: 'draft',
      title: input.title,
      description: input.description,
      answers: input.answers,
      questions: input.questions,
      questionnaireVersion: input.questionnaireVersion,
      timing: input.timing,
      desiredDate: input.desiredDate,
      budgetMinMinor: input.budgetMinMinor,
      budgetMaxMinor: input.budgetMaxMinor,
      budgetCurrency: input.budgetCurrency,
      locationLabel: input.locationLabel,
      photoMediaIds: input.photoMediaIds,
      nearbyOptIn: input.nearbyOptIn,
      region: null,
      hiredLeadId: null,
      openedAt: null,
      expiresAt: null,
      closedAt: null,
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.projects.set(id, row);
    this.points.set(id, input.coordinates);
    return { ...row };
  }
  async findProject(id: string) {
    const row = this.projects.get(id);
    return row === undefined ? null : { ...row };
  }
  async lockProject(id: string) {
    return this.findProject(id);
  }
  async updateProject(id: string, patch: ProjectPatch) {
    const row = this.projects.get(id);
    if (row !== undefined) this.projects.set(id, { ...row, ...patch, updatedAt: this.now });
  }
  async setProjectLocation(id: string, coordinates: Coordinates) {
    this.points.set(id, coordinates);
  }
  async coordinatesOf(ids: readonly string[]) {
    return new Map(
      ids.flatMap((id) => (this.points.has(id) ? [[id, this.points.get(id)!] as const] : [])),
    );
  }
  async projectsOf(userId: string) {
    const items = [...this.projects.values()].filter((row) => row.userId === userId);
    return { items, total: items.length };
  }
  async projectsFor(ids: readonly string[]) {
    return new Map(
      ids.flatMap((id) =>
        this.projects.has(id) ? [[id, { ...this.projects.get(id)! }] as const] : [],
      ),
    );
  }
  async countLive(userId: string) {
    return [...this.projects.values()].filter(
      (row) => row.userId === userId && ['draft', 'open', 'hired'].includes(row.status),
    ).length;
  }
  async countSentSince(userId: string, since: Date) {
    return [...this.projects.values()].filter(
      (row) => row.userId === userId && row.openedAt !== null && row.openedAt >= since,
    ).length;
  }

  /* leads */
  async insertLead(input: {
    projectId: string;
    businessId: string;
    source: ServiceLeadSource;
    deliveredAt: Date;
  }) {
    if (
      [...this.leads.values()].some(
        (lead) => lead.projectId === input.projectId && lead.businessId === input.businessId,
      )
    ) {
      return null;
    }
    const id = uuid();
    const row: ServiceLeadRow = {
      id,
      projectId: input.projectId,
      businessId: input.businessId,
      source: input.source,
      status: 'new',
      conversationId: null,
      deliveredAt: input.deliveredAt,
      viewedAt: null,
      firstResponseAt: null,
      respondedVia: null,
      declineReason: null,
      decidedBy: null,
      decidedAt: null,
      createdAt: input.deliveredAt,
      updatedAt: input.deliveredAt,
    };
    this.leads.set(id, row);
    return { ...row };
  }
  async findLead(id: string) {
    const row = this.leads.get(id);
    return row === undefined ? null : { ...row };
  }
  async lockLead(id: string) {
    return this.findLead(id);
  }
  async updateLead(id: string, patch: LeadPatch) {
    const row = this.leads.get(id);
    if (row !== undefined) this.leads.set(id, { ...row, ...patch });
  }
  async leadsOfProject(projectId: string) {
    // Copies, so a caller's mutation of a returned row does not write the table.
    return [...this.leads.values()]
      .filter((lead) => lead.projectId === projectId)
      .map((lead) => Object.assign({}, lead));
  }
  async leadCounts(ids: readonly string[]) {
    const counts = new Map<string, number>();
    for (const lead of this.leads.values()) {
      if (ids.includes(lead.projectId))
        counts.set(lead.projectId, (counts.get(lead.projectId) ?? 0) + 1);
    }
    return counts;
  }
  async leadsOfBusiness(businessId: string) {
    const items = [...this.leads.values()].filter((lead) => lead.businessId === businessId);
    return { items, total: items.length };
  }
  async leadByConversation(conversationId: string) {
    return [...this.leads.values()].find((lead) => lead.conversationId === conversationId) ?? null;
  }
  async markFirstResponse(leadId: string, at: Date, via: ServiceResponseKind) {
    const row = this.leads.get(leadId);
    if (row === undefined || row.firstResponseAt !== null) return false;
    this.leads.set(leadId, {
      ...row,
      firstResponseAt: at < row.deliveredAt ? row.deliveredAt : at,
      respondedVia: via,
    });
    return true;
  }
  async metricsLeads(businessId: string, since: Date) {
    return [...this.leads.values()]
      .filter((lead) => lead.businessId === businessId && lead.deliveredAt > since)
      .map((lead) => ({ deliveredAt: lead.deliveredAt, firstResponseAt: lead.firstResponseAt }));
  }
  async withinRadius() {
    return true;
  }

  /* TASK-322 · sponsored offers and the leads delivered through one. */
  readonly sponsoredOffers = new Map<string, string>();
  readonly sponsoredLeads: {
    leadId: string;
    campaignId: string;
    impressionId: string;
    costMillis: number;
  }[] = [];
  async rememberSponsoredOffers(
    projectId: string,
    offers: readonly { businessId: string; impressionId: string }[],
  ) {
    for (const offer of offers) {
      this.sponsoredOffers.set(`${projectId}:${offer.businessId}`, offer.impressionId);
    }
  }
  async sponsoredOffersFor(projectId: string, businessIds: readonly string[]) {
    return new Map(
      businessIds.flatMap((businessId) => {
        const impressionId = this.sponsoredOffers.get(`${projectId}:${businessId}`);
        return impressionId === undefined ? [] : [[businessId, impressionId] as const];
      }),
    );
  }
  async recordSponsoredLead(entry: FakeServicesStore['sponsoredLeads'][number]) {
    if (!this.sponsoredLeads.some((known) => known.leadId === entry.leadId)) {
      this.sponsoredLeads.push(entry);
    }
  }
  async sponsoredLeadOf(leadId: string) {
    const found = this.sponsoredLeads.find((entry) => entry.leadId === leadId);
    return found === undefined
      ? null
      : { campaignId: found.campaignId, costMillis: found.costMillis };
  }

  /* TASK-323 · credit requests, one per lead. */
  readonly creditRequests = new Map<string, LeadCreditRequestRow>();
  async findLeadCreditRequest(leadId: string) {
    return this.creditRequests.get(leadId) ?? null;
  }
  async lockLeadCreditRequest(leadId: string) {
    return this.findLeadCreditRequest(leadId);
  }
  async insertLeadCreditRequest(input: {
    leadId: string;
    businessId: string;
    campaignId: string;
    reason: LeadCreditRequestRow['reason'];
    note: string | null;
    amountMinor: number;
    currency: string;
  }) {
    if (this.creditRequests.has(input.leadId)) return null;
    const row: LeadCreditRequestRow = {
      leadId: input.leadId,
      businessId: input.businessId,
      campaignId: input.campaignId,
      reason: input.reason,
      note: input.note,
      status: 'pending',
      amountMinor: String(input.amountMinor),
      currency: input.currency,
      requestedAt: new Date('2026-12-01T00:00:00Z'),
      decidedAt: null,
      decisionNote: null,
      creditId: null,
    };
    this.creditRequests.set(row.leadId, row);
    return row;
  }
  async decideLeadCreditRequest(
    leadId: string,
    decision: {
      status: 'approved' | 'rejected';
      decidedAt: Date;
      decisionNote: string | null;
      creditId: string | null;
    },
  ) {
    const row = { ...this.creditRequests.get(leadId)!, ...decision };
    this.creditRequests.set(leadId, row);
    return row;
  }
  async listLeadCreditRequests(
    status: LeadCreditRequestRow['status'] | undefined,
    page: { limit: number; offset: number },
  ) {
    const rows = [...this.creditRequests.values()].filter(
      (row) => status === undefined || row.status === status,
    );
    return { rows: rows.slice(page.offset, page.offset + page.limit), total: rows.length };
  }

  /* quotes */
  async quoteOf(leadId: string) {
    return [...this.quotes.values()].find((quote) => quote.leadId === leadId) ?? null;
  }
  async quotesFor(leadIds: readonly string[]) {
    return new Map(
      [...this.quotes.values()]
        .filter((quote) => leadIds.includes(quote.leadId))
        .map((quote) => [quote.leadId, quote]),
    );
  }
  async putQuote(input: QuoteWrite) {
    const existing = await this.quoteOf(input.leadId);
    const row: ServiceQuoteRow = {
      id: existing?.id ?? uuid(),
      ...input,
      revision: (existing?.revision ?? 0) + 1,
      createdAt: existing?.createdAt ?? this.now,
      updatedAt: this.now,
    };
    this.quotes.set(row.id, row);
    return row;
  }

  /* updates */
  async insertUpdate(projectId: string, body: string) {
    const row = { id: uuid(), projectId, body, createdAt: this.now };
    this.updates.push(row);
    return row;
  }
  async updatesOf(projectId: string) {
    return this.updates.filter((row) => row.projectId === projectId);
  }

  /* appointments */
  async insertAppointment(
    input: Pick<
      ServiceAppointmentRow,
      'businessId' | 'userId' | 'leadId' | 'startsAt' | 'endsAt' | 'note'
    >,
  ) {
    const row: ServiceAppointmentRow = {
      id: uuid(),
      ...input,
      status: 'requested',
      decidedBy: null,
      decidedAt: null,
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.appointments.set(row.id, row);
    return { ...row };
  }
  async findAppointment(id: string) {
    const row = this.appointments.get(id);
    return row === undefined ? null : { ...row };
  }
  async lockAppointment(id: string) {
    const row = this.appointments.get(id);
    return row === undefined ? null : { ...row };
  }
  async updateAppointment(id: string, patch: Partial<ServiceAppointmentRow>) {
    const row = this.appointments.get(id);
    if (row !== undefined) this.appointments.set(id, { ...row, ...patch });
  }
  async holdingBetween(businessId: string, from: Date, to: Date) {
    return [...this.appointments.values()]
      .filter(
        (row) =>
          row.businessId === businessId &&
          (row.status === 'requested' || row.status === 'confirmed') &&
          row.startsAt < to &&
          row.endsAt > from,
      )
      .map((row) => ({ start: row.startsAt, end: row.endsAt }));
  }
}

/** A `SERVICE_PROVIDERS` answering from a map. */
export class FakeProviders {
  readonly facts = new Map<string, ServiceProviderFacts>();

  add(overrides: Partial<ServiceProviderFacts> & { businessId: string }): ServiceProviderFacts {
    const fact: ServiceProviderFacts = {
      name: `Business ${overrides.businessId.slice(-4)}`,
      published: true,
      ownerUserId: uuid(),
      categoryIds: [],
      coordinates: { latitude: 51.5, longitude: -0.12 },
      country: 'GB',
      timezone: 'Europe/London',
      ...overrides,
    };
    this.facts.set(fact.businessId, fact);
    return fact;
  }

  async describe(ids: readonly string[]) {
    return new Map(
      ids.flatMap((id) => (this.facts.has(id) ? [[id, this.facts.get(id)!] as const] : [])),
    );
  }

  /** TASK-321 · what `near` answers, nearest first as the owner would, and what it was asked. */
  nearby: { businessId: string; slug: string; distanceKm: number }[] = [];
  readonly nearAsked: {
    point: { latitude: number; longitude: number };
    categoryIds: readonly string[];
    radiusKm: number;
    limit: number;
  }[] = [];

  async near(input: FakeProviders['nearAsked'][number]) {
    this.nearAsked.push(input);
    return this.nearby.slice(0, input.limit);
  }
}

/** A `can()` that answers per owner, recording every context it was asked with. */
export class FakeResolver {
  readonly asked: { context: Record<string, unknown>; key: FeatureKey }[] = [];
  readonly denied = new Map<string, Decision>();

  async can(context: Record<string, unknown>, key: FeatureKey): Promise<Decision> {
    this.asked.push({ context, key });
    return this.denied.get(String(context['userId'])) ?? { allowed: true };
  }
}

/** Who works which inbox. */
export class FakeRbac {
  readonly members = new Set<string>();

  async rolesOf(): Promise<readonly string[]> {
    return ['business_owner'];
  }
  async can(userId: string, _permission: string, scopeId?: string): Promise<boolean> {
    return this.members.has(`${userId}:${scopeId}`);
  }
}

/** The announcer's ports: threads, notifications and the event bus, all recorded. */
export class FakeThreads {
  readonly opened: { businessId: string; customerId: string; subjectId: string }[] = [];
  /** One conversation per subject, as `conversations_subject_key` makes it. */
  readonly bySubject = new Map<string, string>();
  readonly lines: { conversationId: string; body: string }[] = [];
  team: readonly string[] = ['team-member'];

  async openSystemThread(input: { businessId: string; customerId: string; subjectId: string }) {
    this.opened.push(input);
    const existing = this.bySubject.get(input.subjectId);
    if (existing !== undefined) return { conversationId: existing, created: false };
    const conversationId = randomUUID();
    this.bySubject.set(input.subjectId, conversationId);
    return { conversationId, created: true };
  }
  async postSystemLine(conversationId: string, body: string) {
    this.lines.push({ conversationId, body });
  }
  async businessTeam() {
    return this.team;
  }
}

export class FakeNotifications {
  readonly sent: {
    templateKey: string;
    recipients: { userId: string }[];
    variables: Record<string, unknown>;
  }[] = [];
  async trigger(input: {
    templateKey: string;
    recipients: { userId: string }[];
    variables: Record<string, unknown>;
  }) {
    this.sent.push(input);
    return { queued: true };
  }
}

export class FakeEvents {
  readonly published: { name: string; payload: Record<string, unknown> }[] = [];
  async publish(input: { name: string; payload: Record<string, unknown> }) {
    this.published.push(input);
    return { id: uuid() };
  }
}

/** `ConfigStore` over the catalogue defaults, with overrides and "unset" keys. */
export function fakeConfig(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    'services.lead_rules': DEFAULT_SERVICE_LEAD_RULES,
    'services.metrics_rules': DEFAULT_SERVICE_METRICS_RULES,
    'services.appointment_rules': DEFAULT_APPOINTMENT_RULES,
    'services.suggest_prompt_key': 'services.suggest',
    'services.suggest_timeout_ms': 50,
    'quote.expiry_days': 30,
    'notification.web_base_url': 'https://jeiger.test',
    ...overrides,
  };
  return {
    asked: [] as { key: string; context: unknown }[],
    async get(key: string, context: unknown = {}) {
      this.asked.push({ key, context });
      if (!(key in values)) throw new ConfigValueUnavailableError(key);
      return values[key];
    },
  };
}
