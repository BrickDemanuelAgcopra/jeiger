/**
 * Saved segments — `NET-1`'s "member segmentation" (P100e · TASK-100e; feature
 * map §27 row 3; PRD §12 q690, q930–q935; ADR-140).
 *
 * A segment is saved over a subject that a broadcast can address — a group or
 * a Pro Network — and everything about the subject is asked of its owner's
 * registered broadcast source: whether it exists, who may address it
 * (`mayBroadcast`, so the people who may send a campaign are exactly the people
 * who may define its audience), its members (`page`) and the groups its rules
 * are asked within (`segmentScope`). The rules themselves are answered by the
 * modules that own their rows, through {@link SegmentRuleRegistry}.
 *
 * ## Resolution
 *
 * A segment is the subject's members, a page at a time in the source's keyset
 * order, narrowed by every rule. So a network's segment names each person
 * once — the population is the network audience, which is already distinct —
 * and nobody outside the subject can match. It is resolved **when asked**: the
 * count when the builder previews, the fan-out page by page when a campaign
 * runs, against the scope of that moment (a group that has left the network no
 * longer counts toward `attended`).
 *
 * ## The flag
 *
 * `broadcast_segments` (`gates: []`) is asked at the acts that begin something
 * — save, change, count, and a send to a segment. Listing, reading and
 * deleting are not behind it, the broadcasts' own posture.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  segmentRulesProblems,
  type AdminSegmentList,
  type ConfigContext,
  type FlagContext,
  type SegmentCount,
  type SegmentList,
  type SegmentRule,
  type SegmentSubjectType,
  type SegmentView,
} from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import { FlagsService } from '../../../flags/flags.service.js';
import {
  BroadcastAudienceRegistry,
  UnknownBroadcastSubjectError,
  type BroadcastAudienceSource,
} from '../broadcast-audience.registry.js';
import {
  BroadcastRejectedError,
  broadcastNotFound,
  broadcastNotPermitted,
  invalidSegment,
  segmentMissing,
  segmentsFull,
  segmentsOff,
  type BroadcastFieldError,
} from '../broadcast-errors.js';
import type { BroadcastActor } from '../broadcast.service.js';
import {
  SegmentRuleRegistry,
  UnknownSegmentRuleError,
  type SegmentScope,
} from './segment-rule.registry.js';
import { SegmentNameTakenError, SegmentStore, type SegmentRecord } from './segment.store.js';

/** How many members one round of a count reads. */
const COUNT_PAGE_SIZE = 1_000;

export interface SegmentInput {
  readonly subjectType: SegmentSubjectType;
  readonly subjectId: string;
  readonly name: string;
  readonly rules: readonly SegmentRule[];
}

function flagContextOf(actor: BroadcastActor): FlagContext {
  const { audience, country, city } = actor.entitlement;
  return {
    userId: actor.userId,
    ...(audience === undefined ? {} : { userType: audience }),
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}

function configContextOf(actor: BroadcastActor): ConfigContext {
  const region = actor.entitlement.country;
  return region === undefined ? {} : { region };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** `<created_at>|<id>`, as {@link SegmentService.adminList} issues it; anything else is 400. */
function decodeCursor(cursor: string | undefined): { createdAt: Date; id: string } | null {
  if (cursor === undefined) return null;
  const [instant, id] = cursor.split('|');
  const createdAt = new Date(instant ?? '');
  if (id === undefined || !UUID.test(id) || Number.isNaN(createdAt.getTime())) {
    throw new BroadcastRejectedError('invalid', 'That cursor is not one this list issued.');
  }
  return { createdAt, id };
}

function viewOf(row: SegmentRecord): SegmentView {
  return {
    id: row.id,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    name: row.name,
    rules: [...row.rules],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class SegmentService {
  private readonly logger = new Logger(SegmentService.name);

  constructor(
    private readonly store: SegmentStore,
    private readonly audiences: BroadcastAudienceRegistry,
    private readonly rules: SegmentRuleRegistry,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
  ) {}

  /* ---------------------------------------------------------------- reads */

  /** A subject's segments, by name. Not behind the flag. */
  async list(
    actor: BroadcastActor,
    subjectType: SegmentSubjectType,
    subjectId: string,
  ): Promise<SegmentList> {
    await this.authorised(actor, subjectType, subjectId);
    const rows = await this.store.listForSubject(subjectType, subjectId);
    return { items: rows.map(viewOf) };
  }

  /**
   * Every saved segment for the Super Admin (P100g · §40 Enterprise & Networks
   * ▸ Segments). Authorised by the admin route's permission, not by any
   * subject; not behind the flag, the subject's own list's posture.
   */
  async adminList(query: {
    readonly subjectType?: SegmentSubjectType | undefined;
    readonly subjectId?: string | undefined;
    readonly cursor?: string | undefined;
    readonly limit: number;
  }): Promise<AdminSegmentList> {
    const page = await this.store.listAll({
      subjectType: query.subjectType,
      subjectId: query.subjectId,
      after: decodeCursor(query.cursor),
      limit: query.limit,
    });
    const last = page.rows.at(-1);
    return {
      items: page.rows.map(viewOf),
      nextCursor:
        page.more && last !== undefined ? `${last.createdAt.toISOString()}|${last.id}` : null,
    };
  }

  /** One segment, for anybody who may address its subject now. */
  async get(actor: BroadcastActor, segmentId: string): Promise<SegmentView> {
    return viewOf(await this.readable(actor, segmentId));
  }

  /** How many of its subject's members a saved segment matches now. */
  async countSaved(actor: BroadcastActor, segmentId: string, now: Date): Promise<SegmentCount> {
    await this.assertOn(actor);
    const row = await this.readable(actor, segmentId);
    return this.count(row.subjectType, row.subjectId, row.rules, now);
  }

  /** How many members an unsaved definition matches now — the builder's live count. */
  async countDraft(
    actor: BroadcastActor,
    input: Omit<SegmentInput, 'name'>,
    now: Date,
  ): Promise<SegmentCount> {
    await this.assertOn(actor);
    const source = await this.authorised(actor, input.subjectType, input.subjectId);
    const problems = await this.problems(source, input.subjectType, input.subjectId, input.rules);
    if (problems.length > 0) throw invalidSegment(problems);
    return this.count(input.subjectType, input.subjectId, input.rules, now);
  }

  /* --------------------------------------------------------------- writes */

  async create(actor: BroadcastActor, input: SegmentInput, now: Date): Promise<SegmentView> {
    await this.assertOn(actor);
    const source = await this.authorised(actor, input.subjectType, input.subjectId);
    const problems = await this.problems(source, input.subjectType, input.subjectId, input.rules);
    if (problems.length > 0) throw invalidSegment(problems);
    const max = await this.config.get('broadcast.segments_max_per_subject', configContextOf(actor));
    const row = await this.named(async () =>
      this.store.transaction(async (manager) => {
        await this.store.lockSubject(input.subjectType, input.subjectId, manager);
        const held = await this.store.countForSubject(input.subjectType, input.subjectId, manager);
        if (held >= max) throw segmentsFull(max);
        return this.store.insert(
          {
            subjectType: input.subjectType,
            subjectId: input.subjectId,
            name: input.name.trim(),
            rules: input.rules,
            createdBy: actor.userId,
          },
          now,
          manager,
        );
      }),
    );
    return viewOf(row);
  }

  async update(
    actor: BroadcastActor,
    segmentId: string,
    change: { readonly name?: string; readonly rules?: readonly SegmentRule[] },
    now: Date,
  ): Promise<SegmentView> {
    await this.assertOn(actor);
    const row = await this.readable(actor, segmentId);
    if (change.rules !== undefined) {
      const source = this.sourceFor(row.subjectType);
      const problems = await this.problems(source, row.subjectType, row.subjectId, change.rules);
      if (problems.length > 0) throw invalidSegment(problems);
    }
    const updated = await this.named(async () =>
      this.store.update(
        segmentId,
        {
          ...(change.name === undefined ? {} : { name: change.name.trim() }),
          ...(change.rules === undefined ? {} : { rules: change.rules }),
          updatedBy: actor.userId,
        },
        now,
      ),
    );
    // Deleted by somebody else between the read and the write.
    if (updated === undefined) throw segmentMissing();
    return viewOf(updated);
  }

  /**
   * Delete a segment. Not behind the flag: switching segments off must not
   * strand a list nobody can tidy. Campaigns already sent to it keep their
   * rules and lose only the link (`ON DELETE SET NULL`).
   */
  async delete(actor: BroadcastActor, segmentId: string): Promise<void> {
    await this.readable(actor, segmentId);
    if (!(await this.store.delete(segmentId))) throw segmentMissing();
  }

  /* ------------------------------------------------- for the broadcast send */

  /** The flag, for a send to a segment. */
  async assertOn(actor: BroadcastActor): Promise<void> {
    let on = false;
    try {
      on = await this.flags.isOn('broadcast_segments', flagContextOf(actor));
    } catch (error) {
      this.logger.warn(`could not resolve broadcast_segments: ${messageOf(error)}`);
    }
    if (!on) throw segmentsOff();
  }

  /**
   * The segment a campaign to this subject names, or a 404 — a segment of
   * another subject is not this subject's audience, whoever may address both.
   * The send has already asked the subject's `mayBroadcast`.
   */
  async forSubject(
    subjectType: SegmentSubjectType,
    subjectId: string,
    segmentId: string,
  ): Promise<SegmentRecord> {
    const row = await this.store.findById(segmentId);
    if (row === undefined || row.subjectType !== subjectType || row.subjectId !== subjectId) {
      throw segmentMissing();
    }
    return row;
  }

  /** How many of the subject's members these rules match now, and of how many. */
  async count(
    subjectType: SegmentSubjectType,
    subjectId: string,
    rules: readonly SegmentRule[],
    now: Date,
  ): Promise<SegmentCount> {
    const source = this.sourceFor(subjectType);
    const scope = await this.scopeOf(source, subjectType, subjectId);
    let count = 0;
    let population = 0;
    let cursor: string | null = null;
    do {
      // Sequential by construction: each page's cursor is the last page's end.
      // oxlint-disable-next-line no-await-in-loop -- keyset paging
      const page = await source.page(subjectId, 'members', cursor, COUNT_PAGE_SIZE);
      population += page.userIds.length;
      // oxlint-disable-next-line no-await-in-loop -- one page's rules, then the next page
      count += (await this.rules.matching(scope, rules, page.userIds, now)).length;
      cursor = page.nextCursor;
    } while (cursor !== null);
    return { count, population };
  }

  /**
   * Which of these members — one page of the subject's — the rules match now.
   * The fan-out's question; the scope is read per page, so a long campaign
   * follows the network as it is.
   */
  async matching(
    subjectType: SegmentSubjectType,
    subjectId: string,
    rules: readonly SegmentRule[],
    userIds: readonly string[],
    now: Date,
  ): Promise<string[]> {
    if (userIds.length === 0) return [];
    const scope = await this.scopeOf(this.sourceFor(subjectType), subjectType, subjectId);
    return this.rules.matching(scope, rules, userIds, now);
  }

  /* -------------------------------------------------------------- helpers */

  /** Every problem with a definition: the vocabulary's, then each owner's. */
  private async problems(
    source: BroadcastAudienceSource,
    subjectType: SegmentSubjectType,
    subjectId: string,
    rules: readonly SegmentRule[],
  ): Promise<BroadcastFieldError[]> {
    const shape = segmentRulesProblems(subjectType, rules);
    if (shape.length > 0) return shape;
    const scope = await this.scopeOf(source, subjectType, subjectId);
    const owned = await Promise.all(
      rules.map(async (rule, index): Promise<BroadcastFieldError[]> => {
        try {
          const found = await this.rules.resolverFor(rule.kind).validate(scope, rule);
          return found.map((problem) => ({
            field: `rules.${String(index)}.${problem.field}`,
            code: problem.code,
            message: problem.message,
          }));
        } catch (error) {
          if (!(error instanceof UnknownSegmentRuleError)) throw error;
          return [
            {
              field: `rules.${String(index)}`,
              code: 'unavailable',
              message: 'This kind of rule is not available here.',
            },
          ];
        }
      }),
    );
    return owned.flat();
  }

  private async scopeOf(
    source: BroadcastAudienceSource,
    subjectType: SegmentSubjectType,
    subjectId: string,
  ): Promise<SegmentScope> {
    if (source.segmentScope === undefined) throw broadcastNotFound();
    return { subjectType, subjectId, groupIds: await source.segmentScope(subjectId) };
  }

  /** A segment this caller may read: it exists and its subject is theirs to address. */
  private async readable(actor: BroadcastActor, segmentId: string): Promise<SegmentRecord> {
    const row = await this.store.findById(segmentId);
    if (row === undefined) throw segmentMissing();
    const source = this.sourceFor(row.subjectType);
    if (
      (await source.describe(row.subjectId)) === null ||
      !(await source.mayBroadcast(actor.userId, row.subjectId))
    ) {
      throw segmentMissing();
    }
    return row;
  }

  /** The subject exists, can hold segments, and the owner's rule lets this account address it. */
  private async authorised(
    actor: BroadcastActor,
    subjectType: SegmentSubjectType,
    subjectId: string,
  ): Promise<BroadcastAudienceSource> {
    const source = this.sourceFor(subjectType);
    if (source.segmentScope === undefined) throw broadcastNotFound();
    if ((await source.describe(subjectId)) === null) throw broadcastNotFound();
    if (!(await source.mayBroadcast(actor.userId, subjectId))) throw broadcastNotPermitted();
    return source;
  }

  private sourceFor(subjectType: SegmentSubjectType): BroadcastAudienceSource {
    try {
      return this.audiences.sourceFor(subjectType);
    } catch (error) {
      if (error instanceof UnknownBroadcastSubjectError) throw broadcastNotFound();
      throw error;
    }
  }

  /** A taken name, as the field it is. */
  private async named<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof SegmentNameTakenError)) throw error;
      throw invalidSegment([
        { field: 'name', code: 'taken', message: 'Another segment here already has this name.' },
      ]);
    }
  }
}
