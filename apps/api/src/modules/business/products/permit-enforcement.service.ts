/**
 * What happens to live products when a permit stops standing behind them —
 * TASK-295 (`BIZ-12` D, PDD §8.15 D: "A daily job moves a product whose
 * required permit has expired back to `draft` and tells the business").
 *
 * Its own service because it moves products **through `ProductService`** (so
 * the audit row, the `product.updated` event, the featured flag and the search
 * index follow as they do for any unpublish), while `ProductService` asks
 * `ProductPermitService` at publishing — one class doing both would be a cycle.
 *
 * - {@link sweep}: the daily pass (`product.permit_sweep_cron`). Live products
 *   whose type requires a kind whose approved permit lapsed — with no approved
 *   renewal — go back to `draft`, and the business is told once per lapsed
 *   permit per day. Permits expiring in `product.permit_expiry_notice_days`
 *   days are warned about. Idempotent: a redelivered run finds nothing live to
 *   move, and every notice is keyed by its permit and day.
 * - {@link afterCancel}: withdrawing an **approved** permit unpublishes at once
 *   the live products it stood behind, so a withdrawal is never a way to keep
 *   a product live without one.
 */

import { Injectable, Logger } from '@nestjs/common';
import { permitKindsAt, permitToday, type PermitKind } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ProductPermitService } from './product-permit.service.js';
import { ProductPermitStore, type StoredPermit } from './product-permit.store.js';
import { ProductService } from './product.service.js';

/** Products a run moves at most; the next day's run takes the rest. */
export const PERMIT_SWEEP_BATCH = 500;

export interface PermitSweepResult {
  readonly unpublished: number;
  readonly warned: number;
}

@Injectable()
export class PermitEnforcementService {
  private readonly logger = new Logger(PermitEnforcementService.name);

  constructor(
    private readonly products: ProductService,
    private readonly permits: ProductPermitService,
    private readonly store: ProductPermitStore,
    private readonly config: ConfigStore,
  ) {}

  async sweep(now = new Date()): Promise<PermitSweepResult> {
    const today = permitToday(now);
    const candidates = await this.store.expiryCandidates(
      today,
      permitKindsAt('business'),
      PERMIT_SWEEP_BATCH,
    );

    // Per business, the products moved and the kinds that lapsed.
    const moved = new Map<string, { productIds: string[]; kinds: Set<PermitKind> }>();
    for (const candidate of candidates) {
      // oxlint-disable-next-line no-await-in-loop -- each move is its own transaction and event
      const blocks = await this.permits.blocksFor(candidate.productId, undefined, now);
      if (blocks.expired.length === 0) continue;
      // oxlint-disable-next-line no-await-in-loop -- see above
      if (!(await this.unpublish(candidate.productId))) continue;
      const entry = moved.get(candidate.businessId) ?? { productIds: [], kinds: new Set() };
      entry.productIds.push(candidate.productId);
      for (const kind of blocks.expired) entry.kinds.add(kind);
      moved.set(candidate.businessId, entry);
    }

    for (const [businessId, entry] of moved) {
      // oxlint-disable-next-line no-await-in-loop -- one business's notices at a time
      await this.tellExpired(businessId, entry.productIds, entry.kinds, today);
    }

    const warned = await this.warnExpiring(today);
    const unpublished = [...moved.values()].reduce(
      (total, entry) => total + entry.productIds.length,
      0,
    );
    this.logger.log(
      `permit sweep ${today}: ${String(unpublished)} product(s) back to draft, ${String(warned)} expiry warning(s)`,
    );
    return { unpublished, warned };
  }

  /**
   * After a withdrawal: an approved permit that was standing behind live
   * products no longer is, so each of them that is now blocked goes to draft.
   * Answers how many moved.
   */
  async afterCancel(permit: StoredPermit, now = new Date()): Promise<number> {
    if (permit.status !== 'approved') return 0;
    const ids =
      permit.level === 'business'
        ? await this.store.liveProductsRequiring(permit.businessId, permit.permitKind)
        : permit.productId === null
          ? []
          : [permit.productId];
    let count = 0;
    for (const productId of ids) {
      // oxlint-disable-next-line no-await-in-loop -- each move is its own transaction and event
      const blocks = await this.permits.blocksFor(productId, undefined, now);
      if (blocks.missing.length === 0 && blocks.expired.length === 0) continue;
      // oxlint-disable-next-line no-await-in-loop -- see above
      if (await this.unpublish(productId)) count += 1;
    }
    return count;
  }

  /** Back to draft through the product's own service; a product no longer live is left. */
  private async unpublish(productId: string): Promise<boolean> {
    try {
      const product = await this.products.get(productId);
      if (product.status !== 'active') return false;
      await this.products.setStatus(productId, 'draft', null);
      return true;
    } catch (error) {
      this.logger.error(
        `could not move product ${productId} back to draft: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /** One notice per lapsed permit (the newest approved one of each kind). */
  private async tellExpired(
    businessId: string,
    productIds: readonly string[],
    kinds: ReadonlySet<PermitKind>,
    today: string,
  ): Promise<void> {
    const names = await this.store.productNames(productIds);
    const productNames = productIds.flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [name];
    });
    const seller = await this.store.forBusiness(businessId);
    const ofProducts = (
      await Promise.all(productIds.map(async (id) => this.store.forProduct(id)))
    ).flat();
    for (const kind of kinds) {
      const lapsed = [...seller, ...ofProducts].find(
        (permit) =>
          permit.permitKind === kind && permit.status === 'approved' && permit.expiresOn < today,
      );
      if (lapsed === undefined) continue;
      // oxlint-disable-next-line no-await-in-loop -- a handful of kinds
      await this.permits.tell(
        'business.permit_expired',
        lapsed,
        `permit-expired:${lapsed.id}:${today}`,
        {
          productNames,
        },
      );
    }
  }

  /** Approved permits expiring in exactly the configured number of days. */
  private async warnExpiring(today: string): Promise<number> {
    const days = await this.config.get('product.permit_expiry_notice_days');
    if (days <= 0) return 0;
    const day = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const expiring = await this.store.expiringOn(day);
    for (const permit of expiring) {
      // oxlint-disable-next-line no-await-in-loop -- notices enqueue and return
      await this.permits.tell(
        'business.permit_expiring',
        permit,
        `permit-expiring:${permit.id}:${permit.expiresOn}`,
      );
    }
    return expiring.length;
  }
}
