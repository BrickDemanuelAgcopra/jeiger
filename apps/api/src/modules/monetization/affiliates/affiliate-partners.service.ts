/**
 * The partner registry and its contracts (TASK-106c · `MON-4`; feature map §39
 * "Partner registry, affiliate program (commission rules, tracking codes,
 * cookie windows)").
 *
 * ## What a partner is
 *
 * The thing `fee_schedule.partner_id` names (PRD §12 q788): an affiliate, a
 * brand or an integration (q1108). A partner may **be** a business — it then
 * links and earns from that business's dashboard — or **be** one account.
 * Either is who a self-referral is. Only an administrator activates one.
 *
 * ## What a contract is
 *
 * The agreement's dates, cookie window and attribution model. **The rate is
 * not on it**: it is the `affiliate_commission` `fee_schedule` row keyed on the
 * partner (`MON-1`), so it is written, previewed and audited where every other
 * rate is. At most one contract is active; activating another ends it in the
 * same transaction.
 */

import { Injectable } from '@nestjs/common';
import {
  partnerActionNeedsReason,
  partnerContractTransition,
  partnerTransition,
  type AffiliateApplication,
  type BusinessAffiliate,
  type Partner,
  type PartnerContract,
  type PartnerContractInput,
  type PartnerInput,
  type PartnerKind,
  type PartnerState,
  type PartnerTransition,
  type PartnerUpdate,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { BusinessService } from '../../business/listing/business.service.js';
import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AFFILIATE_AUDIT_ACTIONS, AFFILIATE_AUDIT_ENTITY_TYPES } from './affiliates.constants.js';
import {
  AffiliatesStore,
  ONE_ACTIVE_CONTRACT,
  ONE_LIVE_ORDERING_PROVIDER,
  ONE_LIVE_PARTNER_CONSTRAINTS,
  type ContractRow,
  type PartnerRow,
} from './affiliates.store.js';
import { AffiliateRejectedError } from './affiliates.types.js';

@Injectable()
export class AffiliatePartnersService {
  constructor(
    private readonly store: AffiliatesStore,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    private readonly businesses: BusinessService,
  ) {}

  /* ------------------------------------------------------------------- admin */

  async list(filter: {
    readonly state: PartnerState | null;
    readonly kind: PartnerKind | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: Partner[]; nextAfter: string | null }> {
    const rows = await this.store.partners({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    const contracts = await this.store.activeContractsOf(page.map((row) => row.id));
    return {
      items: page.map((row) =>
        partnerView(row, contracts.find((contract) => contract.partnerId === row.id) ?? null),
      ),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(partnerId: string): Promise<Partner> {
    return this.present(await this.partnerOr404(partnerId));
  }

  async create(input: PartnerInput, actorId: string): Promise<Partner> {
    if (input.businessId !== null) await this.businessOrInvalid(input.businessId);
    const orderingProvider = input.orderingProvider ?? null;
    assertOrderingProviderFits(input.kind, orderingProvider);
    const created = await this.uniquely(() =>
      this.store.transaction(async (manager) => {
        const row = await this.store.insertPartner(manager, {
          ...input,
          orderingProvider,
          createdBy: actorId,
        });
        await this.record(manager, actorId, AFFILIATE_AUDIT_ACTIONS.partnerCreate, row.id, null, {
          kind: row.kind,
          name: row.name,
          country: row.country,
          businessId: row.businessId,
          userId: row.userId,
          orderingProvider: row.orderingProvider,
        });
        return row;
      }),
    );
    return this.present(created);
  }

  async update(partnerId: string, input: PartnerUpdate, actorId: string): Promise<Partner> {
    const updated = await this.uniquely(() =>
      this.store.transaction(async (manager) => {
        const before = await this.store.partner(partnerId, manager, true);
        if (before === null) throw notFound();
        const orderingProvider =
          input.orderingProvider === undefined ? before.orderingProvider : input.orderingProvider;
        assertOrderingProviderFits(before.kind, orderingProvider);
        const row = await this.store.updatePartner(manager, partnerId, {
          name: input.name,
          website: input.website,
          notes: input.notes,
          orderingProvider,
        });
        await this.record(
          manager,
          actorId,
          AFFILIATE_AUDIT_ACTIONS.partnerUpdate,
          partnerId,
          {
            name: before.name,
            website: before.website,
            notes: before.notes,
            orderingProvider: before.orderingProvider,
          },
          {
            name: row.name,
            website: row.website,
            notes: row.notes,
            orderingProvider: row.orderingProvider,
          },
        );
        return row;
      }),
    );
    return this.present(updated);
  }

  /**
   * Activate, suspend, reinstate or terminate. Suspending or terminating stops
   * clicks and new attributions at once (both read the partner's state); a
   * terminated partner never returns.
   */
  async transition(partnerId: string, input: PartnerTransition, actorId: string): Promise<Partner> {
    const moved = await this.store.transaction(async (manager) => {
      const before = await this.store.partner(partnerId, manager, true);
      if (before === null) throw notFound();
      const to = partnerTransition(before.state, input.action);
      if (to === null) {
        throw new AffiliateRejectedError(
          'invalid_transition',
          `A ${before.state} partner cannot be told to ${input.action}.`,
        );
      }
      if (partnerActionNeedsReason(input.action) && input.reason === null) {
        throw new AffiliateRejectedError('invalid', `To ${input.action} a partner, give a reason.`);
      }
      const row = await this.store.setPartnerState(manager, partnerId, to, input.reason);
      if (to === 'terminated') {
        for (const contract of await this.store.activeContractsOf([partnerId], manager)) {
          // oxlint-disable-next-line no-await-in-loop -- at most one active contract.
          await this.store.setContractState(manager, contract.id, 'ended', new Date());
        }
      }
      await this.record(
        manager,
        actorId,
        AFFILIATE_AUDIT_ACTIONS.partnerTransition,
        partnerId,
        { state: before.state },
        { state: row.state, action: input.action, reason: input.reason },
      );
      return row;
    });
    return this.present(moved);
  }

  async contracts(partnerId: string): Promise<PartnerContract[]> {
    await this.partnerOr404(partnerId);
    return (await this.store.contractsOf(partnerId)).map(contractView);
  }

  async createContract(
    partnerId: string,
    input: PartnerContractInput,
    actorId: string,
  ): Promise<PartnerContract> {
    const created = await this.store.transaction(async (manager) => {
      const partner = await this.store.partner(partnerId, manager, true);
      if (partner === null) throw notFound();
      if (partner.state === 'terminated') {
        throw new AffiliateRejectedError('not_active', 'A terminated partner takes no contract.');
      }
      const row = await this.store.insertContract(manager, {
        partnerId,
        startsAt: new Date(input.startsAt),
        endsAt: input.endsAt === null ? null : new Date(input.endsAt),
        cookieWindowDays: input.cookieWindowDays,
        attributionModel: input.attributionModel,
        terms: input.terms,
        createdBy: actorId,
      });
      await this.record(manager, actorId, AFFILIATE_AUDIT_ACTIONS.contractCreate, row.id, null, {
        partnerId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        cookieWindowDays: input.cookieWindowDays,
        attributionModel: input.attributionModel,
      });
      return row;
    });
    return contractView(created);
  }

  /**
   * Activate a draft (ending the partner's active contract in the same
   * transaction), or end one. A click already taken keeps the window it was
   * given; a contract change governs the next click.
   */
  async transitionContract(
    partnerId: string,
    contractId: string,
    action: 'activate' | 'end',
    actorId: string,
    now = new Date(),
  ): Promise<PartnerContract> {
    const moved = await this.uniquely(() =>
      this.store.transaction(async (manager) => {
        const partner = await this.store.partner(partnerId, manager, true);
        if (partner === null) throw notFound();
        const contract = await this.store.contract(contractId, manager, true);
        if (contract?.partnerId !== partnerId) throw notFound();
        const to = partnerContractTransition(contract.state, action);
        if (to === null) {
          throw new AffiliateRejectedError(
            'invalid_transition',
            `A ${contract.state} contract cannot be told to ${action}.`,
          );
        }
        if (to === 'active') {
          if (partner.state === 'terminated') {
            throw new AffiliateRejectedError(
              'not_active',
              'A terminated partner takes no contract.',
            );
          }
          for (const active of await this.store.activeContractsOf([partnerId], manager)) {
            // oxlint-disable-next-line no-await-in-loop -- at most one active contract.
            await this.store.setContractState(manager, active.id, 'ended', now);
          }
        }
        const row = await this.store.setContractState(manager, contractId, to, now);
        await this.record(
          manager,
          actorId,
          AFFILIATE_AUDIT_ACTIONS.contractTransition,
          contractId,
          { state: contract.state },
          { state: row.state, partnerId },
        );
        return row;
      }),
    );
    return contractView(moved);
  }

  /* ---------------------------------------------------------------- business */

  /** The business's own standing: the live partner it is, without the administrators' notes. */
  async ofBusiness(businessId: string): Promise<BusinessAffiliate> {
    const row = await this.store.livePartnerOfBusiness(businessId);
    if (row === null) return { partner: null };
    const { notes: _notes, ...partner } = await this.present(row);
    return { partner };
  }

  /**
   * A business asks to become an affiliate (feature map §39 "Affiliate link
   * generation for businesses"). It is registered `pending`; an administrator
   * activates it and writes its contract and rate. Asked of the flag at the act.
   */
  async apply(
    businessId: string,
    input: AffiliateApplication,
    actorId: string,
  ): Promise<BusinessAffiliate> {
    await this.businessOrInvalid(businessId);
    if (!(await this.flags.isOn('affiliates', { country: input.country }))) {
      throw new AffiliateRejectedError('switched_off', 'The affiliate program is not open here.');
    }
    await this.uniquely(() =>
      this.store.transaction((manager) =>
        this.store.insertPartner(manager, {
          kind: 'affiliate',
          name: input.name,
          country: input.country,
          businessId,
          userId: null,
          website: input.website,
          notes: null,
          orderingProvider: null,
          createdBy: actorId,
        }),
      ),
    );
    return this.ofBusiness(businessId);
  }

  /* ----------------------------------------------------------------- helpers */

  /** The partner a business is, for routes that act as it. */
  async partnerOfBusiness(businessId: string): Promise<PartnerRow> {
    const row = await this.store.livePartnerOfBusiness(businessId);
    if (row === null) {
      throw new AffiliateRejectedError('not_found', 'This business is not an affiliate partner.');
    }
    return row;
  }

  async partnerOr404(partnerId: string): Promise<PartnerRow> {
    const row = await this.store.partner(partnerId);
    if (row === null) throw notFound();
    return row;
  }

  private async present(row: PartnerRow): Promise<Partner> {
    const [contract] = await this.store.activeContractsOf([row.id]);
    return partnerView(row, contract ?? null);
  }

  private async businessOrInvalid(businessId: string): Promise<void> {
    try {
      await this.businesses.get(businessId);
    } catch {
      throw new AffiliateRejectedError('not_found', 'No such business.');
    }
  }

  /** Map the registry's partial unique indexes to the refusals they are. */
  private async uniquely<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const constraint = (error as { constraint?: unknown }).constraint;
      if ((ONE_LIVE_PARTNER_CONSTRAINTS as readonly unknown[]).includes(constraint)) {
        throw new AffiliateRejectedError(
          'already_partner',
          'That business or account is already a partner.',
        );
      }
      if (constraint === ONE_LIVE_ORDERING_PROVIDER) {
        throw new AffiliateRejectedError(
          'ordering_provider_taken',
          'Another live partner already is that ordering provider.',
        );
      }
      if (constraint === ONE_ACTIVE_CONTRACT) {
        throw new AffiliateRejectedError(
          'invalid_transition',
          'Another contract was activated at the same moment; try again.',
        );
      }
      throw error;
    }
  }

  private async record(
    manager: EntityManager,
    actorId: string,
    action: string,
    entityId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: action.startsWith('partner_contract')
          ? AFFILIATE_AUDIT_ENTITY_TYPES.contract
          : AFFILIATE_AUDIT_ENTITY_TYPES.partner,
        entityId,
        before,
        after,
      },
      manager,
    );
  }
}

/** Only an integration partner is an ordering provider (TASK-106i, q882). */
function assertOrderingProviderFits(kind: PartnerKind, orderingProvider: string | null): void {
  if (orderingProvider !== null && kind !== 'integration') {
    throw new AffiliateRejectedError(
      'invalid',
      'Only an integration partner can be an ordering provider.',
    );
  }
}

function notFound(): AffiliateRejectedError {
  return new AffiliateRejectedError('not_found', 'No such partner.');
}

export function contractView(row: ContractRow): PartnerContract {
  return {
    id: row.id,
    partnerId: row.partnerId,
    state: row.state,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    cookieWindowDays: row.cookieWindowDays,
    attributionModel: row.attributionModel,
    terms: row.terms,
    activatedAt: row.activatedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function partnerView(row: PartnerRow, contract: ContractRow | null): Partner {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    country: row.country,
    businessId: row.businessId,
    userId: row.userId,
    website: row.website,
    notes: row.notes,
    state: row.state,
    stateReason: row.stateReason,
    orderingProvider: row.orderingProvider,
    contract: contract === null ? null : contractView(contract),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
