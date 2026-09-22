/**
 * Working a case — feature map §31 row 2 (`TS-1`).
 *
 * > "Case model: ID, entity, reporter, reason, evidence, priority, assignee,
 * > status, actions, notes, appeal, audit | Moderation queue, routing,
 * > escalation, tiered review, appeals"
 *
 * Six verbs — list, read, assign, note, escalate, decide — and every one of
 * them answers the same two questions before it does anything:
 *
 * 1. **Which queues may this operator work?** Computed from their permissions,
 *    never from a filter the client sent. `queuesFor` is the one place that is
 *    decided, and every read and every write goes through it. An operator who
 *    may work nothing sees an empty page rather than a 403, because "nothing is
 *    on your desk" is the honest answer to a console asking what is on it.
 * 2. **Is this transition legal?** `canTransitionCase` is a table in
 *    `@jeiger/contracts`, so the machine can be enumerated by a test with no
 *    database, and a transition the table does not name is a 409 rather than a
 *    silently accepted status.
 *
 * ## Deciding a case is one transaction, and the action is inside it
 *
 * `decide` runs `EnforcementService.apply` and `CaseStore.setStatus` and
 * `ReportStore.closeForCase` through one manager. The alternative — close the
 * case, then record the action — has a window in which a case is `actioned`
 * with no action, which is precisely the row an auditor would ask about.
 *
 * `announce` runs *after* the commit, and its failure does not fail the
 * decision: see `EnforcementService`.
 *
 * ## Escalation clears the assignee
 *
 * "Tiered review" means the case goes back to a queue at a higher tier, not
 * that the same person keeps it and calls it senior. `trust.case_max_tier` is
 * the ceiling and escalating at the top is refused — an unbounded tier is a
 * case that can be escalated for ever instead of decided.
 */

import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  CASE_QUEUES,
  CASE_QUEUE_PERMISSION,
  canTransitionCase,
  type CaseEntityType,
  type CaseQueue,
  type CaseStatus,
  type ConfigContext,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { CaseRow } from '../entities/case.entity.js';
import { ReportRow } from '../entities/report.entity.js';
import { EnforcementService, type EnforcementRequest } from '../enforcement/enforcement.service.js';
import { DetectionFeedbackService } from '../detections/detection-feedback.service.js';
import { ReportStore } from '../reports/report.store.js';
import { CaseStore, type CaseQuery } from './case.store.js';

export interface CaseListQuery {
  readonly status?: CaseStatus | undefined;
  readonly entityType?: CaseEntityType | undefined;
  readonly queue?: CaseQueue | undefined;
  readonly mine?: boolean | undefined;
  readonly includeClosed?: boolean | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** A case plus everything the console renders beside it. */
export interface CaseDetail {
  readonly caseRow: CaseRow;
  readonly reports: readonly ReportRow[];
  /** What this operator may actually press. See `EnforcementService.allowedActions`. */
  readonly allowedActions: readonly string[];
}

@Injectable()
export class CaseService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly cases: CaseStore,
    private readonly reports: ReportStore,
    private readonly enforcement: EnforcementService,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
    private readonly config: ConfigStore,
    // P85b · `TS-3`. A decision is also feedback about the detector that opened
    // the case, when one did. Called after the commit; never able to fail it.
    private readonly feedback: DetectionFeedbackService,
  ) {}

  /**
   * The queues this operator may work.
   *
   * Asked per request rather than cached on the principal, for the reason
   * `Principal.roles` is read per request: a permission taken away has to take
   * effect on the next request, not when a cache happens to lapse.
   */
  async queuesFor(actorId: string): Promise<CaseQueue[]> {
    const decided = await Promise.all(
      CASE_QUEUES.map(async (queue) =>
        (await this.rbac.can(actorId, CASE_QUEUE_PERMISSION[queue])) ? queue : null,
      ),
    );
    return decided.filter((queue): queue is CaseQueue => queue !== null);
  }

  async list(actorId: string, query: CaseListQuery): Promise<{ items: CaseRow[]; total: number }> {
    const allowed = await this.queuesFor(actorId);

    /*
     * A client asking for a queue they cannot work gets an empty page, not a
     * 403: the filter narrows what they may already see, and refusing would
     * tell them that a queue they cannot work exists and has items in it.
     */
    const queues = query.queue === undefined ? allowed : allowed.filter((q) => q === query.queue);

    const storeQuery: CaseQuery = {
      queues,
      status: query.status,
      entityType: query.entityType,
      assigneeId: query.mine === true ? actorId : undefined,
      includeClosed: query.includeClosed ?? false,
      limit: query.limit,
      offset: query.offset,
    };
    return this.cases.list(storeQuery);
  }

  /** One case, with its reporters and the actions this operator may take. */
  async detail(actorId: string, id: string): Promise<CaseDetail> {
    const caseRow = await this.mustReach(actorId, id);
    const [reports, allowedActions] = await Promise.all([
      this.reports.listForCase(id),
      this.enforcement.allowedActions(actorId, caseRow),
    ]);
    return { caseRow, reports, allowedActions };
  }

  /**
   * Take a case, hand it back, or give it to somebody else.
   *
   * Assigning moves `open` → `in_review`; unassigning moves it back. Both are
   * legal transitions in the table, so an assignment on a closed case is a 409
   * with the same message every other illegal move gets.
   */
  async assign(actorId: string, id: string, assigneeId: string | null): Promise<CaseRow> {
    const caseRow = await this.mustReach(actorId, id);
    const target: CaseStatus = assigneeId === null ? 'open' : 'in_review';
    this.assertTransition(caseRow, target);

    await this.dataSource.transaction(async (manager) => {
      await this.cases.assign(id, assigneeId, manager);
      await this.audit.record(
        {
          actorId,
          action: 'trust.case.assign',
          entityType: 'case',
          entityId: id,
          before: { assigneeId: caseRow.assigneeId, status: caseRow.status },
          after: { assigneeId, status: target },
        },
        manager,
      );
    });

    return this.mustExist(id);
  }

  /** A moderator's own words. Never shown to a reporter or to the subject. */
  async note(actorId: string, id: string, body: string): Promise<CaseRow> {
    const caseRow = await this.mustReach(actorId, id);

    await this.dataSource.transaction(async (manager) => {
      await this.cases.appendNote(
        caseRow.id,
        { authorId: actorId, body, at: new Date().toISOString() },
        manager,
      );
      /*
       * Audited like every other admin mutation. The note's *text* is in the
       * audit row too: PRD §8's auditability is about what an administrator
       * wrote, and a receipt saying only "a note was added" would be a receipt
       * for nothing.
       */
      await this.audit.record(
        {
          actorId,
          action: 'trust.case.note',
          entityType: 'case',
          entityId: id,
          after: { body },
        },
        manager,
      );
    });

    return this.mustExist(id);
  }

  /** Tiered review: up one tier, back to the queue, bounded by `trust.case_max_tier`. */
  async escalate(actorId: string, id: string, reason: string): Promise<CaseRow> {
    const caseRow = await this.mustReach(actorId, id);
    this.assertTransition(caseRow, 'escalated');

    const maxTier = await this.config.get('trust.case_max_tier');
    if (caseRow.tier >= maxTier) {
      throw new ConflictException(
        `This case is already at the top tier (${maxTier}). It has to be decided rather than escalated again.`,
      );
    }

    const tier = caseRow.tier + 1;
    await this.dataSource.transaction(async (manager) => {
      await this.cases.escalate(id, tier, manager);
      await this.cases.appendNote(
        id,
        { authorId: actorId, body: reason, at: new Date().toISOString() },
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: 'trust.case.escalate',
          entityType: 'case',
          entityId: id,
          before: { tier: caseRow.tier, status: caseRow.status, assigneeId: caseRow.assigneeId },
          after: { tier, status: 'escalated', reason },
        },
        manager,
      );
    });

    return this.mustExist(id);
  }

  /**
   * Decide a case: take one action and close it.
   *
   * The action decides the closing status — `ignore` dismisses and everything
   * else actions — rather than the caller naming both, because a caller that
   * could name both could record a ban and close the case as `dismissed`, and
   * §34 counts those columns.
   */
  async decide(
    actorId: string,
    id: string,
    request: EnforcementRequest,
    context: ConfigContext = {},
  ): Promise<CaseRow> {
    const caseRow = await this.mustReach(actorId, id);

    /*
     * `actioned` and `dismissed` are reachable from exactly the same states —
     * see `CASE_TRANSITIONS` — so checking one checks the pair, and the check
     * happens before the action is applied rather than after.
     */
    this.assertTransition(caseRow, 'actioned');

    const { record, dismisses } = await this.dataSource.transaction(async (manager) => {
      const outcome = await this.enforcement.apply(actorId, caseRow, request, manager, context);
      const status: CaseStatus = outcome.dismisses ? 'dismissed' : 'actioned';

      await this.cases.setStatus(id, status, manager);
      await this.reports.closeForCase(id, outcome.dismisses ? 'dismissed' : 'actioned', manager);
      return outcome;
    });

    // After the commit — see the header and `EnforcementService.announce`.
    await this.enforcement.announce(caseRow, [record]);
    /*
     * P85b · `TS-3`. A decision on a case a detector opened is feedback about
     * that detector: dismissed means it was wrong, actioned means it was right.
     * Outside the transaction and never able to fail it — a detector's
     * bookkeeping must not be able to roll back a suspension — and a no-op
     * costing one indexed read for every case the detectors had nothing to do
     * with.
     */
    await this.feedback.fromCaseDecision(id, dismisses ? 'dismissed' : 'actioned');
    await this.enforcement.notifySubject(
      caseRow,
      record,
      caseRow.entityType === 'user' ? caseRow.entityId : null,
    );

    return this.mustExist(id);
  }

  /**
   * Take an action without closing the case.
   *
   * A moderator who warns somebody and wants to keep watching, or who removes
   * one photo of five. The case stays where it is; the action and its audit row
   * are written exactly as `decide` writes them.
   */
  async act(
    actorId: string,
    id: string,
    request: EnforcementRequest,
    context: ConfigContext = {},
  ): Promise<CaseRow> {
    const caseRow = await this.mustReach(actorId, id);
    if (caseRow.status === 'actioned' || caseRow.status === 'dismissed') {
      throw new ConflictException('This case is closed. Reopen it before acting on it again.');
    }

    const { record } = await this.dataSource.transaction(async (manager) =>
      this.enforcement.apply(actorId, caseRow, request, manager, context),
    );

    await this.enforcement.announce(caseRow, [record]);
    return this.mustExist(id);
  }

  /** Reopen a decided case — an appeal that was overturned, or new evidence. */
  async reopen(actorId: string, id: string, reason: string): Promise<CaseRow> {
    const caseRow = await this.mustReach(actorId, id);
    this.assertTransition(caseRow, 'reopened');

    await this.dataSource.transaction(async (manager) => {
      await this.cases.setStatus(id, 'reopened', manager, null);
      await this.reports.closeForCase(id, 'open', manager);
      await this.cases.appendNote(
        id,
        { authorId: actorId, body: reason, at: new Date().toISOString() },
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: 'trust.case.reopen',
          entityType: 'case',
          entityId: id,
          before: { status: caseRow.status, resolvedAt: caseRow.resolvedAt },
          after: { status: 'reopened', reason },
        },
        manager,
      );
    });

    return this.mustExist(id);
  }

  /** §38's moderation history for one entity. Read-only, and used by the support console. */
  async historyFor(
    entityType: CaseEntityType,
    entityId: string,
    limit: number,
  ): Promise<{ cases: CaseRow[]; reports: ReportRow[] }> {
    const [cases, reports] = await Promise.all([
      this.cases.historyFor(entityType, entityId, limit),
      this.reports.listAbout(entityType, entityId, limit),
    ]);
    return { cases, reports };
  }

  /**
   * The case, if this operator's permissions reach its queue.
   *
   * A case on a desk they cannot work is a **404**, not a 403: telling a Review
   * Moderator that case `…c3f1` exists and is in the Trust & Safety queue is a
   * disclosure, and the id is guessable in the sense that matters — somebody
   * pasting a link from another queue.
   */
  private async mustReach(actorId: string, id: string): Promise<CaseRow> {
    const caseRow = await this.mustExist(id);
    if (!(await this.rbac.can(actorId, CASE_QUEUE_PERMISSION[caseRow.queue]))) {
      throw new NotFoundException('No such case.');
    }
    return caseRow;
  }

  private async mustExist(id: string): Promise<CaseRow> {
    const caseRow = await this.cases.findById(id);
    if (caseRow === null) throw new NotFoundException('No such case.');
    return caseRow;
  }

  private assertTransition(caseRow: CaseRow, to: CaseStatus): void {
    if (canTransitionCase(caseRow.status, to)) return;
    throw new ConflictException(`A case that is ${caseRow.status} cannot become ${to}.`);
  }
}
