/**
 * `POST /reports` — the one intake, for every entity and every client
 * (`TS-1`, feature map §31 row 1).
 *
 * ## What one report does
 *
 * 1. Resolves the reason against the `report_reasons` catalogue *for this
 *    entity type*, which is the "per entity type" of the P25 prompt.
 * 2. Opens the entity's case, or joins the one that is already open.
 * 3. Files the reporter's own row, and bumps `report_count` **only if this
 *    person had not reported this entity before**.
 * 4. Re-routes the case if the extra report now matches a rule that did not
 *    match before — `trust.routing_rules[].minReports` is the reason routing
 *    is re-run rather than decided once.
 * 5. Appends whatever evidence the reporter attached, up to
 *    `trust.evidence_max_items`.
 *
 * All five are one transaction. A case with no report, or a report on a case
 * that was rolled back, is a queue item nobody can explain.
 *
 * ## Three things it refuses, and one it deliberately does not
 *
 * - **Reporting yourself.** Only for `entityType: 'user'`; a person reporting
 *   their own photo is legitimate, which is why the database `CHECK` is an
 *   implication rather than an inequality.
 * - **A reason that does not apply to this entity type**, once the catalogue
 *   has any reasons for that type at all. An empty catalogue accepts anything —
 *   see `ReportReasonService`.
 * - **More than `trust.report_rate_per_day`.** Set where a person acting in
 *   good faith will not meet it and a script will.
 *
 * It does **not** check that the entity exists. `modules/trust` may not read
 * `businesses`, `media`, `reviews` or `users`, and a registry asking each
 * owning module to confirm an id would be a sixth registry whose only effect is
 * to let a reporter distinguish "that id is real" from "that id is not" — which
 * is an enumeration oracle pointed at private content. A case about an id
 * nothing resolves is a case a moderator dismisses in one click. PRD §12
 * records it.
 *
 * ## Reporting is never gated
 *
 * No `@Requires()`, no feature flag, no entitlement, and the daily ceiling is
 * the only limit. A safety control a plan can withhold or an operator can
 * switch off by accident is not a safety control — the argument
 * `blocks.controller.ts` makes about blocking, which applies here with more
 * force because a report is how somebody *else* gets protected.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  worstPriority,
  type CaseEvidence,
  type ConfigContext,
  type ReportInput,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CaseRoutingService } from '../cases/case-routing.service.js';
import { CaseStore } from '../cases/case.store.js';
import { CaseRow } from '../entities/case.entity.js';
import { ReportRow } from '../entities/report.entity.js';
import { ReportReasonService } from '../reasons/report-reason.service.js';
import { ReportStore } from './report.store.js';

export type ReportRejection =
  'self' | 'note_required' | 'reason_not_applicable' | 'rate_limited' | 'evidence_full';

export class ReportRejectedError extends Error {
  constructor(
    readonly reason: ReportRejection,
    message: string,
  ) {
    super(message);
    this.name = 'ReportRejectedError';
  }
}

/** A day, in milliseconds — the window `trust.report_rate_per_day` counts over. */
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly reports: ReportStore,
    private readonly cases: CaseStore,
    private readonly reasons: ReportReasonService,
    private readonly routing: CaseRoutingService,
    private readonly config: ConfigStore,
  ) {}

  async file(
    reporterId: string,
    input: ReportInput,
    context: ConfigContext = {},
  ): Promise<ReportRow> {
    if (input.entityType === 'user' && input.entityId === reporterId) {
      throw new ReportRejectedError('self', 'An account cannot report itself.');
    }

    const resolved = await this.reasons.resolve(input.entityType, input.reason);
    if (resolved.outcome === 'not_applicable') {
      throw new ReportRejectedError(
        'reason_not_applicable',
        `"${input.reason}" is not a reason a ${input.entityType} can be reported for.`,
      );
    }
    if (resolved.requiresNote && (input.note ?? '').trim().length === 0) {
      throw new ReportRejectedError(
        'note_required',
        `Reporting for "${input.reason}" needs a short explanation.`,
      );
    }

    await this.enforceDailyCeiling(reporterId, context);

    return this.dataSource.transaction(async (manager) => {
      /*
       * Route before the case exists, because the queue is a NOT NULL column
       * and a case has to land somewhere the moment it is created. The count is
       * 1 — this report — and re-routing below accounts for what the row
       * actually holds once it is written.
       */
      const initial = await this.routing.route({
        entityType: input.entityType,
        reason: input.reason,
        reportCount: 1,
      });

      const opened = await this.cases.openOrAttach(
        {
          entityType: input.entityType,
          entityId: input.entityId,
          reporterId,
          reasonId: input.reason,
          priority: initial.priority,
          queue: initial.queue,
          tier: initial.tier,
        },
        manager,
      );

      const filed = await this.reports.file(
        {
          caseId: opened.id,
          reporterId,
          entityType: input.entityType,
          entityId: input.entityId,
          reason: input.reason,
          note: input.note ?? null,
        },
        manager,
      );

      // Only a *new* reporter moves the count. See the table's unique index.
      const current = filed.isNew
        ? ((await this.cases.recordReport(opened.id, initial.priority, manager)) ?? opened)
        : opened;

      await this.reroute(current, input.reason, manager);
      await this.attachEvidence(current.id, reporterId, input.evidence ?? [], manager);

      return filed.row;
    });
  }

  /** This person's own reports — `GET /reports/mine`. Never names a case. */
  listMine(reporterId: string, limit: number, offset: number): Promise<[ReportRow[], number]> {
    return this.reports.listBy(reporterId, limit, offset);
  }

  /**
   * Re-run routing now the case's real report count is known.
   *
   * Only a *widening* is applied: the priority may go up (`worstPriority` is
   * inside `CaseStore.recordReport`, in SQL) and the queue may change if a rule
   * now matches. A rule that stops matching does not move a case back — a
   * moderator who escalated it would find it un-escalated by the next report,
   * which is the sort of surprise that makes people stop trusting a queue.
   */
  private async reroute(
    current: CaseRow,
    reason: string,
    manager: Parameters<CaseStore['route']>[2],
  ): Promise<void> {
    // An assigned or escalated case is somebody's work in progress.
    if (current.status !== 'open') return;

    const routed = await this.routing.route({
      entityType: current.entityType,
      reason,
      reportCount: current.reportCount,
    });

    const escalateAt = await this.routing.autoEscalateAt();
    const brigaded =
      routed.ruleId === undefined && escalateAt !== null && current.reportCount >= escalateAt;

    const queue = routed.queue;
    const tier = Math.max(routed.tier, current.tier);
    const priority = brigaded ? 'urgent' : routed.priority;

    if (queue === current.queue && tier === current.tier && priority === current.priority) return;

    await this.cases.route(
      current.id,
      {
        queue,
        tier,
        // Never downward: `recordReport` may already have raised it.
        priority: worstPriority(current.priority, priority),
      },
      manager,
    );
  }

  private async attachEvidence(
    caseId: string,
    reporterId: string,
    evidence: readonly CaseEvidence[],
    manager: Parameters<CaseStore['appendEvidence']>[2],
  ): Promise<void> {
    if (evidence.length === 0) return;

    const max = await this.config.get('trust.evidence_max_items');
    const held = await this.cases.evidenceCount(caseId, manager);
    const room = Math.max(0, max - held);

    /*
     * A full case silently drops the extra entries rather than refusing the
     * report. The report is the thing that matters; a moderator with twenty
     * pieces of evidence does not need the twenty-first, and refusing would let
     * anybody make an entity unreportable by filling its case with links.
     */
    if (room === 0) {
      this.logger.warn(`case ${caseId} is at its evidence ceiling; extra entries were dropped`);
      return;
    }

    const at = new Date().toISOString();
    /*
     * Built field by field rather than spread, and the reason is not style:
     * `addedBy` and `addedAt` are **server** facts, and a spread of a
     * client-supplied object would let a later edit to `CaseEvidenceSchema`
     * silently carry a caller-supplied `addedBy` past them.
     */
    const attributed: CaseEvidence[] = evidence.slice(0, room).map((entry) => ({
      kind: entry.kind,
      refId: entry.refId ?? null,
      value: entry.value,
      addedBy: reporterId,
      addedAt: at,
    }));

    await this.cases.appendEvidence(caseId, attributed, manager);
  }

  /**
   * `trust.report_rate_per_day`.
   *
   * Counted over a rolling 24 hours rather than a calendar day, so the ceiling
   * cannot be doubled by waiting for midnight — and so it does not need a
   * timezone, which a report has no natural one of.
   */
  private async enforceDailyCeiling(reporterId: string, context: ConfigContext): Promise<void> {
    const limit = await this.config.get('trust.report_rate_per_day', context);
    const filed = await this.reports.countBy(reporterId, new Date(Date.now() - ONE_DAY_MS));

    if (filed >= limit) {
      throw new ReportRejectedError(
        'rate_limited',
        'You have filed a lot of reports today. Try again tomorrow.',
      );
    }
  }
}
