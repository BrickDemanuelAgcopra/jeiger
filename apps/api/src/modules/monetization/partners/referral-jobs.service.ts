/**
 * Referred jobs and their commission (TASK-106a · `MON-3`; feature map §39
 * "accept referred jobs, report job value … referral commission engine (% of
 * job revenue or fixed fee) … payout/claw-back, dispute").
 *
 * ## The life of a job
 *
 * 1. **Opened** when a certified member wins a lead (`service_lead.updated`,
 *    `change: 'won'`) whose category is on the path of a program the member
 *    is certified in — the most specific such program. One job per lead.
 * 2. **Reported**: the member says what the job was worth. The first report
 *    resolves `referral_commission` through `FEE_ENGINE` — the program as the
 *    fee row's partner, the listing's country as its region, the instant the
 *    lead was won as its date — and **fixes those terms on the job**.
 * 3. **Revised or disputed.** A revised value, or an upheld dispute's
 *    corrected one, recomputes the commission under the *fixed* terms, and the
 *    difference is appended as a `charge` or a `clawback`. Nothing is edited.
 *
 * ## What it does not do
 *
 * It moves no money. A commission entry is what the member owes; collecting it
 * — with the membership fee, on a monthly statement charged to the billing
 * member — is TASK-106b, which is where a `transactions` row is written. Until
 * then a claw-back is a smaller amount owed, never a refund.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  commissionNetOf,
  commissionStepTo,
  referralCommissionOf,
  referralFeeTermsOf,
  referralJobTransition,
  referringProgramOf,
  type CommissionEntryCause,
  type DomainEventEnvelope,
  type ReferralDisputeResolution,
  type ReferralFeeTerms,
  type ReferralJob,
  type ReferralJobState,
  type ReferralValueReport,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../business/service-providers/service-providers.port.js';
import {
  BUSINESS_LEADS,
  type BusinessLeadsPort,
} from '../../services/public-api/business-leads.port.js';
import { FEE_ENGINE, FeeCurrencyMismatchError, type FeeEnginePort } from '../fees/fee.port.js';
import { CertifiedProgramsService } from './certified-programs.service.js';
import { PARTNER_AUDIT_ACTIONS, PARTNER_AUDIT_ENTITY_TYPES } from './partners.constants.js';
import { PartnersStore, type EntryRow, type JobRow } from './partners.store.js';
import { PartnerRejectedError } from './partners.types.js';

export type JobOpening =
  | { readonly outcome: 'opened'; readonly job: JobRow }
  | {
      readonly outcome: 'ignored';
      readonly why:
        'not_won' | 'switched_off' | 'unknown_lead' | 'not_certified' | 'no_program' | 'duplicate';
    };

type Payload = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

@Injectable()
export class ReferralJobsService {
  private readonly logger = new Logger(ReferralJobsService.name);

  constructor(
    private readonly store: PartnersStore,
    private readonly programs: CertifiedProgramsService,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(BUSINESS_LEADS) private readonly leads: BusinessLeadsPort,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
  ) {}

  /**
   * `service_lead.updated` → a job, when the lead was won by a certified member
   * in a program covering its category. Every question is asked before the
   * insert, and the insert's unique key is the last word on a redelivery.
   */
  async openFromLeadEvent(envelope: DomainEventEnvelope): Promise<JobOpening> {
    const payload = (envelope.payload ?? {}) as Payload;
    const leadId = text(payload['leadId']);
    const businessId = text(payload['businessId']);
    if (
      payload['change'] !== 'won' ||
      payload['status'] !== 'won' ||
      leadId === null ||
      businessId === null
    ) {
      return { outcome: 'ignored', why: 'not_won' };
    }

    const certified = await this.store.certifiedOf([businessId]);
    if (certified.length === 0) return { outcome: 'ignored', why: 'not_certified' };

    const facts = (await this.providers.describe([businessId])).get(businessId);
    const region = facts?.country ?? null;
    const on = await this.flags.isOn('certified_partners', { country: region ?? undefined });
    if (!on) return { outcome: 'ignored', why: 'switched_off' };

    const lead = await this.leads.get(businessId, leadId);
    if (lead?.categoryId === undefined) return { outcome: 'ignored', why: 'unknown_lead' };

    const programs = await this.store.programsByIds(certified.map((row) => row.programId));
    const path = await this.programs.pathOf(lead.categoryId);
    const program = referringProgramOf(path, programs);
    if (program === null) return { outcome: 'ignored', why: 'no_program' };
    const certification = certified.find((row) => row.programId === program.id);
    if (certification === undefined) return { outcome: 'ignored', why: 'no_program' };

    const job = await this.store.openJob({
      programId: program.id,
      certificationId: certification.id,
      businessId,
      leadId,
      region,
      wonAt: new Date(envelope.occurredAt),
    });
    return job === null ? { outcome: 'ignored', why: 'duplicate' } : { outcome: 'opened', job };
  }

  /* ---------------------------------------------------------------- business */

  async jobsOfBusiness(
    businessId: string,
    page: { readonly after: string | null; readonly limit: number },
  ): Promise<{ items: ReferralJob[]; nextAfter: string | null }> {
    return this.page({ businessId, state: null, ...page });
  }

  async jobOfBusiness(businessId: string, jobId: string): Promise<ReferralJob> {
    const job = await this.store.job(jobId);
    if (job?.businessId !== businessId) throw notFound();
    return this.presentOne(job);
  }

  /**
   * The member reports (or revises) what a job was worth. Never gated by the
   * flag: a member must always be able to say a job was worth less.
   */
  async report(
    businessId: string,
    jobId: string,
    input: ReferralValueReport,
    actorId: string,
  ): Promise<ReferralJob> {
    const seen = await this.store.job(jobId);
    if (seen?.businessId !== businessId) throw notFound();
    // The fee is resolved before the lock (P60) and only for a first report;
    // a revision uses the terms fixed on the job.
    const terms = seen.reportedAt === null ? await this.termsFor(seen, input) : null;

    await this.store.transaction(async (manager) => {
      const job = await this.store.job(jobId, manager, true);
      if (job?.businessId !== businessId) throw notFound();
      if (referralJobTransition(job.state, 'report') === null) {
        throw new PartnerRejectedError(
          'invalid_transition',
          `A ${job.state} job’s value cannot change until its dispute is resolved.`,
        );
      }
      const firstReport = job.reportedAt === null;
      if (!firstReport && job.currency !== input.currency) {
        throw new PartnerRejectedError(
          'invalid',
          `This job was reported in ${job.currency ?? '—'}; a revision must be too.`,
        );
      }
      const fixed = firstReport ? terms : job.feeTerms;
      const reported = await this.store.reportJob(manager, jobId, {
        valueMinor: input.valueMinor,
        currency: input.currency,
        feeTerms: fixed,
        reportedBy: actorId,
        firstReport,
      });
      await this.step(manager, reported, firstReport ? 'reported' : 'revised');
    });
    return this.presentOne(await this.jobOr404(jobId));
  }

  async dispute(businessId: string, jobId: string, reason: string): Promise<ReferralJob> {
    await this.store.transaction(async (manager) => {
      const job = await this.store.job(jobId, manager, true);
      if (job?.businessId !== businessId) throw notFound();
      if (referralJobTransition(job.state, 'dispute') === null) {
        throw new PartnerRejectedError(
          'invalid_transition',
          `A ${job.state} job cannot be disputed; report its value first.`,
        );
      }
      await this.store.disputeJob(manager, jobId, reason);
    });
    return this.presentOne(await this.jobOr404(jobId));
  }

  /* ------------------------------------------------------------------- admin */

  async list(filter: {
    readonly state: ReferralJobState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: ReferralJob[]; nextAfter: string | null }> {
    return this.page({ businessId: null, ...filter });
  }

  async get(jobId: string): Promise<ReferralJob> {
    return this.presentOne(await this.jobOr404(jobId));
  }

  /**
   * An administrator answers a dispute. Upheld: the corrected value, the
   * commission recomputed under the fixed terms, the difference clawed back
   * (or charged). Rejected: the value and the commission stand.
   */
  async resolve(
    jobId: string,
    input: ReferralDisputeResolution,
    actorId: string,
  ): Promise<ReferralJob> {
    await this.store.transaction(async (manager) => {
      const job = await this.store.job(jobId, manager, true);
      if (job === null) throw notFound();
      if (referralJobTransition(job.state, 'resolve') === null) {
        throw new PartnerRejectedError('invalid_transition', `A ${job.state} job has no dispute.`);
      }
      const value = input.outcome === 'upheld' ? (input.valueMinor ?? 0) : (job.valueMinor ?? 0);
      const resolved = await this.store.resolveJob(manager, jobId, {
        valueMinor: value,
        note: input.note,
      });
      if (input.outcome === 'upheld') await this.step(manager, resolved, 'dispute_upheld');
      await this.audit.record(
        {
          actorId,
          action: PARTNER_AUDIT_ACTIONS.disputeResolve,
          entityType: PARTNER_AUDIT_ENTITY_TYPES.referralJob,
          entityId: jobId,
          before: { state: job.state, valueMinor: job.valueMinor },
          after: { state: resolved.state, valueMinor: resolved.valueMinor, outcome: input.outcome },
        },
        manager,
      );
    });
    return this.presentOne(await this.jobOr404(jobId));
  }

  /* ----------------------------------------------------------------- helpers */

  /**
   * The terms the first report fixes. No row (unpriced) and a row in another
   * currency both fix *no* terms — the fee engine's fail-open posture
   * (`commission_ordering`'s precedent); the second is logged as the
   * configuration error it is.
   */
  private async termsFor(
    job: JobRow,
    input: ReferralValueReport,
  ): Promise<ReferralFeeTerms | null> {
    try {
      const resolved = await this.fees.resolveFee(
        {
          stream: 'referral_commission',
          region: job.region ?? undefined,
          partnerId: job.programId,
          at: job.wonAt,
        },
        input.valueMinor,
        input.currency,
      );
      return resolved.row === null ? null : referralFeeTermsOf(resolved.row);
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        this.logger.error(`referral job ${job.id}: ${error.message} — the job is fixed unpriced`);
        return null;
      }
      throw error;
    }
  }

  /** Append the entry that moves the job's net commission to what its value now owes. */
  private async step(
    manager: EntityManager,
    job: JobRow,
    cause: CommissionEntryCause,
  ): Promise<void> {
    if (job.valueMinor === null || job.currency === null) return;
    const entries = await this.store.entriesOf([job.id], manager);
    const charged = commissionNetOf(entries);
    const target = referralCommissionOf(job.feeTerms, job.valueMinor).feeAmount;
    const step = commissionStepTo(charged, target);
    if (step === null) return;
    await this.store.insertEntry(manager, {
      jobId: job.id,
      kind: step.kind,
      cause,
      amountMinor: step.amountMinor,
      currency: job.currency,
      feeScheduleId: job.feeTerms?.feeScheduleId ?? null,
    });
  }

  private async jobOr404(jobId: string): Promise<JobRow> {
    const job = await this.store.job(jobId);
    if (job === null) throw notFound();
    return job;
  }

  private async page(filter: {
    readonly businessId: string | null;
    readonly state: ReferralJobState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: ReferralJob[]; nextAfter: string | null }> {
    const rows = await this.store.jobs({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    const entries = await this.store.entriesOf(page.map((job) => job.id));
    return {
      items: page.map((job) => present(job, entries)),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async presentOne(job: JobRow): Promise<ReferralJob> {
    return present(job, await this.store.entriesOf([job.id]));
  }
}

function present(job: JobRow, entries: readonly EntryRow[]): ReferralJob {
  const own = entries.filter((entry) => entry.jobId === job.id);
  return {
    id: job.id,
    programId: job.programId,
    certificationId: job.certificationId,
    businessId: job.businessId,
    leadId: job.leadId,
    state: job.state,
    region: job.region,
    valueMinor: job.valueMinor,
    currency: job.currency,
    commissionMinor: commissionNetOf(own),
    priced: job.feeTerms !== null,
    disputeReason: job.disputeReason,
    resolutionNote: job.resolutionNote,
    wonAt: job.wonAt.toISOString(),
    reportedAt: job.reportedAt?.toISOString() ?? null,
    entries: own.map((entry) => ({
      kind: entry.kind,
      cause: entry.cause,
      amountMinor: entry.amountMinor,
      currency: entry.currency,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
}

function notFound(): PartnerRejectedError {
  return new PartnerRejectedError('not_found', 'No such referred job.');
}
