/**
 * Credit for an invalid sponsored lead (TASK-323 · `SVC-2`, PRD §12 q1516;
 * PDD §8.17).
 *
 * A business charged for a lead that could never have been work asks for the
 * click back inside `services.lead_credit_rules.windowDays`, once, with one of
 * the reasons a business can do nothing about. An administrator decides; an
 * approval grants the amount as ad credit — never cash — through
 * `AD_LEAD_CREDITS`, in the same transaction that marks the request approved,
 * so an approved request always has its credit and a lead is never credited
 * twice.
 *
 * The rule of when a request may be made is one pure contracts function
 * (`leadCreditRefusal`), asked for the read and again for the write. The
 * window has **no default**: until it is set, nothing may be asked for.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  LeadCreditRequestWriteSchema,
  leadCreditDeadline,
  leadCreditRefusal,
  type LeadCreditRequest,
  type LeadCreditRequestPage,
  type LeadCreditStatus,
  type LeadSponsorship,
  type ServiceLeadCreditRules,
} from '@jeiger/contracts';

import { AD_LEAD_CREDITS, type AdLeadCreditsPort } from '../../ads/billing/ad-lead-credits.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { ServicesRejectedError } from '../services.errors.js';
import { ServicesStore, type LeadCreditRequestRow, type Page } from '../services.store.js';
import { ServiceTargetsService } from '../targets/service-targets.service.js';

export function toLeadCreditRequest(row: LeadCreditRequestRow): LeadCreditRequest {
  return {
    leadId: row.leadId,
    businessId: row.businessId,
    reason: row.reason,
    note: row.note,
    status: row.status,
    amountMinor: Number(row.amountMinor),
    currency: row.currency.trim() as LeadCreditRequest['currency'],
    requestedAt: new Date(row.requestedAt).toISOString(),
    decidedAt: row.decidedAt === null ? null : new Date(row.decidedAt).toISOString(),
    decisionNote: row.decisionNote,
  };
}

@Injectable()
export class LeadCreditService {
  constructor(
    private readonly store: ServicesStore,
    private readonly targets: ServiceTargetsService,
    private readonly config: ConfigStore,
    // Optional so a composition root without the ads module answers "not open".
    @Optional() @Inject(AD_LEAD_CREDITS) private readonly credits?: AdLeadCreditsPort,
  ) {}

  /** Whether a lead came through a sponsored place, and what its business may do about it. */
  async sponsorship(
    businessId: string,
    leadId: string,
    now = new Date(),
  ): Promise<LeadSponsorship> {
    const facts = await this.facts(businessId, leadId, now);
    return {
      sponsored: facts.sponsored !== null,
      refusal: facts.refusal,
      requestBy:
        facts.sponsored === null
          ? null
          : (leadCreditDeadline(facts.deliveredAt, facts.rules)?.toISOString() ?? null),
      request: facts.request === null ? null : toLeadCreditRequest(facts.request),
    };
  }

  /**
   * Ask for the click back.
   *
   * @throws ServicesRejectedError `not_found`, `invalid`, or `invalid_transition` with the rule that refused it
   */
  async request(
    businessId: string,
    leadId: string,
    body: unknown,
    now = new Date(),
  ): Promise<LeadCreditRequest> {
    const parsed = LeadCreditRequestWriteSchema.safeParse(body);
    if (!parsed.success) {
      throw new ServicesRejectedError(
        'invalid',
        parsed.error.issues[0]?.message ?? 'Invalid request.',
      );
    }
    const facts = await this.facts(businessId, leadId, now);
    if (facts.refusal !== null || facts.sponsored === null) {
      throw new ServicesRejectedError(
        'invalid_transition',
        'A credit cannot be asked for this lead.',
        { refusal: facts.refusal ?? 'not_sponsored' },
      );
    }
    // The campaign the click was charged to must be this business's own, in a currency it is billed in.
    const campaign = (await this.credits?.campaignOf(facts.sponsored.campaignId)) ?? null;
    if (campaign === null || campaign.businessId !== businessId) {
      throw new ServicesRejectedError(
        'invalid_transition',
        'A credit cannot be asked for this lead.',
        { refusal: 'not_sponsored' },
      );
    }
    const written = await this.store.insertLeadCreditRequest({
      leadId,
      businessId,
      campaignId: facts.sponsored.campaignId,
      reason: parsed.data.reason,
      note: parsed.data.note ?? null,
      amountMinor: Math.floor(facts.sponsored.costMillis / 1000),
      currency: campaign.currency,
    });
    if (written === null) {
      // Two members pressed at once: the first request stands.
      throw new ServicesRejectedError(
        'invalid_transition',
        'A credit has already been asked for this lead.',
        { refusal: 'already_requested' },
      );
    }
    return toLeadCreditRequest(written);
  }

  /** The console's queue, oldest first within a status. */
  async list(status: LeadCreditStatus | undefined, page: Page): Promise<LeadCreditRequestPage> {
    const { rows, total } = await this.store.listLeadCreditRequests(status, page);
    return { items: rows.map(toLeadCreditRequest), total };
  }

  /**
   * Approve or reject a pending request. An approval grants the ad credit in
   * this transaction; a request already decided is refused, so two
   * administrators cannot both grant it.
   *
   * @throws ServicesRejectedError `not_found`, `unconfigured`, or `invalid_transition`
   */
  async decide(
    leadId: string,
    approve: boolean,
    note: string | null,
    adminId: string,
    now = new Date(),
  ): Promise<LeadCreditRequest> {
    const credits = this.credits;
    if (approve && credits === undefined) {
      throw new ServicesRejectedError(
        'unconfigured',
        'Advertising credits are not available here.',
      );
    }
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockLeadCreditRequest(leadId, manager);
      if (locked === null) throw new ServicesRejectedError('not_found', 'No such request.');
      if (locked.status !== 'pending') {
        throw new ServicesRejectedError(
          'invalid_transition',
          `This request was already ${locked.status}.`,
          { status: locked.status },
        );
      }
      let creditId: string | null = null;
      if (approve && credits !== undefined) {
        const granted = await credits.grant(
          {
            businessId: locked.businessId,
            currency: locked.currency.trim(),
            amountMinor: Number(locked.amountMinor),
            reason: `Invalid sponsored lead ${leadId}: ${locked.reason}`,
            actorId: adminId,
          },
          manager,
        );
        creditId = granted.creditId;
      }
      return this.store.decideLeadCreditRequest(
        leadId,
        { status: approve ? 'approved' : 'rejected', decidedAt: now, decisionNote: note, creditId },
        manager,
      );
    });
    return toLeadCreditRequest(row);
  }

  /* ---------------------------------------------------------------- private */

  /** Everything the rule needs about one lead of one business; another business's lead is a 404. */
  private async facts(businessId: string, leadId: string, now: Date) {
    const lead = await this.store.findLead(leadId);
    if (lead === null || lead.businessId !== businessId) {
      throw new ServicesRejectedError('not_found', 'No such lead.');
    }
    const [sponsored, request, rules] = await Promise.all([
      this.store.sponsoredLeadOf(leadId),
      this.store.findLeadCreditRequest(leadId),
      this.rulesFor(businessId),
    ]);
    return {
      deliveredAt: lead.deliveredAt,
      sponsored,
      request,
      rules,
      refusal: leadCreditRefusal({
        sponsoredCostMillis: sponsored === null ? null : sponsored.costMillis,
        deliveredAt: lead.deliveredAt,
        now,
        rules,
        requested: request !== null,
      }),
    };
  }

  /** `services.lead_credit_rules` for the business's region; `null` while nobody has set it. */
  private async rulesFor(businessId: string): Promise<ServiceLeadCreditRules | null> {
    const country = (await this.targets.facts(businessId))?.country ?? null;
    try {
      return await this.config.get(
        'services.lead_credit_rules',
        country === null ? {} : { region: country },
      );
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }
}
