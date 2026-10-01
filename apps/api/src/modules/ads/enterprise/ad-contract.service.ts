/**
 * The enterprise contract manager (P101c · `ADS-3`; feature map §39
 * "Enterprise contract manager, custom pricing, invoicing terms"; ADR-143 §1).
 *
 * | Act | Who | Rule |
 * |---|---|---|
 * | offer | an administrator (`permission.ad.manage`) | the organization exists and is active, has no open contract (q976), every line sellable (`contractLineProblems`), every named location an active location of it |
 * | edit | the same | only while `offered` — an accepted contract's terms are what its billing member agreed to |
 * | accept | the organization's billing member (`permission.billing.manage` there, `enterprise.ads`) | a saved card, the organization active — the consent to be charged off-session |
 * | end | an administrator, or the term running out | its campaigns complete with it; what it owes is still invoiced |
 *
 * Every administrator's act is audited inside its own transaction; an
 * acceptance is recorded on the row (`accepted_by`, `accepted_at`).
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  canTransitionCampaign,
  canTransitionContract,
  type AdCampaignStatus,
  contractToday,
  type AdContractActor,
  type AdContractStatus,
  type AdContractWrite,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from '../../business/organizations/organization-locations.port.js';
import { AD_BILLING, type AdBillingPort } from '../../commerce/ad-billing/ad-billing.port.js';
import { AuditService } from '../../config/audit.service.js';
import { AdsAnnouncer } from '../ads.announcer.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import type { AdContractRow } from '../entities/ads.entities.js';
import { AdCandidateCache } from '../serving/ad-candidate.cache.js';
import { EnterpriseAdsStore, type ContractWithLines } from './enterprise-ads.store.js';

/** The statuses of a campaign that has served, which `completed` rather than `cancelled` ends. */
const RAN: ReadonlySet<AdCampaignStatus> = new Set(['active', 'paused', 'suspended']);

export const CONTRACT_AUDIT_ACTIONS = {
  offer: 'ads.contract.offer',
  update: 'ads.contract.update',
  end: 'ads.contract.end',
} as const;

@Injectable()
export class AdContractService {
  constructor(
    private readonly store: EnterpriseAdsStore,
    private readonly ads: AdsStore,
    private readonly announcer: AdsAnnouncer,
    private readonly audit: AuditService,
    private readonly candidates: AdCandidateCache,
    @Inject(AD_BILLING) private readonly billing: AdBillingPort,
    @Inject(ORGANIZATION_LOCATIONS) private readonly organizations: OrganizationLocationsPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async withLines(contract: AdContractRow): Promise<ContractWithLines> {
    const lines = await this.store.linesOf([contract.id]);
    return { contract, lines: lines.get(contract.id) ?? [] };
  }

  async get(contractId: string): Promise<ContractWithLines> {
    const contract = await this.store.findContract(contractId);
    if (contract === null) throw new AdsRejectedError('not_found', 'There is no such contract.');
    return this.withLines(contract);
  }

  /** One organization's contract; another's is the same 404 as none. */
  async getForOrganization(organizationId: string, contractId: string): Promise<ContractWithLines> {
    const found = await this.get(contractId);
    if (found.contract.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such contract.');
    }
    return found;
  }

  async listForOrganization(organizationId: string): Promise<ContractWithLines[]> {
    const contracts = await this.store.contractsOf(organizationId);
    const lines = await this.store.linesOf(contracts.map((contract) => contract.id));
    return contracts.map((contract) => ({ contract, lines: lines.get(contract.id) ?? [] }));
  }

  async list(filter: {
    readonly status?: AdContractStatus | undefined;
    readonly organizationId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: ContractWithLines[]; readonly total: number }> {
    const { rows, total } = await this.store.listContracts(filter);
    const lines = await this.store.linesOf(rows.map((row) => row.id));
    return {
      items: rows.map((contract) => ({ contract, lines: lines.get(contract.id) ?? [] })),
      total,
    };
  }

  /* ------------------------------------------------------------------ admin */

  async offer(write: AdContractWrite, adminId: string): Promise<ContractWithLines> {
    await this.assertOfferable(write);
    const contract = await this.store.transaction(async (manager) => {
      if ((await this.store.openContractOf(write.organizationId, manager)) !== null) {
        throw new AdsRejectedError(
          'contract_open',
          'This organization already has an offered or active contract; end it first.',
        );
      }
      const row = await this.store.insertContract(
        manager,
        {
          organizationId: write.organizationId,
          currency: write.currency,
          timezone: write.timezone,
          invoicePeriod: write.invoicePeriod,
          netDays: write.netDays,
          startsOn: write.startsOn,
          endsOn: write.endsOn ?? null,
          note: write.note ?? null,
          createdBy: adminId,
        },
        write.lines,
      );
      await this.audit.record(
        {
          actorId: adminId,
          action: CONTRACT_AUDIT_ACTIONS.offer,
          entityType: 'ad_contract',
          entityId: row.id,
          before: null,
          after: auditTermsOf(write),
        },
        manager,
      );
      return row;
    });
    return this.withLines(contract);
  }

  /** Change an offered contract's terms; the organization and nothing accepted move. */
  async update(
    contractId: string,
    write: AdContractWrite,
    adminId: string,
  ): Promise<ContractWithLines> {
    await this.assertOfferable(write);
    await this.store.transaction(async (manager) => {
      const locked = await this.lockOrRefuse(manager, contractId);
      if (locked.status !== 'offered') {
        throw new AdsRejectedError(
          'invalid_transition',
          'Only an offered contract can be changed; an accepted one is what was agreed.',
        );
      }
      if (locked.organizationId !== write.organizationId) {
        throw new AdsRejectedError(
          'invalid_transition',
          'A contract stays with the organization it was offered to.',
        );
      }
      await this.store.patchContract(manager, contractId, {
        currency: write.currency,
        timezone: write.timezone,
        invoicePeriod: write.invoicePeriod,
        netDays: write.netDays,
        startsOn: write.startsOn,
        endsOn: write.endsOn ?? null,
        note: write.note ?? null,
      });
      await this.store.replaceLines(manager, contractId, write.lines);
      await this.audit.record(
        {
          actorId: adminId,
          action: CONTRACT_AUDIT_ACTIONS.update,
          entityType: 'ad_contract',
          entityId: contractId,
          before: { status: locked.status },
          after: auditTermsOf(write),
        },
        manager,
      );
    });
    return this.get(contractId);
  }

  /**
   * End a contract — withdraw an offer, or stop an active one. Its campaigns
   * complete with it; what it has already earned is still invoiced, because
   * the invoice run reads every contract that was ever accepted.
   */
  async end(contractId: string, note: string, adminId: string): Promise<ContractWithLines> {
    await this.endAs(contractId, 'admin', adminId, note);
    return this.get(contractId);
  }

  /** The daily job: an active contract past its last day ends by itself. */
  async endPastTerm(now: Date, limit: number): Promise<number> {
    const due = await this.store.contractsPastTerm(now, limit);
    let ended = 0;
    for (const id of due) {
      // oxlint-disable-next-line no-await-in-loop -- one contract at a time, each under its lock.
      if (await this.endAs(id, 'system', null, 'term ended', now)) ended += 1;
    }
    return ended;
  }

  /* ----------------------------------------------------------- organization */

  /**
   * The organization's billing member accepts an offered contract — the
   * consent to be charged off-session under its terms. The caller holds
   * `permission.billing.manage` at the organization (the route) and
   * `enterprise.ads` (the route's `@Requires`); this asks the rest.
   */
  async accept(
    organizationId: string,
    contractId: string,
    userId: string,
    now = new Date(),
  ): Promise<ContractWithLines> {
    const organization = await this.organizations.organizationOf(organizationId);
    if (organization?.status !== 'active') {
      throw new AdsRejectedError(
        'enterprise_unavailable',
        'A suspended or closed organization cannot take on a contract.',
      );
    }
    if (!(await this.billing.hasSavedMethod(userId))) {
      throw new AdsRejectedError(
        'no_billing',
        'Save a card first: an accepted contract’s invoices are charged to it when they fall due.',
      );
    }
    await this.store.transaction(async (manager) => {
      const locked = await this.lockOrRefuse(manager, contractId);
      if (locked.organizationId !== organizationId) {
        throw new AdsRejectedError('not_found', 'There is no such contract.');
      }
      this.assertMove(locked.status, 'active', 'billing_member');
      const today = contractToday(now, locked.timezone);
      if (locked.endsOn !== null && locked.endsOn < today) {
        throw new AdsRejectedError(
          'invalid_transition',
          'This offer’s term has already ended; ask for a new one.',
        );
      }
      await this.store.patchContract(manager, contractId, {
        status: 'active',
        billingUserId: userId,
        acceptedBy: userId,
        acceptedAt: now,
      });
    });
    this.candidates.invalidate();
    return this.get(contractId);
  }

  /* ---------------------------------------------------------------- private */

  /**
   * Refuse an offer an organization could never use: unknown or inactive, or
   * a line naming a listing that is not its active location now. Lines are
   * already sellable — the schema asked `contractLineProblems`.
   */
  private async assertOfferable(write: AdContractWrite): Promise<void> {
    const organization = await this.organizations.organizationOf(write.organizationId);
    if (organization === null)
      throw new AdsRejectedError('not_found', 'There is no such organization.');
    if (organization.status !== 'active') {
      throw new AdsRejectedError(
        'enterprise_unavailable',
        'A suspended or closed organization cannot be offered a contract.',
      );
    }
    const named = write.lines.flatMap((line) => line.locationIds);
    if (named.length === 0) return;
    const active = new Set(
      (await this.organizations.activeLocationsOf(write.organizationId)).map(
        (location) => location.businessId,
      ),
    );
    const strangers = [...new Set(named)].filter((id) => !active.has(id));
    if (strangers.length > 0) {
      throw new AdsRejectedError(
        'location_not_covered',
        'A line names a listing that is not one of this organization’s active locations.',
        { locationIds: strangers },
      );
    }
  }

  private async endAs(
    contractId: string,
    actor: AdContractActor,
    actorId: string | null,
    note: string,
    now = new Date(),
  ): Promise<boolean> {
    const completed = await this.store.transaction(async (manager) => {
      const locked = await this.lockOrRefuse(manager, contractId);
      if (actor === 'system' && locked.status !== 'active') return null;
      this.assertMove(locked.status, 'ended', actor);
      await this.store.patchContract(manager, contractId, {
        status: 'ended',
        endedBy: actorId,
        endedAt: now,
        endNote: note,
      });
      const running = await this.store.runningCampaignsOfContract(manager, contractId);
      for (const campaign of running) {
        // One that ran has finished; one that never did is cancelled. Either
        // way it cannot serve again, and the table says who may do which.
        const to = RAN.has(campaign.status) ? 'completed' : 'cancelled';
        if (!canTransitionCampaign(campaign.status, to, 'system')) continue;
        // oxlint-disable-next-line no-await-in-loop -- each campaign of one contract, in its transaction.
        await this.ads.transition(
          manager,
          campaign,
          to,
          { type: 'system', id: null },
          'contract ended',
        );
      }
      if (actor === 'admin' && actorId !== null) {
        await this.audit.record(
          {
            actorId,
            action: CONTRACT_AUDIT_ACTIONS.end,
            entityType: 'ad_contract',
            entityId: contractId,
            before: { status: locked.status },
            after: { status: 'ended', note },
          },
          manager,
        );
      }
      return running;
    });
    if (completed === null) return false;
    this.candidates.invalidate();
    for (const campaign of completed) {
      // oxlint-disable-next-line no-await-in-loop -- announced after commit.
      await this.announcer.changed(campaign, 'completed', { type: 'system', id: null });
    }
    return true;
  }

  private assertMove(from: AdContractStatus, to: AdContractStatus, actor: AdContractActor): void {
    if (!canTransitionContract(from, to, actor)) {
      throw new AdsRejectedError(
        'invalid_transition',
        from === 'ended' ? 'The contract has ended.' : `An ${from} contract cannot become ${to}.`,
      );
    }
  }

  private async lockOrRefuse(manager: EntityManager, contractId: string): Promise<AdContractRow> {
    const locked = await this.store.lockContract(manager, contractId);
    if (locked === null) throw new AdsRejectedError('not_found', 'There is no such contract.');
    return locked;
  }
}

/** What the audit row keeps of an offer: the terms, never anybody's card. */
function auditTermsOf(write: AdContractWrite): Record<string, unknown> {
  return {
    organizationId: write.organizationId,
    currency: write.currency,
    invoicePeriod: write.invoicePeriod,
    netDays: write.netDays,
    startsOn: write.startsOn,
    endsOn: write.endsOn ?? null,
    lines: write.lines.map((line) => ({
      product: line.product,
      pricing: line.pricing,
      priceMinor: line.priceMinor,
      dailyCapMinor: line.dailyCapMinor ?? null,
      locations: line.locationIds.length,
    })),
  };
}
