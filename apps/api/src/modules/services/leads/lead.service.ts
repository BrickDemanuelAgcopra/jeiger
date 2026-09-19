/**
 * A business's leads — feature map §21 rows 2–4 from the dashboard side (P80 ·
 * `SVC-1`; ADR-088): read them, quote, decline, mark won, find Nearby Jobs and
 * claim one, and read the response metrics the Guaranteed program is judged on.
 *
 * ## Response time is measured, never reported
 *
 * `first_response_at` is set once, by whichever answer lands first — a quote
 * here, a decline here, or a message the business writes in the lead's thread
 * (`ServicesMessageListener`) — through one conditional update. The metrics are
 * `computeResponseMetrics` over the rows, recomputed on every read (the P64
 * rule), so the dashboard and a business page can never disagree.
 *
 * ## A lapsed plan can still stop
 *
 * Quoting, marking won and claiming carry `@Requires('raq')` at the route;
 * reading, declining and pausing do not — a business whose plan lapsed must
 * still be able to tell a customer no.
 */

import { Injectable } from '@nestjs/common';
import {
  ServiceQuoteWriteSchema,
  canTransitionServiceLead,
  computeResponseMetrics,
  guaranteeStanding,
  nearbyClaimAllowed,
  serviceQuoteValidUntil,
  type NearbyJob,
  type ServiceGuaranteeRules,
  type ServiceLead,
  type ServiceLeadStatus,
  type ServiceMetrics,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import type { ServiceLeadRow, ServiceProjectRow } from '../entities/services.entities.js';
import { ProjectService } from '../projects/project.service.js';
import { ServicesAnnouncer, type ServiceActor } from '../services.announcer.js';
import { ServicesRejectedError } from '../services.errors.js';
import { ServicesStore, type Page } from '../services.store.js';
import { ServiceTargetsService } from '../targets/service-targets.service.js';
import { budgetOf, toLead } from '../services.views.js';
import { LeadRouter } from './lead-router.service.js';

@Injectable()
export class LeadService {
  constructor(
    private readonly store: ServicesStore,
    private readonly projects: ProjectService,
    private readonly targets: ServiceTargetsService,
    private readonly router: LeadRouter,
    private readonly announcer: ServicesAnnouncer,
    private readonly config: ConfigStore,
  ) {}

  /* ------------------------------------------------------------------- reads */

  async list(
    businessId: string,
    status: ServiceLeadStatus | undefined,
    page: Page,
    now = new Date(),
  ): Promise<{ items: ServiceLead[]; total: number }> {
    const result = await this.store.leadsOfBusiness(businessId, { status }, page);
    const projects = await this.projects.settleMany(
      result.items.map((lead) => lead.projectId),
      now,
    );
    // Settling may have moved a lead on this page; read the page's rows again.
    const leads = await Promise.all(
      result.items.map(async (lead) => (await this.store.findLead(lead.id)) ?? lead),
    );
    const quotes = await this.store.quotesFor(leads.map((lead) => lead.id));
    return {
      items: leads.flatMap((lead) => {
        const project = projects.get(lead.projectId);
        return project === undefined ? [] : [toLead(lead, project, quotes.get(lead.id), now)];
      }),
      total: result.total,
    };
  }

  /** §40's Services Marketplace ▸ Leads, platform-wide. Reading marks nothing viewed. */
  async adminList(
    filter: {
      readonly status?: ServiceLeadStatus | undefined;
      readonly businessId?: string | undefined;
    },
    page: Page,
    now = new Date(),
  ): Promise<{ items: ServiceLead[]; total: number }> {
    const result = await this.store.adminLeads(
      {
        status: filter.status,
        ...(filter.businessId === undefined ? {} : { businessId: filter.businessId }),
      },
      page,
    );
    const [projects, quotes] = await Promise.all([
      this.store.projectsFor(result.items.map((lead) => lead.projectId)),
      this.store.quotesFor(result.items.map((lead) => lead.id)),
    ]);
    return {
      items: result.items.flatMap((lead) => {
        const project = projects.get(lead.projectId);
        return project === undefined ? [] : [toLead(lead, project, quotes.get(lead.id), now)];
      }),
      total: result.total,
    };
  }

  /** One lead. Opening it marks it viewed, once, and routes a thread that never opened. */
  async get(
    businessId: string,
    leadId: string,
    actorId: string,
    now = new Date(),
  ): Promise<ServiceLead> {
    const { lead, project } = await this.owned(businessId, leadId, now);
    if (lead.status === 'new') {
      const viewed = await this.store.transaction(async (manager) => {
        const locked = await this.store.lockLead(leadId, manager);
        if (locked?.status !== 'new') return false;
        await this.store.updateLead(leadId, { status: 'viewed', viewedAt: now }, manager);
        return true;
      });
      if (viewed) {
        lead.status = 'viewed';
        lead.viewedAt = now;
        await this.announcer.leadChanged(lead, 'viewed', { type: 'business', id: actorId });
      }
    }
    await this.router.ensureThread(lead, project);
    return toLead(lead, project, (await this.store.quoteOf(leadId)) ?? undefined, now);
  }

  /* ------------------------------------------------------------------ quotes */

  /** Send or revise a quote — feature map §21 row 2's "quote amount, availability, message". */
  async quote(
    businessId: string,
    leadId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<ServiceLead> {
    const parsed = ServiceQuoteWriteSchema.safeParse(body);
    if (!parsed.success) {
      throw new ServicesRejectedError(
        'invalid',
        parsed.error.issues[0]?.message ?? 'The quote is not valid.',
        {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      );
    }
    const quote = parsed.data;
    const { project } = await this.owned(businessId, leadId, now);
    const expiryDays = await this.config.get(
      'quote.expiry_days',
      project.region === null ? {} : { region: project.region },
    );

    const outcome = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockProject(project.id, manager);
      if (locked?.status !== 'open') {
        throw new ServicesRejectedError(
          'invalid_transition',
          'This project is no longer taking quotes.',
          {
            status: locked?.status ?? null,
          },
        );
      }
      const lead = await this.store.lockLead(leadId, manager);
      if (lead === null || !canTransitionServiceLead(lead.status, 'quoted')) {
        throw new ServicesRejectedError(
          'invalid_transition',
          `A ${lead?.status ?? 'missing'} lead cannot be quoted.`,
          {
            status: lead?.status ?? null,
          },
        );
      }
      const row = await this.store.putQuote(
        {
          leadId,
          businessId,
          priceType: quote.priceType,
          amountMinor: quote.amountMinor === null ? null : String(quote.amountMinor),
          maxAmountMinor: quote.maxAmountMinor === null ? null : String(quote.maxAmountMinor),
          currency: quote.currency,
          earliestStart: quote.earliestStart,
          availabilityNote: quote.availabilityNote,
          message: quote.message,
          validUntil: serviceQuoteValidUntil(now, expiryDays),
          createdBy: actorId,
        },
        manager,
      );
      await this.store.updateLead(
        leadId,
        { status: 'quoted', viewedAt: lead.viewedAt ?? now },
        manager,
      );
      const first = await this.store.markFirstResponse(leadId, now, 'quote', manager);
      return { row, first, lead: { ...lead, status: 'quoted' as const } };
    });

    const actor: ServiceActor = { type: 'business', id: actorId };
    const name = (await this.targets.facts(businessId))?.name ?? 'A business';
    await this.announcer.line(
      outcome.lead.conversationId,
      quoteLine(outcome.row.revision, quote.message),
    );
    await this.announcer.quoteReceived(project, outcome.lead, name, outcome.row.revision);
    await this.announcer.leadChanged(outcome.lead, 'quoted', actor);
    if (outcome.first) await this.announcer.leadChanged(outcome.lead, 'responded', actor);
    return this.get(businessId, leadId, actorId, now);
  }

  /** Pass on a lead. Never gated: a business may always say no. */
  async decline(
    businessId: string,
    leadId: string,
    reason: string | undefined,
    actorId: string,
    now = new Date(),
  ): Promise<ServiceLead> {
    await this.owned(businessId, leadId, now);
    const outcome = await this.store.transaction(async (manager) => {
      const lead = await this.store.lockLead(leadId, manager);
      if (lead === null || !canTransitionServiceLead(lead.status, 'declined')) {
        throw new ServicesRejectedError(
          'invalid_transition',
          `A ${lead?.status ?? 'missing'} lead cannot be declined.`,
          {
            status: lead?.status ?? null,
          },
        );
      }
      await this.store.updateLead(
        leadId,
        { status: 'declined', declineReason: reason ?? null, decidedAt: now, decidedBy: actorId },
        manager,
      );
      const first = await this.store.markFirstResponse(leadId, now, 'decline', manager);
      return { lead: { ...lead, status: 'declined' as const }, first };
    });
    const actor: ServiceActor = { type: 'business', id: actorId };
    await this.announcer.line(
      outcome.lead.conversationId,
      reason === undefined
        ? 'The business cannot take this request.'
        : `The business cannot take this request: ${reason}`,
    );
    await this.announcer.leadChanged(outcome.lead, 'declined', actor);
    if (outcome.first) await this.announcer.leadChanged(outcome.lead, 'responded', actor);
    return this.get(businessId, leadId, actorId, now);
  }

  /**
   * Mark a lead won — feature map §21 row 3's "mark won": the customer hired the
   * business somewhere the platform did not see (PRD §12 q525). The consumer's
   * project is theirs and is not moved by it.
   */
  async markWon(
    businessId: string,
    leadId: string,
    actorId: string,
    now = new Date(),
  ): Promise<ServiceLead> {
    await this.owned(businessId, leadId, now);
    const lead = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockLead(leadId, manager);
      if (locked === null || !canTransitionServiceLead(locked.status, 'won')) {
        throw new ServicesRejectedError(
          'invalid_transition',
          `A ${locked?.status ?? 'missing'} lead cannot be won.`,
          {
            status: locked?.status ?? null,
          },
        );
      }
      await this.store.updateLead(
        leadId,
        { status: 'won', decidedAt: now, decidedBy: actorId },
        manager,
      );
      return { ...locked, status: 'won' as const };
    });
    await this.announcer.leadChanged(lead, 'won', { type: 'business', id: actorId });
    return this.get(businessId, leadId, actorId, now);
  }

  /* ------------------------------------------------------------- Nearby Jobs */

  /** Projects near this business that it could ask for — no answers, photos or person. */
  async nearby(businessId: string, page: Page, now = new Date()): Promise<NearbyJob[]> {
    const settings = await this.store.settingsOf(businessId);
    if (settings?.nearbyJobs !== true) return [];
    const facts = await this.targets.facts(businessId);
    if (facts?.coordinates === null || facts?.coordinates === undefined || !facts.published)
      return [];
    const rules = await this.config.get(
      'services.lead_rules',
      facts.country === null ? {} : { region: facts.country },
    );
    const rows = await this.store.nearbyJobs({
      businessId,
      origin: facts.coordinates,
      radiusKm: rules.nearbyRadiusKm,
      categoryIds: facts.categoryIds,
      maxNearbyLeads: rules.maxNearbyLeadsPerProject,
      now,
      page,
    });
    return rows.map(({ project, distanceKm, nearbyLeads }) => ({
      projectId: project.id,
      categoryId: project.categoryId,
      title: project.title,
      description: project.description,
      timing: project.timing,
      desiredDate: project.desiredDate === null ? null : String(project.desiredDate).slice(0, 10),
      budget: budgetOf(project),
      locationLabel: project.locationLabel,
      distanceKm,
      openedAt: (project.openedAt as Date).toISOString(),
      leadsRemaining: Math.max(0, rules.maxNearbyLeadsPerProject - nearbyLeads),
    }));
  }

  /**
   * Claim a Nearby Job: the business asks for the lead and gets one, if the
   * project is still open, opted in, near, filed under its categories and under
   * its Nearby cap. Every one of those is re-checked under the project lock.
   */
  async claim(
    businessId: string,
    projectId: string,
    actorId: string,
    now = new Date(),
  ): Promise<ServiceLead> {
    const settings = await this.store.settingsOf(businessId);
    if (settings?.nearbyJobs !== true || !settings.acceptingLeads) {
      throw new ServicesRejectedError(
        'not_accepting',
        'Turn on Nearby Jobs and quote requests first.',
      );
    }
    const facts = await this.targets.facts(businessId);
    if (!(await this.targets.mayTakeWork(facts)) || facts === undefined) {
      throw new ServicesRejectedError('not_eligible', 'This listing cannot take quote requests.');
    }
    if (facts.coordinates === null) {
      throw new ServicesRejectedError(
        'not_nearby',
        'This listing has no location to measure from.',
      );
    }
    const found = await this.store.findProject(projectId);
    if (found === null) throw new ServicesRejectedError('not_nearby', 'No such job nearby.');
    // Settled first, in its own transaction, so an expired project refuses below (P58).
    await this.projects.settled(found, now);
    const rules = await this.config.get(
      'services.lead_rules',
      facts.country === null ? {} : { region: facts.country },
    );

    const outcome = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockProject(projectId, manager);
      if (locked === null) throw new ServicesRejectedError('not_nearby', 'No such job nearby.');
      const matches = locked.categoryPath.some((id) => facts.categoryIds.includes(id));
      const near = await this.store.withinRadius(
        projectId,
        facts.coordinates as NonNullable<typeof facts.coordinates>,
        rules.nearbyRadiusKm,
        manager,
      );
      if (!matches || !near || locked.userId === actorId) {
        throw new ServicesRejectedError('not_nearby', 'No such job nearby.');
      }
      const leads = await this.store.leadsOfProject(projectId, manager);
      if (leads.some((lead) => lead.businessId === businessId)) {
        throw new ServicesRejectedError('already_holding', 'This business already has this lead.');
      }
      const allowed = nearbyClaimAllowed({
        projectStatus: locked.status,
        nearbyOptIn: locked.nearbyOptIn,
        nearbyLeads: leads.filter((lead) => lead.source === 'nearby').length,
        rules,
      });
      if (!allowed)
        throw new ServicesRejectedError('nearby_full', 'This job is no longer taking businesses.');
      const lead = await this.store.insertLead(
        { projectId, businessId, source: 'nearby', deliveredAt: now },
        manager,
      );
      if (lead === null)
        throw new ServicesRejectedError('already_holding', 'This business already has this lead.');
      return { lead, project: locked };
    });

    await this.router.route(outcome.lead, outcome.project, facts.name, {
      // The team asked for it; telling them it arrived is noise.
      notify: false,
      actor: { type: 'business', id: actorId },
    });
    return this.get(businessId, outcome.lead.id, actorId, now);
  }

  /* ----------------------------------------------------------------- metrics */

  /** Feature map §21 row 4: response time, rate, and where the business stands for Guaranteed. */
  async metrics(businessId: string, now = new Date()): Promise<ServiceMetrics> {
    const facts = await this.targets.facts(businessId);
    const context =
      facts?.country === null || facts?.country === undefined ? {} : { region: facts.country };
    const [rules, guarantee] = await Promise.all([
      this.config.get('services.metrics_rules'),
      this.guaranteeRules(context),
    ]);
    const leads = await this.store.metricsLeads(
      businessId,
      new Date(now.getTime() - rules.windowDays * 86_400_000),
    );
    const metrics = computeResponseMetrics(leads, now, rules);
    return {
      businessId,
      windowDays: rules.windowDays,
      ...metrics,
      qualityScore: null,
      guarantee: (() => {
        const standing = guaranteeStanding(metrics, guarantee);
        return { status: standing.status, unmet: [...standing.unmet] };
      })(),
    };
  }

  private async guaranteeRules(context: {
    region?: string;
  }): Promise<ServiceGuaranteeRules | undefined> {
    try {
      return await this.config.get('services.guarantee_rules', context);
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return undefined;
      throw error;
    }
  }

  /* ---------------------------------------------------------- the listener */

  /**
   * A message was written in some conversation. If it is a lead's thread and
   * the author is not the customer, the business has answered: record it once.
   */
  async onThreadMessage(
    conversationId: string,
    senderId: string | null,
    at: Date,
  ): Promise<boolean> {
    if (senderId === null) return false;
    const lead = await this.store.leadByConversation(conversationId);
    if (lead === null || lead.firstResponseAt !== null) return false;
    const project = await this.store.findProject(lead.projectId);
    if (project === null || project.userId === senderId) return false;
    const first = await this.store.markFirstResponse(lead.id, at, 'message');
    if (first)
      await this.announcer.leadChanged(lead, 'responded', { type: 'business', id: senderId });
    return first;
  }

  /* ----------------------------------------------------------------- private */

  /** The lead, if it is this business's, and its project with any expiry settled. */
  private async owned(
    businessId: string,
    leadId: string,
    now: Date,
  ): Promise<{ lead: ServiceLeadRow; project: ServiceProjectRow }> {
    const found = await this.store.findLead(leadId);
    if (found === null || found.businessId !== businessId) {
      throw new ServicesRejectedError('not_found', 'No such lead.');
    }
    const project = await this.store.findProject(found.projectId);
    if (project === null) throw new ServicesRejectedError('not_found', 'No such lead.');
    const settled = await this.projects.settled(project, now);
    const lead = settled === project ? found : ((await this.store.findLead(leadId)) ?? found);
    return { lead, project: settled };
  }
}

function quoteLine(revision: number, message: string): string {
  return `${revision === 1 ? 'The business sent a quote.' : 'The business revised its quote.'} Compare it with the others in the project.\n${message}`;
}
