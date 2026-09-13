/**
 * §10's approval workflow: "pending → approved/rejected, policy scan, duplicate
 * detection, flagged keywords, reviewer notes" (`GRP-1`).
 *
 * ## The queue is a status, not a table
 *
 * `business_submissions` exists because feature map §8 has seven kinds of
 * submission over one listing — add, claim, transfer, relinquish, name change,
 * rebrand, relocation — and one state machine copied seven times would be seven
 * queues an operator has to visit. §10 has **one** kind: a group is created, a
 * reviewer approves or rejects it. So `groups.status` *is* the queue, the
 * machine is `GROUP_STATUS_TRANSITIONS`, and the reviewer's evidence sits on
 * the row being decided rather than a join away from it.
 *
 * ## Three annotations, and not one of them refuses
 *
 * §10 lists the policy scan, duplicate detection and flagged keywords beside
 * "reviewer notes", which is what a queue item carries. So {@link submit} runs
 * all three, writes what they found onto the row, and creates the group anyway.
 *
 * That is the opposite of §8, where `business.duplicate_thresholds` carries an
 * `autoRejectScore` and a submission can be turned away outright — and the
 * difference is in the entities. A duplicate business listing is a directory
 * error; two similarly named running clubs in one city are two running clubs.
 * `GroupDuplicateThresholds` has no auto-reject field for exactly this reason.
 *
 * "Flagged keywords" is the third annotation and it is **not implemented
 * here**: `POLICY_FINDING_KINDS` has reserved `prohibited_term` since P25 "so
 * P85 and P42 have a vocabulary to emit under", and P42 supplies the missing
 * half — `moderation.prohibited_terms`, read by `PolicyScanService`. Putting a
 * wordlist scanner in this module would give the platform two of them, and the
 * business submission queue would get neither.
 *
 * ## `group.approval_required` decides whether there is a queue at all
 *
 * True by default, because §10 states the workflow and gives the Super Admin a
 * "Group approval queue" — a group that went live unreviewed would be a queue
 * with nothing in it. An operator running a single-tenant or invite-only
 * deployment turns it off, and a new group is `approved` on creation with
 * `decided_by` left null: nobody decided it, and recording a decision nobody
 * made would be a lie in an append-only log.
 *
 * ## The scan runs *before* the row exists
 *
 * So the evidence is on the group from the moment it enters the queue, and a
 * reviewer never sees an item with the annotations still loading. The cost is
 * that the scan cannot see the group's id; it does not need to.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ConfigContext, GroupStatus, PolicyFinding } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { POLICY_SCAN, type PolicyScanPort } from '../../trust/policy/policy-scan.port.js';
import {
  GROUP_AUDIT_ACTIONS,
  GROUP_ENTITY_TYPES,
  GROUP_POLICY_SURFACE,
} from '../group.constants.js';
import { GroupStore } from '../group.store.js';
import type { GroupRow } from '../entities/group.entity.js';
import {
  GroupRejectedError,
  GroupService,
  type CreateGroupInput,
} from '../listing/group.service.js';
import { GroupDuplicateService } from './group-duplicate.service.js';

/** What a reviewer decides. Only these two: the rest of the lifecycle is §10's own verbs. */
export type GroupDecision = 'approve' | 'reject';

const DECISION_STATUS: Record<GroupDecision, GroupStatus> = {
  approve: 'approved',
  reject: 'rejected',
};

@Injectable()
export class GroupApprovalService {
  private readonly logger = new Logger(GroupApprovalService.name);

  constructor(
    private readonly store: GroupStore,
    private readonly groups: GroupService,
    private readonly duplicates: GroupDuplicateService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    /**
     * `@Optional()` because `TrustModule` is not in the `indexer` deployable,
     * and a required dependency would make that process fail to boot for want
     * of a scan it would never run. A missing scan is no findings, which is
     * this port's own documented contract. The arrangement
     * `BusinessQueueContributor` has with `ModerationQueueRegistry`.
     */
    @Optional() @Inject(POLICY_SCAN) private readonly policy: PolicyScanPort | undefined,
  ) {}

  /**
   * Create a group and put it in the queue (or straight past it).
   *
   * @param limit the `groups.max` ceiling the `can()` pipeline resolved.
   */
  async submit(
    input: CreateGroupInput,
    createdBy: string,
    limit: number | null,
  ): Promise<GroupRow> {
    const context = await this.groups.configContext(input.locationId ?? null);
    const approvalRequired = await this.config.get('group.approval_required', context);
    const status: GroupStatus = approvalRequired ? 'pending' : 'approved';

    const [findings, duplicate] = await Promise.all([
      this.scan(input, context),
      this.duplicates.check({ name: input.name, locationId: input.locationId ?? null }, context),
    ]);

    const created = await this.groups.create(input, createdBy, limit, status);

    /*
     * The evidence is written straight after the insert rather than as part of
     * it, because `GroupService.create` owns the transaction and this is
     * advisory data: a group that exists without its annotations is a queue
     * item a reviewer looks at more carefully, while a create that rolled back
     * because a scan was unwell is a feature outage.
     */
    const annotated = await this.store.update(created.id, {
      policyFindings: [...findings],
      duplicateOfId: duplicate?.groupId ?? null,
      duplicateScore: duplicate?.score.score ?? null,
    });

    return annotated ?? created;
  }

  /**
   * Approve or reject a pending group (`permission.community.manage`).
   *
   * The note is required on a rejection and optional on an approval, because
   * "why not" is the thing the organizer is owed and "why yes" is the absence
   * of a reason. Both are recorded.
   */
  async decide(
    groupId: string,
    decision: GroupDecision,
    actorId: string,
    note: string | null,
  ): Promise<GroupRow> {
    const existing = await this.store.findById(groupId);
    if (existing === undefined) throw new GroupRejectedError('not_found', 'No such group.');

    if (existing.status !== 'pending') {
      throw new GroupRejectedError(
        'illegal_transition',
        `This group is ${existing.status}; only a pending group is waiting for a decision.`,
        { status: existing.status },
      );
    }
    if (decision === 'reject' && (note === null || note.trim().length === 0)) {
      throw new GroupRejectedError('invalid', 'A rejection needs a reason the organizer can read.');
    }

    const updated = await this.groups.setStatus(groupId, DECISION_STATUS[decision], actorId, {
      note,
      byAdmin: true,
    });

    /*
     * A second audit row beside the `status.change` one `setStatus` writes, and
     * it is not redundant: `group.decide` is the row an auditor greps for when
     * asked "which groups did this reviewer turn down, and why", and a status
     * change carries neither the verb nor the evidence the decision was made
     * against.
     */
    await this.audit.record({
      actorId,
      action: GROUP_AUDIT_ACTIONS.decide,
      entityType: GROUP_ENTITY_TYPES.group,
      entityId: groupId,
      before: {
        status: existing.status,
        duplicateOfId: existing.duplicateOfId,
        duplicateScore: existing.duplicateScore,
        policyFindings: existing.policyFindings,
      },
      after: { decision, status: updated.status, note },
    });

    return updated;
  }

  /** How many groups are waiting. The board's read, and the console's badge. */
  async pendingCount(): Promise<number> {
    const { total } = await this.store.list({ statuses: ['pending'], limit: 1, offset: 0 });
    return total;
  }

  /**
   * Run the policy scan over what somebody typed.
   *
   * Fields rather than one blob, so a finding can say *where* — that is what
   * `PolicyScanSubject.fields` is for, and a reviewer shown "there is a phone
   * number somewhere in this" cannot act on it.
   */
  private async scan(
    input: CreateGroupInput,
    context: ConfigContext,
  ): Promise<readonly PolicyFinding[]> {
    if (this.policy === undefined) {
      this.logger.debug?.('no policy scan in this process; group submitted without findings');
      return [];
    }

    const result = await this.policy.scan(
      {
        surface: GROUP_POLICY_SURFACE,
        fields: {
          name: input.name,
          description: input.description,
          ...Object.fromEntries(
            (input.socialLinks ?? []).map((link, index) => [`socialLinks.${index}`, link.url]),
          ),
        },
      },
      context,
    );
    return result.findings;
  }
}
