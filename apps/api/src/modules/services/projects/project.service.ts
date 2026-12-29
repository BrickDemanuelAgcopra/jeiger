/**
 * A consumer's Request-a-Quote project — feature map §21 rows 1–3 (P80 ·
 * `SVC-1`; ADR-088).
 *
 * ## The lifecycle
 *
 * `draft` (**save**) → `open` (**send**, to the businesses the consumer chose
 * and, if they opted in, to Nearby Jobs) → `hired` (**hire** one) → `closed`;
 * or `cancelled` at any point before it closes, or `expired` when nobody closed
 * it within `services.lead_rules.projectOpenDays`. The table is
 * `canTransitionServiceProject`; every move locks the project row first and
 * re-checks the transition under the lock, so two decisions end as one success
 * and one 409.
 *
 * ## Who receives a lead
 *
 * The verdict per business is `ServiceTargetsService`'s (`can('raq')` on the
 * owner's plan, the business's switch) and is computed **before** the lock; the
 * plan of who gets one is `planLeadDistribution`, a pure function, computed
 * **under** it from the leads the project already holds. `service_leads`'s
 * unique key is the last word: a racing Nearby claim cannot deliver twice.
 *
 * ## Expiry is settled on every touch
 *
 * There is no timer. An open project past `expires_at` is moved to `expired`
 * (and its open leads to `lost`) by whichever read or write reaches it first,
 * under its row lock — the gift-breakage rule (P76). Nearby Jobs never offers
 * an expired project because its query compares `expires_at` itself.
 *
 * ## After the commit
 *
 * Inbox threads, their lines, notifications and domain events are the
 * announcer's, best-effort, after the transaction — nothing that needs a
 * connection runs while the row lock is held (P60).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ServiceProjectSendSchema,
  ServiceProjectWriteSchema,
  canTransitionServiceLead,
  canTransitionServiceProject,
  compareQuotes,
  computeResponseMetrics,
  isOpenServiceLead,
  planLeadDistribution,
  rankServiceMatches,
  roundServiceCoordinates,
  serviceProjectExpiry,
  validateServiceAnswers,
  withSponsoredFirst,
  type ComparableQuote,
  type FlagContext,
  type ServiceDeliveryRefusal,
  type ServiceLeadRules,
  type ServiceMatchList,
  type ServiceProject,
  type ServiceProjectLead,
  type ServiceProjectStatus,
  type ServiceProjectWrite,
  type ServiceQuoteComparison,
  type ServiceTargetVerdict,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import {
  SPONSORED_CLICKS,
  SPONSORED_UNITS,
  type SponsoredClicksPort,
  type SponsoredUnitsPort,
} from '../../ads/serving/sponsored-units.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { ServiceLeadRow, ServiceProjectRow } from '../entities/services.entities.js';
import { LeadRouter } from '../leads/lead-router.service.js';
import { QuestionnaireService } from '../questionnaires/questionnaire.service.js';
import { ServicesAnnouncer, type ServiceActor } from '../services.announcer.js';
import { ServicesRejectedError } from '../services.errors.js';
import { ServicesStore, type Page } from '../services.store.js';
import { ServiceTargetsService } from '../targets/service-targets.service.js';
import { toProject, toProjectLead, toQuote } from '../services.views.js';

/** Who is asking, as the controller established it from the request. */
export interface ServiceCaller {
  readonly userId: string;
  /** ISO country of the request, when the edge supplied one. */
  readonly country: string | null;
  readonly flags: FlagContext;
}

export interface DeliveryResult {
  readonly project: ServiceProject;
  readonly delivered: string[];
  readonly refused: { businessId: string; reason: ServiceDeliveryRefusal }[];
}

const MS_PER_DAY = 86_400_000;

/**
 * TASK-321 · how many nearby listings are asked about before the best are
 * kept. A bound on work per read, not a product rule: what is shown is capped
 * by `services.lead_rules.maxBusinessesPerProject`.
 */
const MATCH_POOL = 40;

@Injectable()
export class ProjectService {
  private readonly logger = new Logger(ProjectService.name);

  constructor(
    private readonly store: ServicesStore,
    private readonly questionnaires: QuestionnaireService,
    private readonly targets: ServiceTargetsService,
    private readonly router: LeadRouter,
    private readonly announcer: ServicesAnnouncer,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly modes: ModeEligibilityRegistry,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    // TASK-322. Optional so a composition root without the ads module, and a
    // hand-built service, simply have no sponsored match and charge nothing.
    @Optional() @Inject(SPONSORED_UNITS) private readonly ads?: SponsoredUnitsPort,
    @Optional() @Inject(SPONSORED_CLICKS) private readonly clicks?: SponsoredClicksPort,
  ) {}

  /* ------------------------------------------------------------------ writes */

  /** Save a draft — feature map §21's "save". */
  async createDraft(caller: ServiceCaller, body: unknown): Promise<ServiceProject> {
    await this.assertEnabled(caller);
    const write = parseProject(body);
    if (write.photoMediaIds.length > 0) {
      throw new ServicesRejectedError(
        'photo_not_owned',
        'Photos are added to a project once it exists: create the draft, upload to it, then save it with their ids.',
        { field: 'photoMediaIds' },
      );
    }
    const prepared = await this.prepare(caller.userId, write);
    const rules = await this.rulesFor(caller.country);

    const row = await this.store.transaction(async (manager) => {
      await this.store.lockUser(caller.userId, manager);
      const live = await this.store.countLive(caller.userId, manager);
      if (live >= rules.maxLiveProjectsPerUser) {
        throw new ServicesRejectedError(
          'too_many_projects',
          `You have ${live} projects in progress; close or cancel one before starting another.`,
          { limit: rules.maxLiveProjectsPerUser },
        );
      }
      return this.store.insertProject(
        {
          userId: caller.userId,
          ...prepared,
          photoMediaIds: [],
          coordinates: roundServiceCoordinates(write.location.coordinates),
        },
        manager,
      );
    });
    return this.view(row);
  }

  /** Rewrite a draft whole. Only a draft: once sent, a project changes by broadcast. */
  async updateDraft(
    caller: ServiceCaller,
    projectId: string,
    body: unknown,
  ): Promise<ServiceProject> {
    await this.assertEnabled(caller);
    const write = parseProject(body);
    const existing = await this.owned(caller.userId, projectId);
    if (existing.status !== 'draft') {
      throw new ServicesRejectedError(
        'invalid_transition',
        'Only a draft can be edited; send an update to the businesses instead.',
        { status: existing.status },
      );
    }
    if (write.photoMediaIds.length > 0) {
      const owned = new Set(await this.media.mediaIdsFor('service_project', projectId, 'image'));
      const foreign = write.photoMediaIds.filter((id) => !owned.has(id));
      if (foreign.length > 0) {
        throw new ServicesRejectedError(
          'photo_not_owned',
          'Photos must be this project’s own uploads.',
          {
            field: 'photoMediaIds',
            mediaIds: foreign,
          },
        );
      }
    }
    const prepared = await this.prepare(caller.userId, write);

    const row = await this.store.transaction(async (manager) => {
      const locked = await this.lockOwned(caller.userId, projectId, manager);
      if (locked.status !== 'draft') {
        throw new ServicesRejectedError('invalid_transition', 'Only a draft can be edited.', {
          status: locked.status,
        });
      }
      await this.store.updateProject(
        projectId,
        { ...prepared, photoMediaIds: [...new Set(write.photoMediaIds)] },
        manager,
      );
      await this.store.setProjectLocation(
        projectId,
        roundServiceCoordinates(write.location.coordinates),
        manager,
      );
      return (await this.store.findProject(projectId, manager)) as ServiceProjectRow;
    });
    return this.view(row);
  }

  /**
   * TASK-321 · the businesses this project could be sent to (`SVC-2`): filed
   * under its category or one above it, within the lead rules' radius of the
   * work, taking leads, and not holding one already. Best responders first
   * (`rankServiceMatches`), at most as many as the project may still be sent
   * to. A suggestion only — `send` asks every verdict again under its lock.
   *
   * The work's point never leaves: a match carries its distance from it.
   */
  async matches(
    caller: ServiceCaller,
    projectId: string,
    now = new Date(),
  ): Promise<ServiceMatchList> {
    await this.assertEnabled(caller);
    const project = await this.settled(await this.owned(caller.userId, projectId), now);
    if (project.status !== 'draft' && project.status !== 'open') return { items: [], remaining: 0 };

    const rules = await this.rulesFor(project.region ?? caller.country);
    const existing = await this.store.leadsOfProject(projectId);
    const remaining = Math.max(
      0,
      rules.maxBusinessesPerProject - existing.filter((lead) => lead.source === 'direct').length,
    );
    const point = (await this.store.coordinatesOf([projectId])).get(projectId);
    if (remaining === 0 || point === undefined) return { items: [], remaining };

    const held = new Set(existing.map((lead) => lead.businessId));
    const near = (
      await this.targets.near({
        point,
        categoryIds: project.categoryPath,
        radiusKm: rules.nearbyRadiusKm,
        limit: MATCH_POOL,
      })
    ).filter((candidate) => !held.has(candidate.businessId));
    if (near.length === 0) return { items: [], remaining };

    const answers = await this.targets.verdicts(
      near.map((candidate) => candidate.businessId),
      caller.userId,
    );
    const metricsRules = await this.config.get('services.metrics_rules');
    const since = new Date(now.getTime() - metricsRules.windowDays * 86_400_000);
    const measured = await Promise.all(
      near
        .filter((candidate) => answers.get(candidate.businessId)?.verdict === 'eligible')
        .map(async (candidate) => {
          const metrics = computeResponseMetrics(
            await this.store.metricsLeads(candidate.businessId, since),
            now,
            metricsRules,
          );
          return {
            businessId: candidate.businessId,
            name: answers.get(candidate.businessId)?.facts?.name ?? '',
            slug: candidate.slug,
            distanceKm: Math.round(candidate.distanceKm * 10) / 10,
            responseRate: metrics.responseRate,
            medianResponseMinutes: metrics.medianResponseMinutes,
          };
        }),
    );
    const ranked = rankServiceMatches(measured.filter((match) => match.name !== ''));
    // TASK-322 · a sponsored place among them: only for a business already in
    // this list, drawn first and labelled, and remembered so that delivery —
    // not being shown — is what its campaign is charged for.
    const sponsored = await this.sponsoredAmong(caller, project, ranked, now);
    const items = withSponsoredFirst(ranked, [...sponsored.keys()], remaining);
    await this.store
      .rememberSponsoredOffers(
        projectId,
        items
          .filter((item) => item.sponsored)
          .map((item) => ({
            businessId: item.businessId,
            impressionId: sponsored.get(item.businessId) ?? '',
          })),
      )
      .catch((error: unknown) => {
        this.logger.warn(`could not remember sponsored offers: ${errorText(error)}`);
      });
    return { items, remaining };
  }

  /**
   * TASK-322 · which of these matches a campaign pays to promote, in the ad
   * server's order, each with its served unit. Never throws: with advertising
   * off, the placement closed, the viewer ad-free or the ad server failing,
   * the matches are simply the matches.
   */
  private async sponsoredAmong(
    caller: ServiceCaller,
    project: ServiceProjectRow,
    matches: readonly { readonly businessId: string }[],
    now: Date,
  ): Promise<Map<string, string>> {
    if (this.ads === undefined || matches.length === 0) return new Map();
    try {
      const { units } = await this.ads.unitsFor({
        placement: 'quote_flow',
        onlySubjectIds: matches.map((match) => match.businessId),
        viewer: {
          userId: caller.userId,
          entitlement: {
            userId: caller.userId,
            ...(caller.country === null ? {} : { country: caller.country }),
          },
          flags: caller.flags,
        },
        facts: {
          ...(caller.country === null ? {} : { country: caller.country }),
          categoryIds: project.categoryPath,
        },
        client: {},
        now,
      });
      return new Map(units.map((unit) => [unit.subject.id, unit.impressionId]));
    } catch (error) {
      this.logger.warn(`no sponsored match: ${errorText(error)}`);
      return new Map();
    }
  }

  /**
   * TASK-322 · a request delivered to a business that was offered as a
   * sponsored match is that campaign's click (`SPONSORED_CLICKS`), judged and
   * charged by the ads module's own rules. Runs after the leads commit and
   * never fails the send: an undelivered request costs nothing, and a unit
   * past its click window is a lead its advertiser got for nothing.
   */
  private async chargeSponsored(
    caller: ServiceCaller,
    projectId: string,
    delivered: readonly ServiceLeadRow[],
    now: Date,
  ): Promise<void> {
    if (this.clicks === undefined || delivered.length === 0) return;
    try {
      const offers = await this.store.sponsoredOffersFor(
        projectId,
        delivered.map((lead) => lead.businessId),
      );
      for (const lead of delivered) {
        const impressionId = offers.get(lead.businessId);
        if (impressionId === undefined) continue;
        // The unit must be the one served for this very business.
        // oxlint-disable-next-line no-await-in-loop -- at most `maxBusinessesPerProject` leads.
        if ((await this.clicks.subjectOf(impressionId)) !== lead.businessId) continue;
        // oxlint-disable-next-line no-await-in-loop
        const outcome = await this.clicks.record({ impressionId, userId: caller.userId, now });
        if (outcome === null || !outcome.charged) continue;
        // oxlint-disable-next-line no-await-in-loop
        await this.store.recordSponsoredLead({
          leadId: lead.id,
          campaignId: outcome.campaignId,
          impressionId,
          costMillis: outcome.costMillis,
        });
      }
    } catch (error) {
      this.logger.warn(`could not record a sponsored lead: ${errorText(error)}`);
    }
  }

  /**
   * Send — to one business or several, and optionally to Nearby Jobs (feature
   * map §21 row 2). A draft opens; an open project may be sent to more
   * businesses, and a business that already holds a lead is `already_sent`.
   */
  async send(
    caller: ServiceCaller,
    projectId: string,
    body: unknown,
    now = new Date(),
  ): Promise<DeliveryResult> {
    await this.assertEnabled(caller);
    const parsed = ServiceProjectSendSchema.safeParse(body);
    if (!parsed.success) {
      throw new ServicesRejectedError(
        'invalid',
        parsed.error.issues[0]?.message ?? 'Invalid request.',
      );
    }
    const project = await this.settled(await this.owned(caller.userId, projectId), now);
    if (project.status !== 'draft' && project.status !== 'open') {
      throw new ServicesRejectedError(
        'invalid_transition',
        `A ${project.status} project cannot be sent.`,
        {
          status: project.status,
        },
      );
    }
    const nearbyOptIn = parsed.data.nearbyOptIn ?? project.nearbyOptIn;
    if (parsed.data.businessIds.length === 0 && !nearbyOptIn) {
      throw new ServicesRejectedError(
        'nothing_to_send',
        'Choose at least one business, or let businesses nearby find the project.',
      );
    }
    await this.assertCategoryEligible(caller.userId, project.categoryId);

    // Every cross-module question before the lock (P60).
    const answers = await this.targets.verdicts(parsed.data.businessIds, caller.userId);
    const verdicts = new Map<string, ServiceTargetVerdict>(
      [...answers].map(([businessId, answer]) => [businessId, answer.verdict]),
    );
    const rules = await this.rulesFor(project.region ?? caller.country);

    const outcome = await this.store.transaction(async (manager) => {
      await this.store.lockUser(caller.userId, manager);
      const locked = await this.lockOwned(caller.userId, projectId, manager);
      const wasDraft = locked.status === 'draft';
      if (!wasDraft && locked.status !== 'open') {
        throw new ServicesRejectedError(
          'invalid_transition',
          `A ${locked.status} project cannot be sent.`,
          {
            status: locked.status,
          },
        );
      }
      if (wasDraft) {
        const sent = await this.store.countSentSince(caller.userId, startOfUtcDay(now), manager);
        if (sent >= rules.maxSendsPerDay) {
          throw new ServicesRejectedError(
            'too_many_sends',
            `You have sent ${sent} projects today; send more tomorrow.`,
            { limit: rules.maxSendsPerDay },
          );
        }
      }

      const existing = await this.store.leadsOfProject(projectId, manager);
      const plan = planLeadDistribution({
        requested: parsed.data.businessIds,
        existingDirect: existing
          .filter((lead) => lead.source === 'direct')
          .map((lead) => lead.businessId),
        existingNearby: existing
          .filter((lead) => lead.source === 'nearby')
          .map((lead) => lead.businessId),
        verdicts,
        rules,
      });
      if (wasDraft && plan.deliver.length === 0 && !nearbyOptIn) {
        throw new ServicesRejectedError(
          'nothing_to_send',
          'None of these businesses can take this request.',
          {
            refused: plan.refused,
          },
        );
      }

      const delivered: ServiceLeadRow[] = [];
      for (const businessId of plan.deliver) {
        // oxlint-disable-next-line no-await-in-loop -- one transaction, at most `maxBusinessesPerProject` rows
        const lead = await this.store.insertLead(
          { projectId, businessId, source: 'direct', deliveredAt: now },
          manager,
        );
        if (lead !== null) delivered.push(lead);
      }

      await this.store.updateProject(
        projectId,
        wasDraft
          ? {
              status: 'open',
              openedAt: now,
              expiresAt: serviceProjectExpiry(now, rules),
              region: caller.country,
              nearbyOptIn,
            }
          : { nearbyOptIn },
        manager,
      );
      const row = (await this.store.findProject(projectId, manager)) as ServiceProjectRow;
      return { row, delivered, refused: plan.refused, wasDraft };
    });

    const actor: ServiceActor = { type: 'user', id: caller.userId };
    for (const lead of outcome.delivered) {
      const name = answers.get(lead.businessId)?.facts?.name ?? 'Your business';
      // oxlint-disable-next-line no-await-in-loop -- sequential: each opens a thread and notifies
      await this.router.route(lead, outcome.row, name, { notify: true, actor });
    }
    await this.announcer.projectChanged(outcome.row, outcome.wasDraft ? 'sent' : 'resent', actor);
    await this.chargeSponsored(caller, projectId, outcome.delivered, now);

    return {
      project: await this.view(outcome.row),
      delivered: outcome.delivered.map((lead) => lead.businessId),
      refused: [...outcome.refused],
    };
  }

  /** Hire one business — its lead is won, every other open one lost. */
  async hire(
    caller: ServiceCaller,
    projectId: string,
    leadId: string,
    now = new Date(),
  ): Promise<ServiceProject> {
    await this.settled(await this.owned(caller.userId, projectId), now);
    const outcome = await this.store.transaction(async (manager) => {
      const locked = await this.lockOwned(caller.userId, projectId, manager);
      this.assertTransition(locked.status, 'hired');
      const lead = await this.store.lockLead(leadId, manager);
      if (lead === null || lead.projectId !== projectId) {
        throw new ServicesRejectedError('not_found', 'No such lead on this project.');
      }
      if (!canTransitionServiceLead(lead.status, 'won')) {
        throw new ServicesRejectedError(
          'invalid_transition',
          `A ${lead.status} lead cannot be hired.`,
          {
            status: lead.status,
          },
        );
      }
      const quote = await this.store.quoteOf(leadId, manager);
      if (quote !== null && quote.validUntil.getTime() <= now.getTime()) {
        throw new ServicesRejectedError(
          'quote_expired',
          'This quote has expired; ask the business for a new one before hiring.',
        );
      }
      await this.store.updateLead(
        leadId,
        { status: 'won', decidedAt: now, decidedBy: caller.userId },
        manager,
      );
      const others = await this.moveOpenLeads(projectId, 'lost', now, manager, leadId);
      await this.store.updateProject(projectId, { status: 'hired', hiredLeadId: leadId }, manager);
      return {
        row: (await this.store.findProject(projectId, manager)) as ServiceProjectRow,
        winner: { ...lead, status: 'won' as const },
        others,
      };
    });

    const actor: ServiceActor = { type: 'user', id: caller.userId };
    const names = await this.namesOf([outcome.winner, ...outcome.others]);
    await this.announcer.line(
      outcome.winner.conversationId,
      'The customer hired you for this project.',
    );
    await this.announcer.quoteReply(
      outcome.winner,
      outcome.row,
      names.get(outcome.winner.businessId) ?? 'Your business',
      true,
    );
    await this.announcer.leadChanged(outcome.winner, 'won', actor);
    for (const lead of outcome.others) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of leads, each told once
      await this.announcer.line(
        lead.conversationId,
        'The customer hired another business; this request is closed.',
      );
      // oxlint-disable-next-line no-await-in-loop
      await this.announcer.quoteReply(
        lead,
        outcome.row,
        names.get(lead.businessId) ?? 'Your business',
        false,
      );
      // oxlint-disable-next-line no-await-in-loop
      await this.announcer.leadChanged(lead, 'lost', actor);
    }
    await this.announcer.projectChanged(outcome.row, 'hired', actor);
    return this.view(outcome.row);
  }

  /** Close — done, hired or not. Every lead still open is lost. */
  async close(
    caller: ServiceCaller,
    projectId: string,
    note: string | undefined,
    now = new Date(),
  ): Promise<ServiceProject> {
    return this.finish(caller, projectId, 'closed', now, note);
  }

  /** Cancel — withdraw the request. Every lead still open is cancelled. */
  async cancel(
    caller: ServiceCaller,
    projectId: string,
    now = new Date(),
  ): Promise<ServiceProject> {
    return this.finish(caller, projectId, 'cancelled', now);
  }

  private async finish(
    caller: ServiceCaller,
    projectId: string,
    target: 'closed' | 'cancelled',
    now: Date,
    note?: string,
  ): Promise<ServiceProject> {
    await this.settled(await this.owned(caller.userId, projectId), now);
    const outcome = await this.store.transaction(async (manager) => {
      const locked = await this.lockOwned(caller.userId, projectId, manager);
      this.assertTransition(locked.status, target);
      const moved = await this.moveOpenLeads(
        projectId,
        target === 'closed' ? 'lost' : 'cancelled',
        now,
        manager,
      );
      await this.store.updateProject(projectId, { status: target, closedAt: now }, manager);
      return {
        row: (await this.store.findProject(projectId, manager)) as ServiceProjectRow,
        moved,
      };
    });

    const actor: ServiceActor = { type: 'user', id: caller.userId };
    const sentence =
      target === 'closed'
        ? `The customer closed this request.${note === undefined ? '' : ` “${note}”`}`
        : 'The customer cancelled this request.';
    const names = await this.namesOf(outcome.moved);
    for (const lead of outcome.moved) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of leads, each told once
      await this.announcer.line(lead.conversationId, sentence);
      // oxlint-disable-next-line no-await-in-loop
      await this.announcer.leadUpdate(
        lead,
        outcome.row,
        names.get(lead.businessId) ?? 'Your business',
        sentence,
        target,
      );
      // oxlint-disable-next-line no-await-in-loop
      await this.announcer.leadChanged(lead, lead.status === 'lost' ? 'lost' : 'cancelled', actor);
    }
    await this.announcer.projectChanged(outcome.row, target, actor);
    return this.view(outcome.row);
  }

  /** Feature map §21's "broadcast updates": one line to every business still on the project. */
  async broadcast(
    caller: ServiceCaller,
    projectId: string,
    message: string,
    now = new Date(),
  ): Promise<ServiceProject> {
    await this.assertEnabled(caller);
    const text = message.trim();
    if (text.length === 0 || text.length > 2000) {
      throw new ServicesRejectedError('invalid', 'An update is 1 to 2,000 characters.', {
        field: 'message',
      });
    }
    const project = await this.settled(await this.owned(caller.userId, projectId), now);
    if (project.status !== 'open' && project.status !== 'hired') {
      throw new ServicesRejectedError(
        'invalid_transition',
        `A ${project.status} project takes no updates.`,
        {
          status: project.status,
        },
      );
    }
    const update = await this.store.transaction(async (manager) => {
      const locked = await this.lockOwned(caller.userId, projectId, manager);
      if (locked.status !== 'open' && locked.status !== 'hired') {
        throw new ServicesRejectedError(
          'invalid_transition',
          `A ${locked.status} project takes no updates.`,
        );
      }
      return this.store.insertUpdate(projectId, text, manager);
    });

    const listeners = (await this.store.leadsOfProject(projectId)).filter(
      (lead) => isOpenServiceLead(lead.status) || lead.status === 'won',
    );
    const names = await this.namesOf(listeners);
    const sentence = `Update from the customer: ${text}`;
    for (const lead of listeners) {
      // oxlint-disable-next-line no-await-in-loop -- each business told once
      await this.announcer.line(lead.conversationId, sentence);
      // oxlint-disable-next-line no-await-in-loop
      await this.announcer.leadUpdate(
        lead,
        project,
        names.get(lead.businessId) ?? 'Your business',
        text,
        `update-${update.id}`,
      );
    }
    await this.announcer.projectChanged(project, 'broadcast', { type: 'user', id: caller.userId });
    return this.view(project);
  }

  /* ------------------------------------------------------------------- reads */

  async get(userId: string, projectId: string, now = new Date()): Promise<ServiceProject> {
    return this.view(await this.settled(await this.owned(userId, projectId), now));
  }

  async list(
    userId: string,
    status: ServiceProjectStatus | undefined,
    page: Page,
    now = new Date(),
  ): Promise<{ items: ServiceProject[]; total: number }> {
    const result = await this.store.projectsOf(userId, page, status);
    const settled = await Promise.all(result.items.map(async (row) => this.settled(row, now)));
    return { items: await this.views(settled), total: result.total };
  }

  async leads(userId: string, projectId: string, now = new Date()): Promise<ServiceProjectLead[]> {
    await this.settled(await this.owned(userId, projectId), now);
    const leads = await this.store.leadsOfProject(projectId);
    const [quotes, names] = await Promise.all([
      this.store.quotesFor(leads.map((lead) => lead.id)),
      this.namesOf(leads),
    ]);
    return leads.map((lead) =>
      toProjectLead(lead, names.get(lead.businessId) ?? null, quotes.get(lead.id), now),
    );
  }

  /** Feature map §21 row 2's "compare quotes": every standing quote, ranked by `compareQuotes`. */
  async compare(
    userId: string,
    projectId: string,
    now = new Date(),
  ): Promise<ServiceQuoteComparison> {
    const project = await this.settled(await this.owned(userId, projectId), now);
    const leads = await this.store.leadsOfProject(projectId);
    const [quotes, names] = await Promise.all([
      this.store.quotesFor(leads.map((lead) => lead.id)),
      this.namesOf(leads),
    ]);
    const quoted = leads.filter((lead) => quotes.has(lead.id) && lead.status !== 'declined');
    const currency =
      project.budgetCurrency ??
      commonCurrency(quoted.map((lead) => quotes.get(lead.id)?.currency ?? null));
    const comparable: ComparableQuote[] = quoted.map((lead) => {
      const quote = toQuote(quotes.get(lead.id) as NonNullable<ReturnType<typeof quotes.get>>, now);
      return {
        leadId: lead.id,
        priceType: quote.priceType,
        amountMinor: quote.amountMinor,
        currency: quote.currency,
        earliestStart: quote.earliestStart,
        validUntil: new Date(quote.validUntil),
        responseMinutes:
          lead.firstResponseAt === null
            ? null
            : Math.round((lead.firstResponseAt.getTime() - lead.deliveredAt.getTime()) / 60_000),
      };
    });
    const byLead = new Map(quoted.map((lead) => [lead.id, lead]));
    return {
      currency,
      items: compareQuotes(comparable, currency, now).map((ranked) => {
        const lead = byLead.get(ranked.leadId) as ServiceLeadRow;
        return {
          rank: ranked.rank,
          lead: toProjectLead(lead, names.get(lead.businessId) ?? null, quotes.get(lead.id), now),
          comparablePriceMinor: ranked.comparablePriceMinor,
          expired: ranked.expired,
          badges: [...ranked.badges],
        };
      }),
    };
  }

  async updates(
    userId: string,
    projectId: string,
  ): Promise<{ id: string; body: string; createdAt: string }[]> {
    await this.owned(userId, projectId);
    return (await this.store.updatesOf(projectId)).map((row) => ({
      id: row.id,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /*
   * §40's Services Marketplace ▸ Projects, platform-wide (read-only). Separate
   * methods rather than an optional owner argument: a method whose ownership
   * check is a parameter is a method somebody eventually calls without it (the
   * P55 rule).
   */

  async adminList(
    filter: {
      readonly status?: ServiceProjectStatus | undefined;
      readonly categoryId?: string | undefined;
    },
    page: Page,
  ): Promise<{ items: ServiceProject[]; total: number }> {
    const result = await this.store.adminProjects(
      {
        status: filter.status,
        ...(filter.categoryId === undefined ? {} : { categoryId: filter.categoryId }),
      },
      page,
    );
    return { items: await this.views(result.items), total: result.total };
  }

  async adminDetail(
    projectId: string,
    now = new Date(),
  ): Promise<{ project: ServiceProject; leads: ServiceProjectLead[] }> {
    const row = await this.store.findProject(projectId);
    if (row === null) throw new ServicesRejectedError('not_found', 'No such project.');
    const project = await this.settled(row, now);
    const leads = await this.store.leadsOfProject(projectId);
    const [quotes, names] = await Promise.all([
      this.store.quotesFor(leads.map((lead) => lead.id)),
      this.namesOf(leads),
    ]);
    return {
      project: await this.view(project),
      leads: leads.map((lead) =>
        toProjectLead(lead, names.get(lead.businessId) ?? null, quotes.get(lead.id), now),
      ),
    };
  }

  /* ----------------------------------------------------------------- expiry */

  /**
   * Move an open project past its expiry to `expired`, under its lock, and its
   * open leads to `lost`. Answers the row as it now stands.
   */
  async settled(project: ServiceProjectRow, now: Date): Promise<ServiceProjectRow> {
    if (project.status !== 'open' || project.expiresAt === null || project.expiresAt > now)
      return project;
    const outcome = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockProject(project.id, manager);
      if (locked === null) return null;
      if (locked.status !== 'open' || locked.expiresAt === null || locked.expiresAt > now) {
        return { row: locked, moved: [] as ServiceLeadRow[] };
      }
      const moved = await this.moveOpenLeads(project.id, 'lost', now, manager);
      await this.store.updateProject(
        project.id,
        { status: 'expired', closedAt: locked.expiresAt },
        manager,
      );
      return {
        row: (await this.store.findProject(project.id, manager)) as ServiceProjectRow,
        moved,
      };
    });
    if (outcome === null) return project;
    if (outcome.moved.length > 0 || outcome.row.status === 'expired') {
      const actor: ServiceActor = { type: 'system', id: null };
      for (const lead of outcome.moved) {
        // oxlint-disable-next-line no-await-in-loop -- a handful of leads
        await this.announcer.line(lead.conversationId, 'This request expired without a hire.');
        // oxlint-disable-next-line no-await-in-loop
        await this.announcer.leadChanged(lead, 'lost', actor);
      }
      if (project.status !== outcome.row.status) {
        await this.announcer.projectChanged(outcome.row, 'expired', actor);
      }
    }
    return outcome.row;
  }

  /** Settle every expired project among these ids (a business's lead list touches several). */
  async settleMany(
    projectIds: readonly string[],
    now: Date,
  ): Promise<Map<string, ServiceProjectRow>> {
    const rows = await this.store.projectsFor(projectIds);
    const settled = await Promise.all(
      [...rows.values()].map(async (row) => this.settled(row, now)),
    );
    return new Map(settled.map((row) => [row.id, row]));
  }

  /* ---------------------------------------------------------------- private */

  private async assertEnabled(caller: ServiceCaller): Promise<void> {
    if (!(await this.flags.isOn('services', caller.flags))) {
      throw new ServicesRejectedError('disabled', 'Request a Quote is not available here yet.');
    }
  }

  /** The category's path, its eligibility and its questions, and the answers checked against them. */
  private async prepare(userId: string, write: ServiceProjectWrite) {
    const categoryPath = await this.questionnaires.pathOf(write.categoryId);
    await this.assertCategoryEligible(userId, write.categoryId);
    const questionnaire = await this.questionnaires.forCategory(write.categoryId);
    const checked = validateServiceAnswers(questionnaire.questions, write.answers);
    if (!checked.ok) {
      throw new ServicesRejectedError('invalid_answers', 'Some answers need attention.', {
        errors: checked.errors,
      });
    }
    return {
      categoryId: write.categoryId,
      categoryPath,
      title: write.title,
      description: write.description,
      answers: checked.answers,
      questions: [...questionnaire.questions],
      questionnaireVersion: questionnaire.version,
      timing: write.timing,
      desiredDate: write.desiredDate,
      budgetMinMinor: minorText(write.budget?.minMinor),
      budgetMaxMinor: minorText(write.budget?.maxMinor),
      budgetCurrency: write.budget?.currency ?? null,
      locationLabel: write.location.label,
      nearbyOptIn: write.nearbyOptIn,
    };
  }

  /**
   * `TAX-4`'s "category eligibility" for RAQ: the same step-3 rule `can('raq')`
   * applies to a business, asked of the category the project is filed under —
   * a category an administrator has closed to Request a Quote takes no project.
   */
  private async assertCategoryEligible(userId: string, categoryId: string): Promise<void> {
    const decision = await this.modes
      .eligible('raq', { userId, categoryIds: [categoryId] })
      .catch(() => ({ eligible: false }));
    if (!decision.eligible) {
      throw new ServicesRejectedError(
        'category_not_eligible',
        'Request a Quote is not offered for this category.',
        { field: 'categoryId' },
      );
    }
  }

  private async rulesFor(country: string | null): Promise<ServiceLeadRules> {
    return this.config.get('services.lead_rules', country === null ? {} : { region: country });
  }

  /** The consumer's own project, or 404 — another person's project is the same answer as none. */
  private async owned(userId: string, projectId: string): Promise<ServiceProjectRow> {
    const row = await this.store.findProject(projectId);
    if (row === null || row.userId !== userId) {
      throw new ServicesRejectedError('not_found', 'No such project.');
    }
    return row;
  }

  private async lockOwned(
    userId: string,
    projectId: string,
    manager: EntityManager,
  ): Promise<ServiceProjectRow> {
    const row = await this.store.lockProject(projectId, manager);
    if (row === null || row.userId !== userId) {
      throw new ServicesRejectedError('not_found', 'No such project.');
    }
    return row;
  }

  private assertTransition(from: ServiceProjectStatus, to: ServiceProjectStatus): void {
    if (!canTransitionServiceProject(from, to)) {
      throw new ServicesRejectedError(
        'invalid_transition',
        `A ${from} project cannot become ${to}.`,
        {
          from,
          to,
        },
      );
    }
  }

  /** Move every open lead (but `exceptId`) to `to`, under the project lock. Answers the moved rows. */
  private async moveOpenLeads(
    projectId: string,
    to: 'lost' | 'cancelled',
    now: Date,
    manager: EntityManager,
    exceptId?: string,
  ): Promise<ServiceLeadRow[]> {
    const leads = await this.store.leadsOfProject(projectId, manager);
    const moved: ServiceLeadRow[] = [];
    for (const lead of leads) {
      if (lead.id === exceptId || !canTransitionServiceLead(lead.status, to)) continue;
      // oxlint-disable-next-line no-await-in-loop -- one transaction, a bounded number of rows
      await this.store.updateLead(lead.id, { status: to, decidedAt: now }, manager);
      moved.push({ ...lead, status: to, decidedAt: now });
    }
    return moved;
  }

  private async namesOf(
    leads: readonly Pick<ServiceLeadRow, 'businessId'>[],
  ): Promise<Map<string, string>> {
    if (leads.length === 0) return new Map();
    try {
      const facts = await this.targets.describe(leads.map((lead) => lead.businessId));
      return new Map([...facts].map(([id, fact]) => [id, fact.name]));
    } catch {
      return new Map();
    }
  }

  private async view(row: ServiceProjectRow): Promise<ServiceProject> {
    return (await this.views([row]))[0] as ServiceProject;
  }

  private async views(rows: readonly ServiceProjectRow[]): Promise<ServiceProject[]> {
    const ids = rows.map((row) => row.id);
    const [coordinates, counts] = await Promise.all([
      this.store.coordinatesOf(ids),
      this.store.leadCounts(ids),
    ]);
    return rows.map((row) =>
      toProject(
        row,
        coordinates.get(row.id) ?? { latitude: 0, longitude: 0 },
        counts.get(row.id) ?? 0,
      ),
    );
  }
}

function parseProject(body: unknown): ServiceProjectWrite {
  const parsed = ServiceProjectWriteSchema.safeParse(body);
  if (!parsed.success) {
    throw new ServicesRejectedError(
      'invalid',
      parsed.error.issues[0]?.message ?? 'The project is not valid.',
      {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    );
  }
  return parsed.data;
}

/** A money column's text form; bigint columns are strings (the TypeORM convention). */
function minorText(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

function startOfUtcDay(now: Date): Date {
  return new Date(Math.floor(now.getTime() / MS_PER_DAY) * MS_PER_DAY);
}

/** The currency most quotes are in (ties to the alphabetically first), or null. */
function commonCurrency(currencies: readonly (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const currency of currencies) {
    if (currency !== null) counts.set(currency, (counts.get(currency) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [currency, count] of [...counts].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    if (best === null || count > (counts.get(best) ?? 0)) best = currency;
  }
  return best;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
