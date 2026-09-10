/* oxlint-disable no-await-in-loop -- `undoRestrictions` lifts at most three
   restrictions and they share the caller's transaction, which a parallel fan-out
   cannot. */
/**
 * Appeals — feature map §31 row 2's last word, and `TS-1`'s (`appeal_status`).
 *
 * Four verbs and two audiences. The **subject** requests and withdraws; a
 * **moderator holding `permission.case.manage`** takes it under review and
 * upholds or overturns it. The split is the point: an appeal reviewed by the
 * person who decided the case is not an appeal, and the console enforces that
 * by putting the decision behind Trust & Safety's own permission rather than
 * behind `permission.case.work`.
 *
 * ## The machine is a table, and it is in `@jeiger/contracts`
 *
 * `canTransitionAppeal` is total over `APPEAL_STATUSES`, so the acceptance
 * criterion "appeal state machine" is a property a unit test enumerates without
 * a database — every legal pair and, more usefully, every illegal one. This
 * service adds the three things a table cannot say:
 *
 * 1. **You may only appeal a decided case.** `resolved_at` is what the window
 *    is measured from and a case that was never decided has nothing to appeal.
 * 2. **You may only appeal inside `trust.appeal_window_days`**, measured from
 *    `resolved_at`. Region-scoped, because local law says how long somebody has
 *    to object — and read from the *server's* view of the region, never the
 *    payload's (`trust-context.ts`).
 * 3. **You may only appeal `trust.appeal_max_per_case` times**, withdrawn
 *    attempts included. Withdrawing is declining to use an appeal now, not
 *    getting another one.
 *
 * ## Who may appeal
 *
 * The **subject** of the case — the account the case is about — and nobody
 * else. A reporter whose report was dismissed does not appeal: they were not
 * sanctioned, and letting them would make the appeals queue a second reporting
 * queue. That is why `request` refuses any case whose `entity_type` is not
 * `user`, and why a case about a *photo* is appealed by nobody today. PRD §12
 * records the gap: appealing a removed photo needs the owning module to say who
 * owns it, which is `ContentSubjectRegistry`'s question and P32's console.
 *
 * ## Overturning reopens the case and lifts what it imposed
 *
 * An appeal that is upheld leaves everything as it was. An appeal that is
 * *overturned* has to undo the decision, and half of that is inside this
 * module: every restriction the case imposed is lifted, in the same
 * transaction. The other half — a suspension, a revoked badge — belongs to the
 * module that carried it out, so the case is reopened and the moderator is the
 * one who decides what to do next. Automatically un-banning on an overturned
 * appeal would be an enforcement decision taken by a state machine.
 */

import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  RESTRICTION_FOR_ACTION,
  canTransitionAppeal,
  type AppealStatus,
  type ConfigContext,
  type EnforcementAction,
  type RestrictionKind,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CaseStore } from '../cases/case.store.js';
import { CaseRow } from '../entities/case.entity.js';
import { RestrictionService } from '../enforcement/restriction.service.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class AppealService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly cases: CaseStore,
    private readonly restrictions: RestrictionService,
    private readonly audit: AuditService,
    private readonly config: ConfigStore,
  ) {}

  /** `POST /me/appeals` — the subject asks for a second look. */
  async request(
    userId: string,
    caseId: string,
    reason: string,
    context: ConfigContext = {},
  ): Promise<CaseRow> {
    const caseRow = await this.mustBeSubject(userId, caseId);

    if (caseRow.resolvedAt === null) {
      throw new ConflictException('This case has not been decided yet.');
    }
    this.assertTransition(caseRow, 'requested');

    const [windowDays, maxAppeals] = await Promise.all([
      this.config.get('trust.appeal_window_days', context),
      this.config.get('trust.appeal_max_per_case'),
    ]);

    if (Date.now() - caseRow.resolvedAt.getTime() > windowDays * MS_PER_DAY) {
      throw new ConflictException(`Appeals close ${windowDays} days after a decision.`);
    }
    if (caseRow.appealCount >= maxAppeals) {
      throw new ConflictException('This decision has already been appealed.');
    }

    await this.dataSource.transaction(async (manager) => {
      await this.cases.setAppeal(
        caseId,
        {
          appealStatus: 'requested',
          appealReason: reason,
          appealedAt: new Date(),
          bumpCount: true,
        },
        manager,
      );
      /*
       * Audited with the *subject* as the actor. `admin_audit` is the record of
       * everything that changed a case, and an appeal is the one such change a
       * person outside the admin surface can make — leaving it out would make
       * the trail say a moderator reopened a case for no stated reason.
       */
      await this.audit.record(
        {
          actorId: userId,
          action: 'trust.appeal.request',
          entityType: 'case',
          entityId: caseId,
          before: { appealStatus: caseRow.appealStatus, appealCount: caseRow.appealCount },
          after: { appealStatus: 'requested', reason },
        },
        manager,
      );
    });

    return this.mustExist(caseId);
  }

  /** `DELETE /me/appeals/:caseId` — the subject thinks better of it. */
  async withdraw(userId: string, caseId: string): Promise<CaseRow> {
    const caseRow = await this.mustBeSubject(userId, caseId);
    this.assertTransition(caseRow, 'withdrawn');

    await this.dataSource.transaction(async (manager) => {
      await this.cases.setAppeal(caseId, { appealStatus: 'withdrawn' }, manager);
      await this.audit.record(
        {
          actorId: userId,
          action: 'trust.appeal.withdraw',
          entityType: 'case',
          entityId: caseId,
          before: { appealStatus: caseRow.appealStatus },
          after: { appealStatus: 'withdrawn' },
        },
        manager,
      );
    });

    return this.mustExist(caseId);
  }

  /** A reviewer picks the appeal up. Behind `permission.case.manage` at the route. */
  async review(actorId: string, caseId: string): Promise<CaseRow> {
    const caseRow = await this.mustExist(caseId);
    this.assertTransition(caseRow, 'under_review');

    await this.dataSource.transaction(async (manager) => {
      await this.cases.setAppeal(caseId, { appealStatus: 'under_review' }, manager);
      await this.audit.record(
        {
          actorId,
          action: 'trust.appeal.review',
          entityType: 'case',
          entityId: caseId,
          before: { appealStatus: caseRow.appealStatus },
          after: { appealStatus: 'under_review' },
        },
        manager,
      );
    });

    return this.mustExist(caseId);
  }

  /**
   * Uphold the original decision, or overturn it.
   *
   * `upheld` means *the case's decision stands* — the reading every appeals
   * process uses, and the one worth stating because "upheld" read as "the
   * appeal succeeded" would invert the outcome.
   */
  async decide(
    actorId: string,
    caseId: string,
    outcome: 'upheld' | 'overturned',
    reason: string,
  ): Promise<CaseRow> {
    const caseRow = await this.mustExist(caseId);
    this.assertTransition(caseRow, outcome);

    await this.dataSource.transaction(async (manager) => {
      await this.cases.setAppeal(caseId, { appealStatus: outcome }, manager);
      await this.cases.appendNote(
        caseId,
        { authorId: actorId, body: reason, at: new Date().toISOString() },
        manager,
      );

      if (outcome === 'overturned') {
        await this.undoRestrictions(caseRow, actorId, manager);
        // Reopened rather than closed: what to do instead of the original
        // decision is a moderator's call, not a state machine's.
        await this.cases.setStatus(caseId, 'reopened', manager, null);
      }

      await this.audit.record(
        {
          actorId,
          action: `trust.appeal.${outcome}`,
          entityType: 'case',
          entityId: caseId,
          before: { appealStatus: caseRow.appealStatus, status: caseRow.status },
          after: {
            appealStatus: outcome,
            status: outcome === 'overturned' ? 'reopened' : caseRow.status,
            reason,
          },
        },
        manager,
      );
    });

    return this.mustExist(caseId);
  }

  /**
   * The subject's own view of their appeal, with the same 404-not-403 rule.
   *
   * A read rather than a fourth verb, and it goes through `mustBeSubject` so
   * that rule lives in exactly one place: a store read at the controller would
   * be a second copy of it, and the copy that got forgotten would be the one
   * that told somebody a case about another account exists.
   */
  async statusFor(userId: string, caseId: string): Promise<CaseRow> {
    return this.mustBeSubject(userId, caseId);
  }

  /** The appeals desk. */
  list(limit: number, offset: number): Promise<[CaseRow[], number]> {
    return this.cases.listAppeals(limit, offset);
  }

  /**
   * Lift every restriction this case imposed.
   *
   * Derived from `actions_json` rather than from `user_restrictions.case_id`,
   * because a restriction imposed by *this* case may since have been extended
   * by another one — and `RESTRICTION_FOR_ACTION` is the mapping that says
   * which actions imposed anything. Lifting is idempotent, so an action whose
   * restriction was already lifted costs one no-op statement.
   */
  private async undoRestrictions(
    caseRow: CaseRow,
    actorId: string,
    manager: Parameters<RestrictionService['lift']>[3],
  ): Promise<void> {
    const kinds = new Set<RestrictionKind>();
    for (const action of caseRow.actionsJson) {
      const kind = (RESTRICTION_FOR_ACTION as Partial<Record<EnforcementAction, RestrictionKind>>)[
        action.action
      ];
      if (kind !== undefined) kinds.add(kind);
    }

    for (const kind of kinds) {
      await this.restrictions.lift(caseRow.entityId, kind, actorId, manager);
    }
  }

  /**
   * The case, if this account is what it is about.
   *
   * A 404 rather than a 403 for somebody else's case: the id is the only thing
   * a caller would learn, and confirming that a case exists is confirming that
   * somebody was reported.
   */
  private async mustBeSubject(userId: string, caseId: string): Promise<CaseRow> {
    const caseRow = await this.mustExist(caseId);
    if (caseRow.entityType !== 'user' || caseRow.entityId !== userId) {
      throw new NotFoundException('No such case.');
    }
    return caseRow;
  }

  private async mustExist(caseId: string): Promise<CaseRow> {
    const caseRow = await this.cases.findById(caseId);
    if (caseRow === null) throw new NotFoundException('No such case.');
    return caseRow;
  }

  private assertTransition(caseRow: CaseRow, to: AppealStatus): void {
    if (canTransitionAppeal(caseRow.appealStatus, to)) return;
    throw new ConflictException(`An appeal that is ${caseRow.appealStatus} cannot become ${to}.`);
  }
}
