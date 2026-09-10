/* oxlint-disable no-await-in-loop -- `announce` publishes one case's actions in
   the order a moderator took them. A consumer that saw a ban before the warning
   that preceded it would be reading a different story. */
/**
 * The enforcement ladder — feature map §31 row 3 (`TS-2`).
 *
 * Thirteen actions, one method, and the shape of that method is the whole
 * design: **record, audit, impose, publish, notify — in that order, and the
 * first three in one transaction.**
 *
 * ```
 * ┌ transaction ───────────────────────────────────────────┐
 * │ 1. append to cases.actions_json                        │
 * │ 2. AuditService.record(…, manager)   ← immutable       │
 * │ 3. user_restrictions upsert (restriction actions only) │
 * └────────────────────────────────────────────────────────┘
 *   4. TrustEvents.action(…)   ← the seven delegated actions
 *   5. NotificationsService.trigger(…)
 * ```
 *
 * ## Why the audit row is inside and the event is outside
 *
 * `admin_audit` is the record: it must not be able to disagree with the case,
 * so it commits with it — which is exactly what `AuditService.record`'s
 * `manager` parameter exists for, and the case where the two disagree is the
 * case somebody is auditing.
 *
 * The event is the *effect*, and it is published after the commit because
 * publishing inside would mean a consumer could suspend an account for a case
 * update that then rolled back. The cost is the other direction — a commit
 * followed by a failed publish is an action recorded and not carried out — and
 * that is why the action record carries `delivered`. A moderator looking at the
 * case sees "suspend — not delivered" rather than believing the account is
 * suspended. Nothing silently disagrees.
 *
 * ## Two permissions, checked here rather than at the route
 *
 * A route decorator sees no body, so it cannot know whether a request is
 * `warn` or `ban`. `@RequiresPermission('permission.case.work')` on the route is
 * the coarse gate the admin-route sweep checks; this service asks the two
 * questions that actually decide:
 *
 *  - **the queue** — `CASE_QUEUE_PERMISSION[case.queue]`, which is what stops a
 *    Review Moderator acting on a reported photo;
 *  - **the action** — `ENFORCEMENT_PERMISSION[action]`, which is what stops a
 *    Content Moderator banning an account.
 *
 * Both go through `RbacService.can()` at the platform scope rather than being
 * derived from `principal.roles`, for the reason `RolesGuard` gives: a derived
 * answer is scope-blind.
 *
 * ## Every action needs a reason, and the reason is not optional anywhere
 *
 * The DTO requires it, the audit row carries it, the event carries it and the
 * notification renders it. An enforcement decision with no stated reason is one
 * nobody can appeal, and `TS-1` puts appeals in the same requirement.
 */

import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  CASE_QUEUE_PERMISSION,
  DELEGATED_ACTIONS,
  DISMISSING_ACTIONS,
  ENFORCEMENT_PERMISSION,
  RESTRICTION_FOR_ACTION,
  type CaseActionRecord,
  type CaseEntityType,
  type ConfigContext,
  type EnforcementAction,
  type RestrictionKind,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { CaseStore } from '../cases/case.store.js';
import { CaseRow } from '../entities/case.entity.js';
import { TrustEvents } from '../trust.events.js';
import { RestrictionService } from './restriction.service.js';

/** What a moderator asks for. */
export interface EnforcementRequest {
  readonly action: EnforcementAction;
  readonly reason: string;
  /**
   * Who or what the action lands on, when it is not the case's own entity.
   *
   * A case about a *message* whose action is `suspend_user` targets the sender,
   * and the console supplies the pair. Omitted means the case's entity, which
   * is the common shape and the one that cannot be got wrong.
   */
  readonly targetType?: CaseEntityType;
  readonly targetId?: string;
  /** Days, for a restriction. Omitted takes `trust.restriction_default_days`. */
  readonly durationDays?: number;
}

/** What happened, for the console and for the case. */
export interface EnforcementOutcome {
  readonly record: CaseActionRecord;
  /** True when the case should close as a dismissal rather than as an action. */
  readonly dismisses: boolean;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class EnforcementService {
  private readonly logger = new Logger(EnforcementService.name);

  constructor(
    private readonly cases: CaseStore,
    private readonly restrictions: RestrictionService,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
    private readonly events: TrustEvents,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * May this operator take this action on this case?
   *
   * Exposed so the console can render the buttons a person can actually press
   * rather than showing thirteen and refusing four — which is what turns the
   * hand-off `ENFORCEMENT_PERMISSION` describes into something a moderator can
   * see instead of discover.
   */
  async allowedActions(actorId: string, caseRow: CaseRow): Promise<readonly EnforcementAction[]> {
    if (!(await this.rbac.can(actorId, CASE_QUEUE_PERMISSION[caseRow.queue]))) return [];

    const decided = await Promise.all(
      Object.entries(ENFORCEMENT_PERMISSION).map(async ([action, permission]) =>
        (await this.rbac.can(actorId, permission)) ? (action as EnforcementAction) : null,
      ),
    );
    return decided.filter((action): action is EnforcementAction => action !== null);
  }

  /**
   * Take one action.
   *
   * @param manager the caller's transaction. `CaseService.decide` runs the
   * status change and the action together, so the two commit as one; passing it
   * is what makes "the case was closed but the ban was not recorded"
   * impossible.
   */
  async apply(
    actorId: string,
    caseRow: CaseRow,
    request: EnforcementRequest,
    manager: EntityManager,
    context: ConfigContext = {},
  ): Promise<EnforcementOutcome> {
    await this.assertMay(actorId, caseRow, request.action);

    const targetType = request.targetType ?? caseRow.entityType;
    const targetId = request.targetId ?? caseRow.entityId;
    const restriction = restrictionFor(request.action);
    const expiresAt =
      restriction === undefined ? null : await this.expiryFor(request.durationDays, context);

    const record: CaseActionRecord = {
      action: request.action,
      actorId,
      reason: request.reason,
      targetType,
      targetId,
      expiresAt: expiresAt?.toISOString() ?? null,
      // Filled in after the commit for a delegated action; an action this
      // module carries out itself is delivered by definition.
      delivered: !isDelegated(request.action),
      at: new Date().toISOString(),
    };

    // 1 — the case's own record.
    await this.cases.appendAction(caseRow.id, record, manager);

    // 2 — the immutable one, in the same transaction.
    await this.audit.record(
      {
        actorId,
        action: `trust.action.${request.action}`,
        entityType: 'case',
        entityId: caseRow.id,
        before: { status: caseRow.status, priority: caseRow.priority, queue: caseRow.queue },
        after: {
          action: request.action,
          targetType,
          targetId,
          reason: request.reason,
          expiresAt: record.expiresAt,
        },
      },
      manager,
    );

    // 3 — the live restriction, if this action imposes one.
    if (restriction !== undefined) {
      if (targetType !== 'user') {
        throw new ForbiddenException('A restriction can only be placed on an account.');
      }
      await this.restrictions.impose(
        {
          userId: targetId,
          kind: restriction,
          caseId: caseRow.id,
          reason: request.reason,
          imposedBy: actorId,
          expiresAt,
        },
        manager,
      );
    }

    return { record, dismisses: DISMISSING_ACTIONS.includes(request.action) };
  }

  /**
   * 4 — after the commit.
   *
   * Separate from `apply` because it must not run inside the transaction, and a
   * method that took a manager and then ignored it would be a trap. The caller
   * commits, then calls this.
   *
   * Every delegated action is published; the ones that reach the bus have their
   * `delivered` flag flipped from false to true on the case. That flip is the
   * **only** write to `actions_json` that is not an append, and it is worth the
   * exception: the alternative is a console that shows "suspend" and cannot say
   * whether anything suspended. The immutable record is `admin_audit`, which
   * already holds the decision and is never touched again.
   */
  async announce(caseRow: CaseRow, records: readonly CaseActionRecord[]): Promise<void> {
    const delivered: string[] = [];

    for (const record of records) {
      if (!isDelegated(record.action)) continue;

      const restriction = restrictionFor(record.action);
      const ok = await this.events.action({
        caseId: caseRow.id,
        action: record.action,
        targetType: record.targetType ?? caseRow.entityType,
        targetId: record.targetId ?? caseRow.entityId,
        actorId: record.actorId,
        reason: record.reason,
        ...(restriction === undefined ? {} : { restrictionKind: restriction }),
        expiresAt: record.expiresAt ?? null,
      });

      if (ok) delivered.push(record.at);
    }

    if (delivered.length > 0) await this.cases.markActionsDelivered(caseRow.id, delivered);
  }

  /**
   * Tell the subject what happened.
   *
   * `reviews_content.moderation_result` is the template feature map §32 lists
   * under "Reviews & content ▸ moderation result" and P09 catalogued. It is
   * still a placeholder — seeded disabled with an empty body — so this trigger
   * produces an answerable `notification_log` refusal rather than an email, and
   * that is the honest state: the copy is a product decision, and inventing it
   * here would ship one.
   *
   * A failure never fails the enforcement. The decision is committed; a
   * notification that did not go out is a notification, and refusing to record
   * a ban because an SMTP pool was busy would be the tail wagging the dog.
   */
  async notifySubject(
    caseRow: CaseRow,
    record: CaseActionRecord,
    subjectUserId: string | null,
  ): Promise<void> {
    if (subjectUserId === null) return;

    try {
      await this.notifications.trigger({
        templateKey: 'reviews_content.moderation_result',
        recipients: [{ userId: subjectUserId }],
        variables: {
          action: record.action,
          reason: record.reason,
          entityType: caseRow.entityType,
          expiresAt: record.expiresAt,
        },
        // One notification per action per case, however often a redelivery
        // brings us back here.
        idempotencyKey: `trust:${caseRow.id}:${record.action}:${record.at}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not announce ${record.action} on case ${caseRow.id}: ${messageOf(error)}`,
      );
    }
  }

  /** The two permission questions, asked in the order that gives the better refusal. */
  private async assertMay(
    actorId: string,
    caseRow: CaseRow,
    action: EnforcementAction,
  ): Promise<void> {
    if (!(await this.rbac.can(actorId, CASE_QUEUE_PERMISSION[caseRow.queue]))) {
      throw new ForbiddenException('This case is not on your desk.');
    }
    if (!(await this.rbac.can(actorId, ENFORCEMENT_PERMISSION[action]))) {
      /*
       * Named, unlike `RolesGuard`'s deliberately silent refusal. The caller is
       * already inside the admin surface holding `permission.case.work`, so the
       * permission name is not a map of anything they cannot see — and the
       * hand-off `ENFORCEMENT_PERMISSION` describes is only workable if the
       * message says who to ask.
       */
      throw new ForbiddenException(
        `"${action}" needs ${ENFORCEMENT_PERMISSION[action]}, which this account does not hold.`,
      );
    }
  }

  private async expiryFor(days: number | undefined, context: ConfigContext): Promise<Date | null> {
    const configured = await this.config.get('trust.restriction_default_days', context);
    const effective = days ?? configured;
    return effective === null ? null : new Date(Date.now() + effective * MS_PER_DAY);
  }
}

function isDelegated(action: EnforcementAction): boolean {
  return DELEGATED_ACTIONS.includes(action);
}

function restrictionFor(action: EnforcementAction): RestrictionKind | undefined {
  return (RESTRICTION_FOR_ACTION as Partial<Record<EnforcementAction, RestrictionKind>>)[action];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
