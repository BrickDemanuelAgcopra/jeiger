/**
 * Permits — TASK-295 (`BIZ-12` D; PDD §8.15 D, PRD §12 q1500), patterned on
 * Shopee PH's `certification_info` and its two levels (research §7).
 *
 * Four jobs, each the one place it happens:
 *
 * 1. **Filing.** A business files a seller permit (FDA LTO, Mayor's permit) once
 *    and a product certification (FDA CPR / CPN, NMIS, DTI PS/ICC, NTC) per
 *    product: a number, an expiry date and one to five proof files, each a
 *    `permit` media item this business owns (`MEDIA_EVIDENCE.describe`). A
 *    filing lands `reviewing`; filing again while one of that kind is still
 *    under review **replaces** it rather than queueing a second; filing while
 *    one is approved adds the renewal beside it, so the approved one keeps the
 *    product live until the renewal is decided. The business may withdraw one
 *    (`cancelled`).
 * 2. **Review.** An administrator approves or rejects a `reviewing` permit,
 *    audited in the same transaction, and the business is told.
 * 3. **Publishing.** {@link assertPublishable} refuses with 422
 *    `permit_required`, naming each missing or expired kind, while the
 *    product's type requires a kind with no approved, unexpired permit — the
 *    pure `permitBlocks` rule the dashboard draws from.
 * 4. **What a shopper sees.** {@link publicPermitsFor}: the approved, unexpired
 *    kinds the type lists, as label, number and issuer — never a proof.
 *
 * The daily expiry job and the unpublishing that follows a withdrawal live in
 * `PermitEnforcementService`, because they move products through
 * `ProductService`, which asks this service at publishing.
 *
 * Proof URLs are minted by `MEDIA_EVIDENCE.reviewUrls` (short-lived, signed) on
 * the business's and the administrator's reads only.
 */

import { Inject, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  isPermitLive,
  permitBlocks,
  permitBlocksSentence,
  PERMIT_KIND_INFO,
  PERMIT_REQUIRED,
  permitLevelOf,
  permitToday,
  type AdminPermit,
  type Permit,
  type PermitBlocks,
  type PermitDecision,
  type PermitFile,
  type PermitKind,
  type PermitLevel,
  type PermitStatus,
  type ProductPermitRequirement,
  type ProductPermitState,
  type PublicPermit,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_EVIDENCE, type MediaEvidencePort } from '../../content/media/media-evidence.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { BusinessService } from '../listing/business.service.js';
import { PERMIT_OWNER_TYPE } from './permit-media-owner.contributor.js';
import { PRODUCT_AUDIT_ACTIONS, PRODUCT_ENTITY_TYPES } from './product.constants.js';
import {
  ProductPermitStore,
  type PermitQueueFilter,
  type StoredPermit,
} from './product-permit.store.js';

export type PermitRefusal =
  'not_found' | 'wrong_level' | 'not_listed' | 'invalid_proof' | 'decided' | 'not_cancellable';

/** A refusal the dashboard or the console can act on; mapped by the controllers. */
export class PermitRejectedError extends Error {
  constructor(
    readonly reason: PermitRefusal,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = 'PermitRejectedError';
  }
}

/**
 * Publishing refused: a 422 with `reason: 'permit_required'` and the kinds, so
 * the dashboard can point at its Permits section.
 */
export class PermitRequiredError extends UnprocessableEntityException {
  constructor(readonly blocks: PermitBlocks) {
    super({
      message: `File and get approved the permits this product type requires before publishing: ${permitBlocksSentence(blocks)}.`,
      reason: PERMIT_REQUIRED,
      missing: blocks.missing,
      expired: blocks.expired,
    });
    this.name = 'PermitRequiredError';
  }
}

/** The permits a business filed, and the kinds of a product's type, decided together. */
interface ProductStanding {
  readonly businessId: string;
  readonly productTypeId: string | null;
  readonly listed: readonly { permitKind: PermitKind; required: boolean }[];
  readonly business: readonly StoredPermit[];
  readonly product: readonly StoredPermit[];
}

@Injectable()
export class ProductPermitService {
  private readonly logger = new Logger(ProductPermitService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ProductPermitStore,
    private readonly audit: AuditService,
    private readonly config: ConfigStore,
    private readonly businesses: BusinessService,
    private readonly notifications: NotificationsService,
    @Inject(MEDIA_EVIDENCE) private readonly media: MediaEvidencePort,
  ) {}

  /*
   * -------------------------------------------------------------------- reads
   */

  /** A business's seller permits, with signed proof URLs, newest first. */
  async forBusiness(businessId: string): Promise<Permit[]> {
    return this.withProofUrls(await this.store.forBusiness(businessId));
  }

  /**
   * The product editor's Permits section: every kind the type lists, the
   * newest permit of it at its level, whether it is live, and what blocks
   * publishing today.
   */
  async stateFor(
    businessId: string,
    productId: string,
    now = new Date(),
  ): Promise<ProductPermitState> {
    const standing = await this.standingOf(productId);
    if (standing === undefined || standing.businessId !== businessId) {
      throw new PermitRejectedError('not_found', 'No such product.');
    }
    const today = permitToday(now);
    const newest = await this.withProofUrls(
      standing.listed.flatMap((listed) => {
        const pool =
          permitLevelOf(listed.permitKind) === 'business' ? standing.business : standing.product;
        const found = pool.find((permit) => permit.permitKind === listed.permitKind);
        return found === undefined ? [] : [found];
      }),
    );
    const requirements: ProductPermitRequirement[] = standing.listed.map((listed) => {
      const level = permitLevelOf(listed.permitKind);
      const pool = level === 'business' ? standing.business : standing.product;
      return {
        permitKind: listed.permitKind,
        level,
        required: listed.required,
        permit: newest.find((permit) => permit.permitKind === listed.permitKind) ?? null,
        live: pool.some(
          (permit) => permit.permitKind === listed.permitKind && isPermitLive(permit, today),
        ),
      };
    });
    const blocks = this.blocksOf(standing, today);
    return { requirements, blocks: [...blocks.missing, ...blocks.expired] };
  }

  /** The admin queue, oldest first, with proof URLs and names. */
  async queue(filter: PermitQueueFilter): Promise<{ items: AdminPermit[]; total: number }> {
    const page = await this.store.queue(filter);
    const urls = await this.urlsFor(page.items);
    return {
      items: page.items.map((permit) => ({
        ...toWire(permit, urls),
        businessName: permit.businessName,
        productName: permit.productName,
      })),
      total: page.total,
    };
  }

  /**
   * What a shopper sees on a live product: the approved, unexpired permits of
   * the kinds its type lists, seller and product level. Never a proof.
   */
  async publicPermitsFor(productId: string, now = new Date()): Promise<PublicPermit[]> {
    const standing = await this.standingOf(productId);
    if (standing === undefined || standing.listed.length === 0) return [];
    const today = permitToday(now);
    return standing.listed.flatMap((listed) => {
      const pool =
        permitLevelOf(listed.permitKind) === 'business' ? standing.business : standing.product;
      const live = pool.find(
        (permit) => permit.permitKind === listed.permitKind && isPermitLive(permit, today),
      );
      if (live === undefined) return [];
      const info = PERMIT_KIND_INFO[listed.permitKind];
      return [
        { kind: listed.permitKind, label: info.label, number: live.number, issuer: info.issuer },
      ];
    });
  }

  /*
   * --------------------------------------------------------------- publishing
   */

  /** Publishing: every required kind has an approved, unexpired permit. */
  async assertPublishable(
    productId: string,
    manager?: EntityManager,
    now = new Date(),
  ): Promise<void> {
    const blocks = await this.blocksFor(productId, manager, now);
    if (blocks.missing.length > 0 || blocks.expired.length > 0)
      throw new PermitRequiredError(blocks);
  }

  /** The required kinds that would stop this product being published today. */
  async blocksFor(
    productId: string,
    manager?: EntityManager,
    now = new Date(),
  ): Promise<PermitBlocks> {
    const standing = await this.standingOf(productId, manager);
    if (standing === undefined) return { missing: [], expired: [] };
    return this.blocksOf(standing, permitToday(now));
  }

  private blocksOf(standing: ProductStanding, today: string): PermitBlocks {
    const required = standing.listed
      .filter((listed) => listed.required)
      .map((listed) => listed.permitKind);
    return permitBlocks(required, standing.business, standing.product, today);
  }

  private async standingOf(
    productId: string,
    manager?: EntityManager,
  ): Promise<ProductStanding | undefined> {
    const facts = await this.store.productFacts(productId, manager);
    if (facts === undefined) return undefined;
    const listed =
      facts.productTypeId === null
        ? []
        : await this.store.kindsForType(facts.productTypeId, manager);
    if (listed.length === 0) {
      return {
        businessId: facts.businessId,
        productTypeId: facts.productTypeId,
        listed,
        business: [],
        product: [],
      };
    }
    const [business, product] = await Promise.all([
      this.store.forBusiness(facts.businessId, manager),
      this.store.forProduct(productId, manager),
    ]);
    return {
      businessId: facts.businessId,
      productTypeId: facts.productTypeId,
      listed,
      business,
      product,
    };
  }

  /*
   * ------------------------------------------------------------------ filing
   */

  /** File (or replace) a seller permit. */
  async fileForBusiness(businessId: string, input: PermitFile, actorId: string): Promise<Permit> {
    if (permitLevelOf(input.permitKind) !== 'business') {
      throw new PermitRejectedError(
        'wrong_level',
        `${PERMIT_KIND_INFO[input.permitKind].label} is filed on a product, not on the business.`,
        'permitKind',
      );
    }
    await this.businesses.get(businessId).catch(() => {
      throw new PermitRejectedError('not_found', 'No such business.');
    });
    return this.file('business', businessId, businessId, input, actorId);
  }

  /** File (or replace) a product certification of a kind the product's type lists. */
  async fileForProduct(
    businessId: string,
    productId: string,
    input: PermitFile,
    actorId: string,
  ): Promise<Permit> {
    if (permitLevelOf(input.permitKind) !== 'product') {
      throw new PermitRejectedError(
        'wrong_level',
        `${PERMIT_KIND_INFO[input.permitKind].label} is filed once for the business, on its Permits page.`,
        'permitKind',
      );
    }
    const facts = await this.store.productFacts(productId);
    if (facts === undefined || facts.businessId !== businessId) {
      throw new PermitRejectedError('not_found', 'No such product.');
    }
    const listed =
      facts.productTypeId === null ? [] : await this.store.kindsForType(facts.productTypeId);
    if (!listed.some((entry) => entry.permitKind === input.permitKind)) {
      throw new PermitRejectedError(
        'not_listed',
        `This product's type does not take a ${PERMIT_KIND_INFO[input.permitKind].label}.`,
        'permitKind',
      );
    }
    return this.file('product', productId, businessId, input, actorId);
  }

  private async file(
    level: PermitLevel,
    subjectId: string,
    businessId: string,
    input: PermitFile,
    actorId: string,
  ): Promise<Permit> {
    await this.assertProofs(businessId, input.proofMediaIds);
    const write = {
      permitKind: input.permitKind,
      number: input.number.trim(),
      expiresOn: input.expiresOn,
      proofMediaIds: input.proofMediaIds,
    };

    const id = await this.dataSource.transaction(async (manager) => {
      const existing =
        level === 'business'
          ? await this.store.forBusiness(subjectId, manager)
          : await this.store.forProduct(subjectId, manager);
      const reviewing = existing.find(
        (permit) => permit.permitKind === input.permitKind && permit.status === 'reviewing',
      );
      let permitId: string;
      if (reviewing === undefined) {
        permitId = await this.store.insert(level, subjectId, write, actorId, manager);
      } else {
        await this.store.replace(level, reviewing.id, write, actorId, manager);
        permitId = reviewing.id;
      }
      await this.audit.record(
        {
          actorId,
          action: PRODUCT_AUDIT_ACTIONS.permitFile,
          entityType: PRODUCT_ENTITY_TYPES.permit,
          entityId: permitId,
          before: reviewing === undefined ? null : auditView(reviewing),
          after: {
            level,
            businessId,
            ...(level === 'product' ? { productId: subjectId } : {}),
            permitKind: write.permitKind,
            number: write.number,
            expiresOn: write.expiresOn,
            proofCount: write.proofMediaIds.length,
            status: 'reviewing',
          },
        },
        manager,
      );
      return permitId;
    });

    return this.read(level, id);
  }

  /**
   * Every proof is a `permit` file this business owns, an image (the media
   * pipeline takes images, videos and audio, never a PDF) moderation has not
   * rejected.
   */
  private async assertProofs(businessId: string, ids: readonly string[]): Promise<void> {
    if (new Set(ids).size !== ids.length) {
      throw new PermitRejectedError(
        'invalid_proof',
        'The same file is attached twice.',
        'proofMediaIds',
      );
    }
    const facts = await Promise.all(ids.map(async (id) => this.media.describe(id)));
    const bad = facts.some(
      (fact) =>
        fact === null ||
        fact.ownerType !== PERMIT_OWNER_TYPE ||
        fact.ownerId !== businessId ||
        fact.kind !== 'image' ||
        fact.status === 'rejected',
    );
    if (bad) {
      throw new PermitRejectedError(
        'invalid_proof',
        'Upload each proof again as a photo or scan of the permit.',
        'proofMediaIds',
      );
    }
  }

  /**
   * Withdraw a permit (`cancelled`), from `reviewing` or `approved`. Answers
   * the permit as it was, so the caller can unpublish what it stood behind.
   */
  async cancel(
    level: PermitLevel,
    businessId: string,
    permitId: string,
    actorId: string,
    productId?: string,
  ): Promise<StoredPermit> {
    const existing = await this.store.findById(level, permitId);
    if (
      existing === undefined ||
      existing.businessId !== businessId ||
      (productId !== undefined && existing.productId !== productId)
    ) {
      throw new PermitRejectedError('not_found', 'No such permit.');
    }
    await this.dataSource.transaction(async (manager) => {
      const moved = await this.store.transition(
        level,
        permitId,
        ['reviewing', 'approved'],
        { status: 'cancelled' },
        manager,
      );
      if (!moved) {
        throw new PermitRejectedError(
          'not_cancellable',
          'Only a permit under review or approved can be withdrawn.',
        );
      }
      await this.audit.record(
        {
          actorId,
          action: PRODUCT_AUDIT_ACTIONS.permitCancel,
          entityType: PRODUCT_ENTITY_TYPES.permit,
          entityId: permitId,
          before: { status: existing.status },
          after: { status: 'cancelled', level, businessId, permitKind: existing.permitKind },
        },
        manager,
      );
    });
    return existing;
  }

  /*
   * ------------------------------------------------------------------ review
   */

  /** An administrator's decision on a `reviewing` permit, audited in its transaction. */
  async decide(
    level: PermitLevel,
    permitId: string,
    decision: PermitDecision,
    actorId: string,
  ): Promise<Permit> {
    const existing = await this.store.findById(level, permitId);
    if (existing === undefined) throw new PermitRejectedError('not_found', 'No such permit.');
    const note = decision.note?.trim() || null;

    await this.dataSource.transaction(async (manager) => {
      const moved = await this.store.transition(
        level,
        permitId,
        ['reviewing'],
        { status: decision.status, note, reviewedBy: actorId },
        manager,
      );
      if (!moved) {
        throw new PermitRejectedError('decided', 'That permit is no longer under review.');
      }
      await this.audit.record(
        {
          actorId,
          action: PRODUCT_AUDIT_ACTIONS.permitDecide,
          entityType: PRODUCT_ENTITY_TYPES.permit,
          entityId: permitId,
          before: { status: existing.status },
          after: {
            status: decision.status,
            level,
            businessId: existing.businessId,
            ...(existing.productId === null ? {} : { productId: existing.productId }),
            permitKind: existing.permitKind,
            ...(note === null ? {} : { note }),
          },
        },
        manager,
      );
    });

    const stored = await this.store.findById(level, permitId);
    if (stored !== undefined) {
      await this.tell(
        decision.status === 'approved' ? 'business.permit_approved' : 'business.permit_rejected',
        stored,
        `permit:${permitId}:${decision.status}:${stored.updatedAt}`,
      );
    }
    return this.read(level, permitId);
  }

  /*
   * ----------------------------------------------------------------- notices
   */

  /**
   * Tell the business's owner and whoever filed the permit. A notice that
   * cannot be enqueued is logged, never a failed decision.
   */
  async tell(
    templateKey:
      | 'business.permit_approved'
      | 'business.permit_rejected'
      | 'business.permit_expiring'
      | 'business.permit_expired',
    permit: Pick<
      Permit,
      'businessId' | 'permitKind' | 'number' | 'expiresOn' | 'note' | 'productId'
    > & {
      readonly filedBy?: string | null;
    },
    idempotencyKey: string,
    extra: { readonly productNames?: readonly string[] } = {},
  ): Promise<void> {
    try {
      const business = await this.businesses.get(permit.businessId);
      const filed = permit.filedBy ?? (await this.filedByOf(permit));
      const recipients = [
        ...new Set(
          [business.ownerUserId, filed].filter(
            (id): id is string => id !== null && id !== undefined,
          ),
        ),
      ];
      if (recipients.length === 0) return;
      const base = (await this.config.get('notification.business_base_url')).replace(/\/+$/u, '');
      const dashboardUrl =
        permit.productId === null
          ? `${base}/b/${permit.businessId}/permits`
          : `${base}/b/${permit.businessId}/products/${permit.productId}`;
      await this.notifications.trigger({
        templateKey,
        recipients: recipients.map((userId) => ({ userId })),
        variables: {
          businessName: business.name,
          permitLabel: PERMIT_KIND_INFO[permit.permitKind].label,
          permitNumber: permit.number,
          expiresOn: permit.expiresOn,
          note: permit.note ?? '',
          productNames: (extra.productNames ?? []).join(', '),
          dashboardUrl,
        },
        idempotencyKey,
      });
    } catch (error) {
      this.logger.error(
        `could not tell business ${permit.businessId} about its ${permit.permitKind} permit: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async filedByOf(
    permit: Pick<Permit, 'businessId' | 'permitKind' | 'productId'>,
  ): Promise<string | null> {
    const pool =
      permit.productId === null
        ? await this.store.forBusiness(permit.businessId)
        : await this.store.forProduct(permit.productId);
    return pool.find((entry) => entry.permitKind === permit.permitKind)?.filedBy ?? null;
  }

  /*
   * ---------------------------------------------------------------- plumbing
   */

  async read(level: PermitLevel, id: string): Promise<Permit> {
    const row = await this.store.findById(level, id);
    if (row === undefined) throw new PermitRejectedError('not_found', 'No such permit.');
    const [permit] = await this.withProofUrls([row]);
    if (permit === undefined) throw new PermitRejectedError('not_found', 'No such permit.');
    return permit;
  }

  private async withProofUrls(rows: readonly StoredPermit[]): Promise<Permit[]> {
    const urls = await this.urlsFor(rows);
    return rows.map((row) => toWire(row, urls));
  }

  private async urlsFor(rows: readonly StoredPermit[]): Promise<Map<string, string>> {
    const ids = [...new Set(rows.flatMap((row) => row.proofMediaIds))];
    return ids.length === 0 ? new Map() : this.media.reviewUrls(ids);
  }
}

/** The wire shape, with the proof URLs the map holds (absent: not an image, or rejected). */
function toWire(row: StoredPermit, urls: ReadonlyMap<string, string>): Permit {
  return {
    id: row.id,
    level: row.level,
    businessId: row.businessId,
    productId: row.productId,
    permitKind: row.permitKind,
    number: row.number,
    expiresOn: row.expiresOn,
    proofMediaIds: [...row.proofMediaIds],
    proofUrls: row.proofMediaIds.flatMap((id) => {
      const url = urls.get(id);
      return url === undefined ? [] : [url];
    }),
    status: row.status,
    note: row.note,
    reviewedAt: row.reviewedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function auditView(row: StoredPermit): Record<string, unknown> {
  return {
    permitKind: row.permitKind,
    number: row.number,
    expiresOn: row.expiresOn,
    proofCount: row.proofMediaIds.length,
    status: row.status satisfies PermitStatus,
  };
}
