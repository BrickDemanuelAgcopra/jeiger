/**
 * `business_ai_digests` — the only code that reads or writes the table (P84b).
 *
 * A digest is **replaced whole**, never patched: one `INSERT … ON CONFLICT DO
 * UPDATE` per rebuild, so a reader can never see the new summary beside the
 * old highlights. There is no row lock anywhere here and that is deliberate —
 * two workers rebuilding the same listing produce two complete digests and one
 * of them wins, which is the correct outcome for a cache of derived text.
 *
 * {@link oldestDigests} is the sweep's only query and it reads **this table
 * alone**. It would be one join shorter against `review_aggregates`, and that
 * join is exactly what the module rule forbids: the counts come back from
 * `REVIEW_AGGREGATE_LOOKUP` a page at a time, the way `BusinessSearchContributor`
 * already asks for them.
 *
 * That also decides what the sweep is *for*. A first digest is earned by
 * `review.created`, which fires on each person's first review of an entity —
 * so a listing crossing `minReviews` is enqueued by the review that crossed
 * it. What no event ever reports is an **edit, a deletion or a moderator's
 * removal**, and those are what the sweep carries in: oldest digest first,
 * re-decided against today's count, rebuilt or withdrawn.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';

import { BusinessDigestRow } from './business-digest.entity.js';

@Injectable()
export class BusinessDigestStore {
  constructor(
    @InjectRepository(BusinessDigestRow) private readonly digests: Repository<BusinessDigestRow>,
    private readonly dataSource: DataSource,
  ) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async findOne(businessId: string): Promise<BusinessDigestRow | null> {
    return this.digests.findOne({ where: { businessId } });
  }

  /** Several at once, keyed by business id. A listing with no digest is absent. */
  async findMany(businessIds: readonly string[]): Promise<Map<string, BusinessDigestRow>> {
    if (businessIds.length === 0) return new Map();
    const rows = await this.digests.find({ where: { businessId: In([...businessIds]) } });
    return new Map(rows.map((row) => [row.businessId, row]));
  }

  async replace(row: BusinessDigestRow, manager?: EntityManager): Promise<void> {
    await this.manager(manager)
      .getRepository(BusinessDigestRow)
      .upsert(row, { conflictPaths: ['businessId'] });
  }

  /** Withdrawal. Nothing to keep: the digest is derived and rebuildable. */
  async remove(businessId: string, manager?: EntityManager): Promise<void> {
    await this.manager(manager).getRepository(BusinessDigestRow).delete({ businessId });
  }

  /**
   * The `limit` digests written longest ago, oldest first.
   *
   * Oldest first so a deployment whose nightly ceiling is below the number of
   * stale listings works through them in turn rather than rebuilding the same
   * few every night. Whether each one is rebuilt, left alone or withdrawn is
   * `businessDigestAction`'s — this offers candidates and decides nothing, so
   * the rule lives in one place and is property-tested there.
   */
  async oldestDigests(limit: number): Promise<BusinessDigestRow[]> {
    if (limit <= 0) return [];
    return this.digests.find({ order: { generatedAt: 'ASC' }, take: limit });
  }
}
