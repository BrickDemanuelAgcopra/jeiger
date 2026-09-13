/**
 * Topics, their limits, trending, and the merge tool (`TAX-2`).
 *
 * ## The merge is the reason this file exists
 *
 * Feature map §3 asks for a "merge tool" and the P16 prompt spells out the
 * property it has to have: **preserving references**. There are two ways to
 * fold one topic into another and only one of them keeps that promise:
 *
 * - *Delete the source and hope.* Every `topic_assignments` row goes with it,
 *   and every id anybody recorded — a draft event, a cached filter, an
 *   analytics row — resolves to nothing.
 * - *Re-point and mark.* `topic_assignments.topic_id` moves to the target, the
 *   source stays as a `merged` row naming what absorbed it, and a stored id
 *   still resolves — through one hop when it has to.
 *
 * This does the second, in one transaction, and reports what it moved. An
 * entity already carrying both topics ends up with one row rather than a
 * constraint violation: `(topic_id, entity_type, entity_id)` is the primary
 * key, so the duplicate is skipped and *counted*, because "we silently dropped
 * four of your references" is exactly the thing a merge tool must not do
 * quietly.
 *
 * Merging into a topic that has itself been merged follows the chain to its
 * end. Without that, two merges in sequence leave a reference two hops from a
 * live topic, and every reader would need a loop.
 *
 * ## The limits are config, not constants
 *
 * `TAX-2` says "event max 5" and the feature map says "group topics" with no
 * number. Both are `taxonomy.max_topics_per_*` rows, read per call — a limit
 * held in a constant is one product cannot change without a deploy, which is
 * what CLAUDE.md forbids in those words.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import type {
  Topic,
  TopicCreate,
  TopicEntityType,
  TopicMergeResult,
  TopicUpdate,
  TrendingTopic,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { TopicRow } from '../entities/topic.entity.js';
import { TopicAssignmentRow } from '../entities/topic-assignment.entity.js';
import {
  MAX_CATEGORY_DEPTH,
  TAXONOMY_AUDIT_ACTIONS,
  TAXONOMY_ENTITY_TYPES,
} from '../taxonomy.constants.js';
import { TaxonomyEvents } from '../taxonomy.events.js';

export class TopicNotFoundError extends Error {
  constructor(id: string) {
    super(`No topic ${id}.`);
    this.name = 'TopicNotFoundError';
  }
}

export class TopicSlugTakenError extends Error {
  constructor(slug: string) {
    super(`A topic already uses the slug "${slug}".`);
    this.name = 'TopicSlugTakenError';
  }
}

export class TopicMergeRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TopicMergeRefusedError';
  }
}

export class TopicLimitExceededError extends Error {
  constructor(
    readonly entityType: TopicEntityType,
    readonly limit: number,
  ) {
    super(`A ${entityType} may carry at most ${String(limit)} topics.`);
    this.name = 'TopicLimitExceededError';
  }
}

export class TopicNotAssignableError extends Error {
  constructor(id: string, status: string) {
    super(`Topic ${id} is ${status} and cannot be assigned.`);
    this.name = 'TopicNotAssignableError';
  }
}

@Injectable()
export class TopicService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly events: TaxonomyEvents,
  ) {}

  async list(includeMerged = false): Promise<Topic[]> {
    const rows = await this.dataSource.getRepository(TopicRow).find({
      ...(includeMerged ? {} : { where: { status: In(['active', 'disabled']) } }),
      order: { name: 'ASC' },
    });
    return rows.map((row) => toTopic(row));
  }

  async get(id: string): Promise<Topic> {
    return toTopic(await this.require(id));
  }

  async create(input: TopicCreate, actorId: string | null): Promise<Topic> {
    await this.refuseDuplicateSlug(input.slug);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(TopicRow);
      const row = await repository.save(
        repository.create({
          name: input.name,
          slug: input.slug,
          description: input.description ?? null,
          status: input.status ?? 'active',
          mergedIntoId: null,
          updatedBy: actorId,
        }),
      );

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.topicCreate,
          entityType: TAXONOMY_ENTITY_TYPES.topic,
          entityId: row.id,
          before: null,
          after: toTopic(row),
        },
        manager,
      );

      return row;
    });

    await this.announce(saved.id, TAXONOMY_AUDIT_ACTIONS.topicCreate, actorId);
    return toTopic(saved);
  }

  async update(id: string, input: TopicUpdate, actorId: string | null): Promise<Topic> {
    const existing = await this.require(id);
    if (input.slug !== undefined && input.slug !== existing.slug) {
      await this.refuseDuplicateSlug(input.slug);
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(TopicRow);

      const changes: Partial<TopicRow> = { updatedBy: actorId };
      if (input.name !== undefined) changes.name = input.name;
      if (input.slug !== undefined) changes.slug = input.slug;
      if (input.description !== undefined) changes.description = input.description ?? null;
      // A merged topic cannot be revived through `status`: the schema only
      // offers `active | disabled` here, and the CHECK would refuse a `merged`
      // row with no target anyway.
      if (input.status !== undefined) changes.status = input.status;

      await repository.update({ id }, changes);
      const row = await repository.findOne({ where: { id } });
      if (row === null) throw new TopicNotFoundError(id);

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.topicUpdate,
          entityType: TAXONOMY_ENTITY_TYPES.topic,
          entityId: id,
          before: toTopic(existing),
          after: toTopic(row),
        },
        manager,
      );

      return row;
    });

    await this.announce(id, TAXONOMY_AUDIT_ACTIONS.topicUpdate, actorId);
    return toTopic(saved);
  }

  /**
   * Fold `sourceId` into `targetId`, preserving every reference.
   *
   * See the file header for why nothing is deleted. Three refusals, each
   * because the alternative is a hierarchy nobody can read: a topic cannot
   * merge into itself, a topic that has already been merged cannot be the
   * source of a second merge, and a target that is itself merged resolves to
   * whatever absorbed *it* — so a chain never grows past one hop.
   */
  async merge(
    sourceId: string,
    targetId: string,
    reason: string | null,
    actorId: string | null,
  ): Promise<TopicMergeResult> {
    if (sourceId === targetId) {
      throw new TopicMergeRefusedError('A topic cannot be merged into itself.');
    }

    const source = await this.require(sourceId);
    if (source.status === 'merged') {
      throw new TopicMergeRefusedError(
        `Topic ${sourceId} has already been merged into ${source.mergedIntoId ?? 'another topic'}.`,
      );
    }

    const target = await this.resolveMergeTarget(targetId);
    if (target.id === sourceId) {
      throw new TopicMergeRefusedError(
        'That target has been merged into this topic, so merging would make a cycle.',
      );
    }

    const outcome = await this.dataSource.transaction(async (manager) => {
      const moved = await this.repointAssignments(sourceId, target.id, manager);

      const repository = manager.getRepository(TopicRow);
      await repository.update(
        { id: sourceId },
        { status: 'merged', mergedIntoId: target.id, updatedBy: actorId },
      );
      const merged = await repository.findOne({ where: { id: sourceId } });
      if (merged === null) throw new TopicNotFoundError(sourceId);

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.topicMerge,
          entityType: TAXONOMY_ENTITY_TYPES.topic,
          entityId: sourceId,
          before: toTopic(source),
          after: {
            ...toTopic(merged),
            mergedInto: toTopic(target),
            reassigned: moved.reassigned,
            deduplicated: moved.deduplicated,
            reason,
          },
        },
        manager,
      );

      return { merged, ...moved };
    });

    await this.announce(sourceId, TAXONOMY_AUDIT_ACTIONS.topicMerge, actorId, {
      mergedIntoId: target.id,
      reassigned: outcome.reassigned,
      deduplicated: outcome.deduplicated,
    });

    return {
      source: toTopic(outcome.merged),
      target: toTopic(target),
      reassigned: outcome.reassigned,
      deduplicated: outcome.deduplicated,
    };
  }

  /**
   * Where a stored topic id actually points now.
   *
   * The one method P42 and P43 need beyond `get`: an event that recorded a
   * topic before a merge should render the topic that absorbed it, and doing
   * that in each of them would be the same loop written twice.
   */
  async resolve(id: string): Promise<Topic> {
    return toTopic(await this.followMergeChain(await this.require(id)));
  }

  /**
   * Attach topics to an event or a group, enforcing the configured limit.
   *
   * Replaces the entity's whole set, for the reason `setGroups` does: the form
   * edits a list and sending the result is one request, where a diff computed
   * by two clients at once produces a state neither chose.
   */
  async assign(
    entityType: TopicEntityType,
    entityId: string,
    topicIds: readonly string[],
  ): Promise<Topic[]> {
    /*
     * Resolve through any merge and de-duplicate **before** counting. Two ids
     * that merged into one topic are one topic, and checking the raw list would
     * refuse a set that is within the limit — which is the failure a client
     * holding a pre-merge id would hit and could not explain. The raw list is
     * bounded by `TopicAssignDto`'s `@ArrayMaxSize`, so the lookups below are
     * bounded whatever the limit is.
     */
    const resolved: TopicRow[] = [];
    for (const id of topicIds) {
      // oxlint-disable-next-line no-await-in-loop -- ordered, and the list is at most `limit` long
      const topic = await this.followMergeChain(await this.require(id));
      if (topic.status !== 'active') throw new TopicNotAssignableError(topic.id, topic.status);
      if (!resolved.some((existing) => existing.id === topic.id)) resolved.push(topic);
    }

    const limit = await this.limitFor(entityType);
    if (resolved.length > limit) throw new TopicLimitExceededError(entityType, limit);

    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(TopicAssignmentRow);
      await repository.delete({ entityType, entityId });
      if (resolved.length === 0) return;

      await repository.insert(
        resolved.map((topic, position) => ({
          topicId: topic.id,
          entityType,
          entityId,
          position,
        })),
      );
    });

    return resolved.map((row) => toTopic(row));
  }

  /** Which topics this entity carries, in the order they were attached. */
  async assignedTo(entityType: TopicEntityType, entityId: string): Promise<Topic[]> {
    const assignments = await this.dataSource.getRepository(TopicAssignmentRow).find({
      where: { entityType, entityId },
      order: { position: 'ASC' },
    });
    if (assignments.length === 0) return [];

    const rows = await this.dataSource.getRepository(TopicRow).find({
      where: { id: In(assignments.map((assignment) => assignment.topicId)) },
    });

    // Ordered by the assignment, not by whatever the `IN` returned.
    return assignments.flatMap((assignment) => {
      const row = rows.find((candidate) => candidate.id === assignment.topicId);
      return row === undefined ? [] : [toTopic(row)];
    });
  }

  /**
   * The same question for many entities at once, keyed by entity id.
   *
   * Added by P42 for one caller with one problem: `GroupSearchContributor`
   * loads five hundred groups a page during a reindex, and five hundred calls
   * to {@link assignedTo} would be a thousand round trips per page — the
   * difference between a rebuild that takes minutes and one that takes a day.
   * Every read in `BusinessSearchContributor` is batched for the same reason.
   *
   * An entity with no topics is **absent from the map** rather than present
   * with an empty array, so a caller writes `?? []` once and cannot mistake
   * "none" for "not asked about".
   */
  async assignedToMany(
    entityType: TopicEntityType,
    entityIds: readonly string[],
  ): Promise<Map<string, Topic[]>> {
    const distinct = [...new Set(entityIds)];
    if (distinct.length === 0) return new Map();

    const assignments = await this.dataSource.getRepository(TopicAssignmentRow).find({
      where: { entityType, entityId: In(distinct) },
      order: { position: 'ASC' },
    });
    if (assignments.length === 0) return new Map();

    const rows = await this.dataSource.getRepository(TopicRow).find({
      where: { id: In([...new Set(assignments.map((assignment) => assignment.topicId))]) },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));

    const result = new Map<string, Topic[]>();
    // Ordered by the assignment, not by whatever the `IN` returned — and the
    // `ORDER BY position` above is what makes the per-entity order right.
    for (const assignment of assignments) {
      const row = byId.get(assignment.topicId);
      if (row === undefined) continue;

      const bucket = result.get(assignment.entityId);
      if (bucket === undefined) result.set(assignment.entityId, [toTopic(row)]);
      else bucket.push(toTopic(row));
    }
    return result;
  }

  /**
   * What is trending, from `topic_assignments` inside the configured window.
   *
   * Counted rather than stored: a `usage_count` column would have to be kept
   * correct by every writer, including the merge, and a count that is wrong is
   * worse than a query that is cheap. The three numbers — window, floor and
   * size — are config rows, because "trending" is a product judgement.
   */
  async trending(): Promise<TrendingTopic[]> {
    const [windowDays, floor, limit] = await Promise.all([
      this.config.get('taxonomy.trending_window_days'),
      this.config.get('taxonomy.trending_min_assignments'),
      this.config.get('taxonomy.trending_limit'),
    ]);

    const rows = await this.dataSource.query<{ topic_id: string; assignments: string }[]>(
      `SELECT a.topic_id, count(*)::text AS assignments
         FROM topic_assignments a
         JOIN topics t ON t.id = a.topic_id
        WHERE a.created_at >= now() - ($1 || ' days')::interval
          AND t.status = 'active'
        GROUP BY a.topic_id
       HAVING count(*) >= $2
        ORDER BY count(*) DESC, a.topic_id
        LIMIT $3`,
      [String(windowDays), floor, limit],
    );
    if (rows.length === 0) return [];

    const topics = await this.dataSource
      .getRepository(TopicRow)
      .find({ where: { id: In(rows.map((row) => row.topic_id)) } });

    return rows.flatMap((row) => {
      const topic = topics.find((candidate) => candidate.id === row.topic_id);
      return topic === undefined
        ? []
        : [{ topic: toTopic(topic), assignments: Number(row.assignments) }];
    });
  }

  /* ---------------------------------------------------------------- private */

  private async limitFor(entityType: TopicEntityType): Promise<number> {
    return entityType === 'event'
      ? this.config.get('taxonomy.max_topics_per_event')
      : this.config.get('taxonomy.max_topics_per_group');
  }

  private async require(id: string): Promise<TopicRow> {
    const row = await this.dataSource.getRepository(TopicRow).findOne({ where: { id } });
    if (row === null) throw new TopicNotFoundError(id);
    return row;
  }

  private async refuseDuplicateSlug(slug: string): Promise<void> {
    const clash = await this.dataSource.getRepository(TopicRow).findOne({ where: { slug } });
    if (clash !== null) throw new TopicSlugTakenError(slug);
  }

  /**
   * Follow `merged_into_id` to a live topic.
   *
   * Bounded by the same depth the category trigger uses. The database forbids a
   * self-merge and `merge()` forbids a cycle, so the bound is a guard against a
   * chain corrupted by something that reached the table another way — the
   * failure it prevents is an infinite loop inside a request.
   */
  private async followMergeChain(row: TopicRow): Promise<TopicRow> {
    let current = row;
    for (let hops = 0; current.mergedIntoId !== null && hops < MAX_CATEGORY_DEPTH; hops += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each hop needs the previous one's answer
      current = await this.require(current.mergedIntoId);
    }
    return current;
  }

  private async resolveMergeTarget(targetId: string): Promise<TopicRow> {
    return this.followMergeChain(await this.require(targetId));
  }

  /**
   * Move every assignment from the source to the target.
   *
   * `ON CONFLICT DO NOTHING` on the insert and a delete afterwards, rather than
   * an `UPDATE … SET topic_id`: an entity carrying both topics would violate
   * the primary key on the update, and the count of those is the number a merge
   * has to report rather than fail on.
   */
  private async repointAssignments(
    sourceId: string,
    targetId: string,
    manager: EntityManager,
  ): Promise<{ reassigned: number; deduplicated: number }> {
    const total = await manager
      .getRepository(TopicAssignmentRow)
      .count({ where: { topicId: sourceId } });

    const inserted = await manager.query<{ entity_id: string }[]>(
      `INSERT INTO topic_assignments (topic_id, entity_type, entity_id, position, created_at)
       SELECT $2, entity_type, entity_id, position, created_at
         FROM topic_assignments
        WHERE topic_id = $1
       ON CONFLICT (topic_id, entity_type, entity_id) DO NOTHING
       RETURNING entity_id`,
      [sourceId, targetId],
    );

    await manager.getRepository(TopicAssignmentRow).delete({ topicId: sourceId });

    const reassigned = inserted.length;
    return { reassigned, deduplicated: total - reassigned };
  }

  private async announce(
    id: string,
    action: string,
    actorId: string | null,
    detail?: Record<string, unknown>,
  ): Promise<void> {
    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.topic,
      entityId: id,
      action,
      actorId,
      ...(detail === undefined ? {} : { detail }),
    });
  }
}

export function toTopic(row: TopicRow): Topic {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    status: row.status,
    mergedIntoId: row.mergedIntoId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
