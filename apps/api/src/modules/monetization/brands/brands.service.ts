/**
 * The brand registry (TASK-107a · `MON-4`; feature map §39 "Brand/tenant
 * manager"; ADR-011 §5).
 *
 * An administrator registers a brand `draft` for a `brand`-kind partner and
 * activates it once that partner is active; only then does the directory
 * resolve requests to it. The operator's dashboard reaches a brand only
 * through {@link operatedBy}: the business's live partner must be the brand's
 * operator, and any other brand — however its id was learned — is the same
 * `not_found` as none (ADR-011 §6, the isolation rule).
 *
 * Every write is audited in its own transaction and invalidates the directory
 * after it commits.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  brandActionNeedsReason,
  brandTransition,
  type Brand,
  type BrandInput,
  type BrandList,
  type BrandState,
  type BrandTransition,
  type BrandUpdate,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  BRAND_PARTNERS,
  type BrandPartner,
  type BrandPartnersPort,
} from '../affiliates/brand-partners.port.js';
import { BrandDirectory } from './brand-directory.service.js';
import { BRAND_AUDIT, BRAND_AUDIT_ENTITY } from './brands.constants.js';
import { BrandsStore } from './brands.store.js';
import { BrandRejectedError, type BrandRow } from './brands.types.js';

export function toBrand(row: BrandRow): Brand {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    state: row.state,
    stateReason: row.stateReason,
    operatorPartnerId: row.operatorPartnerId,
    defaultCountry: row.defaultCountry,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class BrandsService {
  constructor(
    private readonly store: BrandsStore,
    private readonly directory: BrandDirectory,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    @Inject(BRAND_PARTNERS) private readonly partners: BrandPartnersPort,
  ) {}

  async list(filter: {
    readonly state: BrandState | null;
    readonly operatorPartnerId: string | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<BrandList> {
    const rows = await this.store.brands({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      items: page.map(toBrand),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(id: string): Promise<Brand> {
    return toBrand(await this.row(id));
  }

  async row(id: string): Promise<BrandRow> {
    const row = await this.store.brand(id);
    if (row === null) throw new BrandRejectedError('not_found', 'No such brand.');
    return row;
  }

  async create(input: BrandInput, actorId: string): Promise<Brand> {
    await this.requireSwitchedOn();
    await this.operatorPartner(input.operatorPartnerId);

    const created = await this.store.transaction(async (manager) => {
      const row = await this.store.insertBrand(manager, input);
      if (row === null) {
        throw new BrandRejectedError('slug_taken', 'A brand with that slug exists, or existed.');
      }
      await this.audit.record(
        {
          actorId,
          action: BRAND_AUDIT.create,
          entityType: BRAND_AUDIT_ENTITY.brand,
          entityId: row.id,
          before: null,
          after: toBrand(row),
        },
        manager,
      );
      return row;
    });
    await this.directory.invalidate();
    return toBrand(created);
  }

  async update(id: string, input: BrandUpdate, actorId: string): Promise<Brand> {
    const updated = await this.store.transaction(async (manager) => {
      const before = await this.store.brand(id, manager, true);
      if (before === null) throw new BrandRejectedError('not_found', 'No such brand.');
      if (before.state === 'retired') {
        throw new BrandRejectedError('invalid_transition', 'A retired brand never changes.');
      }
      const after = await this.store.updateBrand(manager, id, input);
      await this.audit.record(
        {
          actorId,
          action: BRAND_AUDIT.update,
          entityType: BRAND_AUDIT_ENTITY.brand,
          entityId: id,
          before: toBrand(before),
          after: toBrand(after),
        },
        manager,
      );
      return after;
    });
    await this.directory.invalidate();
    return toBrand(updated);
  }

  async transition(id: string, input: BrandTransition, actorId: string): Promise<Brand> {
    if (brandActionNeedsReason(input.action) && input.reason === null) {
      throw new BrandRejectedError('reason_required', 'Say why the brand is being taken down.');
    }
    const current = await this.row(id);
    // Asked before the row lock (P60): the partner is another table's answer.
    if (input.action === 'activate' || input.action === 'reinstate') {
      const partner = await this.operatorPartner(current.operatorPartnerId);
      if (partner.state !== 'active') {
        throw new BrandRejectedError(
          'partner_not_active',
          'The brand’s operator partner must be active before its storefront opens.',
        );
      }
    }

    const moved = await this.store.transaction(async (manager) => {
      const before = await this.store.brand(id, manager, true);
      if (before === null) throw new BrandRejectedError('not_found', 'No such brand.');
      const next = brandTransition(before.state, input.action);
      if (next === null) {
        throw new BrandRejectedError(
          'invalid_transition',
          `A ${before.state} brand cannot be told to ${input.action}.`,
        );
      }
      const reason = brandActionNeedsReason(input.action) ? input.reason : null;
      const after = await this.store.setBrandState(manager, id, next, reason);
      await this.audit.record(
        {
          actorId,
          action: BRAND_AUDIT.transition,
          entityType: BRAND_AUDIT_ENTITY.brand,
          entityId: id,
          before: toBrand(before),
          after: toBrand(after),
        },
        manager,
      );
      return after;
    });
    await this.directory.invalidate();
    return toBrand(moved);
  }

  /* --------------------------------------------------------------- operators */

  /** The brands this business operates, newest first. */
  async operatedList(
    businessId: string,
    page: { readonly after: string | null; readonly limit: number },
  ): Promise<BrandList> {
    const partner = await this.partners.partnerOfBusiness(businessId);
    if (partner?.kind !== 'brand') return { items: [], nextAfter: null };
    return this.list({ state: null, operatorPartnerId: partner.partnerId, ...page });
  }

  /**
   * The brand, when this business operates it — the isolation rule. A brand
   * another business operates is `not_found`, exactly like one that does not
   * exist, so an id learned elsewhere tells nothing.
   */
  async operatedBy(businessId: string, brandId: string): Promise<BrandRow> {
    const [partner, row] = await Promise.all([
      this.partners.partnerOfBusiness(businessId),
      this.store.brand(brandId),
    ]);
    if (
      row === null ||
      partner === null ||
      partner.kind !== 'brand' ||
      row.operatorPartnerId !== partner.partnerId
    ) {
      throw new BrandRejectedError('not_found', 'No such brand.');
    }
    return row;
  }

  /* ------------------------------------------------------------------ helpers */

  async requireSwitchedOn(): Promise<void> {
    if (!(await this.flags.isOn('white_label'))) {
      throw new BrandRejectedError('switched_off', 'White-label brands are switched off.');
    }
  }

  private async operatorPartner(partnerId: string): Promise<BrandPartner> {
    const partner = await this.partners.partner(partnerId);
    if (partner?.kind !== 'brand' || partner.state === 'terminated') {
      throw new BrandRejectedError(
        'not_brand_partner',
        'A brand is operated by a live partner of the `brand` kind.',
      );
    }
    return partner;
  }
}
