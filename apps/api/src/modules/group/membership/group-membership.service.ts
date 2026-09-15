/**
 * §10's whole Membership row (`GRP-2`).
 *
 * > "join/leave, open vs approval, pending queue, photo requirement, up to 5
 * > membership questions, member directory, remove/ban/reinstate, custom
 * > titles, member activity"
 *
 * ## The membership state machine is small and its shape is the requirement
 *
 * ```
 *              open policy                      approval policy
 *   (none) ─────────────────► active     (none) ──────────────► pending
 *                                                  approve ──► active
 *                                                  reject  ──► removed
 *   active ── leave ──► left         (may rejoin)
 *   active ── remove ─► removed      (may ask again)
 *   any    ── ban ────► banned       (may not, ever, until reinstated)
 *   removed│banned ── reinstate ──► active
 * ```
 *
 * `removed` and `banned` are two states rather than a flag because §10 asks for
 * three verbs and they differ in exactly one way: a removed person may ask to
 * join again and a banned one may not. `left` is separate from `removed` so the
 * directory can tell somebody who walked from somebody who was shown the door.
 *
 * ## A ban survives leaving, because the row survives leaving
 *
 * There is one row per person per group for the life of the relationship, and
 * every verb updates it. A `DELETE` on leave would let somebody shed a ban by
 * walking out and knocking again — which is the whole of what a ban is for.
 *
 * ## Three preconditions on a join, and each refuses differently
 *
 * 1. **The group has to be joinable** — approved, and not one this person is
 *    banned from. A pending or closed group is a 404 to an outsider, so it
 *    never gets this far.
 * 2. **`photo_required`** — §10's "photo requirement". Asked of `MEDIA_LOOKUP`,
 *    the same port and the same question `ProfileCompletionService` counts a
 *    profile photo with; neither `profiles` nor `media` is a table this module
 *    may read. **A lookup that fails refuses the join**, because the setting
 *    exists precisely so that faceless accounts do not get in, and "we could
 *    not check" is not evidence that somebody has a photo.
 * 3. **Required questions must be answered.** An answer to a question that is
 *    not on the form is dropped rather than refused: the organizer may have
 *    edited the set while somebody had the page open, and refusing would make
 *    that person's problem out of the organizer's edit.
 *
 * ## `member_count` moves only on the `active` boundary
 *
 * Crossing into `active` is +1 and crossing out of it is −1, computed from the
 * previous status rather than from the verb — so a redelivered approval, a
 * double-tapped leave and a ban applied to somebody already removed each move
 * the number exactly once or not at all.
 *
 * ## Notifications are the two the catalogue names, and they are fired outside
 * the transaction
 *
 * `events.join_request` to the organizers and `events.join_approved` to the
 * member. Both carry an idempotency key built from the membership row, so a
 * retried request enqueues one message. Fired after the commit because
 * `NotificationsService.trigger` enqueues rather than sends, and a caller
 * inside a transaction that waited on Redis would hold a row lock across a
 * network call.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  PUBLIC_GROUP_STATUSES,
  type ConfigContext,
  type GroupMemberStatus,
  type GroupMembershipAnswers,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { GROUP_AUDIT_ACTIONS, GROUP_ENTITY_TYPES } from '../group.constants.js';
import { GroupEvents } from '../group.events.js';
import { GroupStore, type QuestionInput } from '../group.store.js';
import type { GroupMemberRow } from '../entities/group-member.entity.js';
import type { GroupQuestionRow } from '../entities/group-question.entity.js';
import type { GroupRow } from '../entities/group.entity.js';
import { GroupRejectedError, GroupService } from '../listing/group.service.js';

/** Why a membership write was refused. Each reaches the caller as a field error. */
export class MembershipRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'not_joinable'
      | 'banned'
      | 'photo_required'
      | 'answers_missing'
      | 'too_many_questions'
      | 'invalid'
      | 'already_member',
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'MembershipRejectedError';
  }
}

/** The owner type a profile photo hangs off, as `MEDIA_OWNER_TYPES` names it. */
const PROFILE_OWNER_TYPE = 'profile' as const;

/** The statuses that count towards `groups.member_count`. */
const COUNTED: ReadonlySet<GroupMemberStatus> = new Set(['active']);

@Injectable()
export class GroupMembershipService {
  private readonly logger = new Logger(GroupMembershipService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: GroupStore,
    private readonly groups: GroupService,
    private readonly config: ConfigStore,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
    private readonly events: GroupEvents,
    private readonly notifications: NotificationsService,
    /*
     * Two narrow ports rather than `modules/profile`'s service, which is not
     * exported and should not be: this module needs exactly two facts about an
     * account — has it a photo, and what is it called — and neither is a
     * profile read.
     *
     * `MEDIA_LOOKUP` is the same port `ProfileCompletionService` counts photos
     * with, asked the same question about the same owner type. `PROFILE_NAMES`
     * is P42's addition to `ProfileModule`.
     */
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /*
   * --------------------------------------------------------------- questions
   */

  async questions(groupId: string): Promise<GroupQuestionRow[]> {
    return this.store.questionsFor(groupId);
  }

  /**
   * Replace the group's membership questions (`GRP-2`, "up to 5").
   *
   * The limit is `group.membership_questions_max`, resolved at the group's own
   * region — not a constant and not a database CHECK, because §10 puts
   * "question limits" in the Super Admin column and a CHECK would make raising
   * it a migration.
   */
  async setQuestions(
    groupId: string,
    questions: readonly QuestionInput[],
    actorId: string,
  ): Promise<GroupQuestionRow[]> {
    const group = await this.groups.get(groupId);
    const context = await this.groups.configContext(group.locationId);
    const max = await this.config.get('group.membership_questions_max', context);

    if (questions.length > max) {
      throw new MembershipRejectedError(
        'too_many_questions',
        `A group may ask at most ${max} membership question${max === 1 ? '' : 's'}.`,
        { max, given: questions.length },
      );
    }

    const maxAnswer = await this.config.get('group.membership_answer_max_length', context);
    for (const question of questions) {
      if (question.prompt.trim().length === 0) {
        throw new MembershipRejectedError('invalid', 'A membership question needs a prompt.');
      }
    }

    const before = await this.store.questionsFor(groupId);
    const saved = await this.dataSource.transaction(async (manager) => {
      const written = await this.store.setQuestions(groupId, questions, manager);
      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.questionsSet,
          entityType: GROUP_ENTITY_TYPES.group,
          entityId: groupId,
          before: { prompts: before.map((row) => row.prompt) },
          after: { prompts: written.map((row) => row.prompt), maxAnswerLength: maxAnswer },
        },
        manager,
      );
      return written;
    });

    return saved;
  }

  /*
   * -------------------------------------------------------------------- join
   */

  /**
   * Ask to join, or join outright (`GRP-2`).
   *
   * Answers `active` under an `open` policy and `pending` under `approval`.
   * The caller cannot tell it which — that would be the policy expressed twice.
   */
  async join(
    groupId: string,
    userId: string,
    answers: GroupMembershipAnswers,
  ): Promise<GroupMemberRow> {
    const group = await this.groups.get(groupId);
    if (!PUBLIC_GROUP_STATUSES.includes(group.status)) {
      throw new MembershipRejectedError('not_joinable', 'This group is not accepting members.');
    }

    const existing = await this.store.member(groupId, userId);
    if (existing?.status === 'banned') {
      // Named, unlike most refusals here: somebody banned from a group is
      // entitled to know that is why, rather than being told the group is full.
      throw new MembershipRejectedError('banned', 'You cannot join this group.');
    }
    if (existing?.status === 'active') {
      throw new MembershipRejectedError('already_member', 'You are already a member.');
    }
    if (existing?.status === 'pending') return existing;

    const context = await this.groups.configContext(group.locationId);
    if (group.photoRequired) await this.assertHasPhoto(userId);

    const accepted = await this.acceptAnswers(groupId, answers, context);
    const status: GroupMemberStatus = group.membershipPolicy === 'open' ? 'active' : 'pending';
    const now = new Date();

    const saved = await this.dataSource.transaction(async (manager) =>
      this.write(
        manager,
        group,
        {
          groupId,
          userId,
          status,
          answers: accepted,
          decisionNote: null,
          decidedBy: null,
          decidedAt: null,
          joinedAt: status === 'active' ? now : null,
          lastActiveAt: now,
        },
        existing?.status,
      ),
    );

    await this.events.updated({ groupId, change: 'membership', actorId: userId });
    if (status === 'pending') await this.announceRequest(group, saved, userId);
    return saved;
  }

  /** Leave a group of your own accord. Idempotent: leaving twice is leaving. */
  async leave(groupId: string, userId: string): Promise<GroupMemberRow> {
    const group = await this.groups.get(groupId);
    const existing = await this.store.member(groupId, userId);
    if (existing === undefined) {
      throw new MembershipRejectedError('not_found', 'You are not a member of this group.');
    }
    if (existing.status === 'banned') {
      // Leaving must not clear a ban — the row *is* the ban.
      return existing;
    }
    if (existing.status === 'left') return existing;

    const saved = await this.dataSource.transaction(async (manager) =>
      this.write(manager, group, { ...idOf(existing), status: 'left' }, existing.status),
    );

    await this.events.updated({ groupId, change: 'membership', actorId: userId });
    return saved;
  }

  /*
   * ---------------------------------------------------------- organizer verbs
   */

  /** Approve or reject a pending join request (`permission.membership.manage`). */
  async decide(
    groupId: string,
    memberUserId: string,
    approve: boolean,
    actorId: string,
    note: string | null,
  ): Promise<GroupMemberRow> {
    const group = await this.groups.get(groupId);
    const existing = await this.require(groupId, memberUserId);

    if (existing.status !== 'pending') {
      throw new MembershipRejectedError(
        'invalid',
        `That request is ${existing.status}; only a pending one can be decided.`,
      );
    }

    const status: GroupMemberStatus = approve ? 'active' : 'removed';
    const saved = await this.dataSource.transaction(async (manager) => {
      const written = await this.write(
        manager,
        group,
        {
          ...idOf(existing),
          status,
          decisionNote: note,
          decidedBy: actorId,
          decidedAt: new Date(),
          ...(approve ? { joinedAt: existing.joinedAt ?? new Date() } : {}),
        },
        existing.status,
      );
      await this.recordDecision(
        manager,
        actorId,
        GROUP_AUDIT_ACTIONS.memberDecide,
        existing,
        written,
      );
      return written;
    });

    await this.events.updated({ groupId, change: 'membership', actorId, byAdmin: false });
    if (approve) await this.announceApproval(group, saved);
    return saved;
  }

  /** Remove, ban or reinstate (`permission.membership.manage`). §10's three verbs. */
  async setMemberStatus(
    groupId: string,
    memberUserId: string,
    to: Extract<GroupMemberStatus, 'removed' | 'banned' | 'active'>,
    actorId: string,
    note: string | null,
  ): Promise<GroupMemberRow> {
    const group = await this.groups.get(groupId);
    const existing = await this.require(groupId, memberUserId);
    if (existing.status === to) return existing;

    const action =
      to === 'banned'
        ? GROUP_AUDIT_ACTIONS.memberBan
        : to === 'active'
          ? GROUP_AUDIT_ACTIONS.memberReinstate
          : GROUP_AUDIT_ACTIONS.memberRemove;

    const saved = await this.dataSource.transaction(async (manager) => {
      const written = await this.write(
        manager,
        group,
        {
          ...idOf(existing),
          status: to,
          decisionNote: note,
          decidedBy: actorId,
          decidedAt: new Date(),
          ...(to === 'active' ? { joinedAt: existing.joinedAt ?? new Date() } : {}),
        },
        existing.status,
      );
      await this.recordDecision(manager, actorId, action, existing, written);
      return written;
    });

    /*
     * Removing somebody does **not** revoke an organizer role they hold, and
     * that is deliberate rather than an omission: a role grant is a separate
     * decision with its own permission (`permission.group.roles`) and its own
     * audit entry, and silently stripping one from the member console would
     * make "who took my Co-Organizer away" unanswerable. The organizer console
     * shows both, and PRD §12 carries the question of whether they should be
     * coupled.
     */
    await this.events.updated({ groupId, change: 'membership', actorId });
    return saved;
  }

  /** §10's "custom titles". A badge beside a name, never a permission. */
  async setCustomTitle(
    groupId: string,
    memberUserId: string,
    title: string | null,
    actorId: string,
  ): Promise<GroupMemberRow> {
    const group = await this.groups.get(groupId);
    const existing = await this.require(groupId, memberUserId);

    if (title !== null) {
      const context = await this.groups.configContext(group.locationId);
      const max = await this.config.get('group.custom_title_max_length', context);
      if (title.trim().length === 0 || title.length > max) {
        throw new MembershipRejectedError(
          'invalid',
          `A custom title must be between 1 and ${max} characters.`,
        );
      }
    }

    return this.dataSource.transaction(async (manager) => {
      const written = await this.store.updateMember(existing.id, { customTitle: title }, manager);
      if (written === undefined) {
        throw new MembershipRejectedError('not_found', 'No such member.');
      }
      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.memberTitle,
          entityType: GROUP_ENTITY_TYPES.member,
          entityId: existing.id,
          before: { customTitle: existing.customTitle },
          after: { customTitle: title },
        },
        manager,
      );
      return written;
    });
  }

  /*
   * ------------------------------------------------------------------ reads
   */

  /** The member directory, or the pending queue, depending on the statuses asked for. */
  async list(
    groupId: string,
    statuses: readonly GroupMemberStatus[] | undefined,
    limit: number,
    offset: number,
  ): Promise<{ items: GroupMemberRow[]; total: number }> {
    return this.store.members({
      groupId,
      ...(statuses === undefined ? {} : { statuses }),
      limit,
      offset,
    });
  }

  async membershipOf(groupId: string, userId: string): Promise<GroupMemberRow | undefined> {
    return this.store.member(groupId, userId);
  }

  /** The organizer roles one member holds at this group, from `user_roles`. */
  async rolesAt(groupId: string, userId: string): Promise<string[]> {
    const held = await this.rbac.assignmentsAt(groupId);
    return held.filter((assignment) => assignment.userId === userId).map((a) => a.role);
  }

  /**
   * Display names for a page of members, in one lookup (P51).
   *
   * Through `PROFILE_NAMES`, the port this service already names joiners with —
   * the directory is the same question asked about more people. A person the
   * lookup has no name for is simply absent from the map.
   */
  async namesOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (userIds.length === 0) return new Map();
    return this.names.displayNamesOf([...new Set(userIds)]);
  }

  /*
   * ---------------------------------------------------------------- internals
   */

  /**
   * Write a membership and move `member_count` if the `active` boundary was
   * crossed.
   *
   * The delta is computed from the previous status rather than from the verb,
   * which is what makes every path here idempotent: a redelivered approval sees
   * `active → active` and moves nothing.
   */
  private async write(
    manager: EntityManager,
    group: GroupRow,
    row: Partial<GroupMemberRow> & { groupId: string; userId: string; status: GroupMemberStatus },
    previous: GroupMemberStatus | undefined,
  ): Promise<GroupMemberRow> {
    const saved = await this.store.upsertMember(row, manager);

    const wasCounted = previous !== undefined && COUNTED.has(previous);
    const isCounted = COUNTED.has(saved.status);
    if (wasCounted !== isCounted) {
      await this.store.bumpMemberCount(group.id, isCounted ? 1 : -1, manager);
    }
    return saved;
  }

  private async require(groupId: string, userId: string): Promise<GroupMemberRow> {
    const existing = await this.store.member(groupId, userId);
    if (existing === undefined) {
      throw new MembershipRejectedError('not_found', 'That person is not on this group’s roll.');
    }
    return existing;
  }

  private async recordDecision(
    manager: EntityManager,
    actorId: string,
    action: string,
    before: GroupMemberRow,
    after: GroupMemberRow,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: GROUP_ENTITY_TYPES.member,
        entityId: after.id,
        before: { status: before.status, userId: before.userId, groupId: before.groupId },
        after: { status: after.status, note: after.decisionNote },
      },
      manager,
    );
  }

  /**
   * §10's "photo requirement", asked of the module that owns profiles.
   *
   * A failure to *reach* the profile refuses the join rather than waving it
   * through, because the whole point of the setting is that a group's organizer
   * decided faceless accounts do not get in — and "we could not check" is not
   * evidence that they have a photo.
   */
  private async assertHasPhoto(userId: string): Promise<void> {
    let hasPhoto: boolean;
    try {
      hasPhoto = (await this.media.countFor(PROFILE_OWNER_TYPE, userId, 'image')) > 0;
    } catch (error) {
      this.logger.warn(
        `could not establish whether ${userId} has a profile photo; refusing the join: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      hasPhoto = false;
    }
    if (!hasPhoto) {
      throw new MembershipRejectedError(
        'photo_required',
        'This group asks members to have a profile photo.',
      );
    }
  }

  /**
   * Keep the answers to questions that are actually on the form, and refuse a
   * missing required one.
   *
   * An answer to a question the organizer has since deleted is **dropped, not
   * refused**: the set may have changed while somebody had the page open, and
   * making that their problem would be making the organizer's edit into an
   * error somebody else has to understand.
   */
  private async acceptAnswers(
    groupId: string,
    answers: GroupMembershipAnswers,
    context: ConfigContext,
  ): Promise<GroupMembershipAnswers> {
    const questions = await this.store.questionsFor(groupId);
    if (questions.length === 0) return {};

    const max = await this.config.get('group.membership_answer_max_length', context);
    const accepted: Record<string, string> = {};
    const missing: string[] = [];

    for (const question of questions) {
      const answer = answers[question.id]?.trim() ?? '';
      if (answer.length === 0) {
        if (question.required) missing.push(question.prompt);
        continue;
      }
      if (answer.length > max) {
        throw new MembershipRejectedError(
          'invalid',
          `An answer may be at most ${max} characters.`,
          { questionId: question.id },
        );
      }
      accepted[question.id] = answer;
    }

    if (missing.length > 0) {
      throw new MembershipRejectedError(
        'answers_missing',
        'This group asks some questions before you join.',
        { missing },
      );
    }
    return accepted;
  }

  /**
   * `events.join_request` to whoever can act on it.
   *
   * The recipients are the accounts holding `permission.membership.manage` at
   * this group, resolved from `user_roles` — not "the primary organizer", who
   * may be the one person not reading the queue. A group whose grants have all
   * been revoked notifies nobody, which is logged rather than silent.
   */
  private async announceRequest(
    group: GroupRow,
    member: GroupMemberRow,
    requesterId: string,
  ): Promise<void> {
    try {
      const assignments = await this.rbac.assignmentsAt(group.id);
      const recipients = [...new Set(assignments.map((assignment) => assignment.userId))].map(
        (userId) => ({ userId }),
      );
      if (recipients.length === 0) {
        this.logger.warn(`group ${group.id} has no organizers to notify about a join request`);
        return;
      }

      await this.notifications.trigger({
        templateKey: 'events.join_request',
        recipients,
        variables: {
          groupName: group.name,
          requesterName: await this.displayNameOf(requesterId),
          groupUrl: `/groups/${group.slug}/members`,
        },
        idempotencyKey: `group:${group.id}:join_request:${member.id}`,
      });
    } catch (error) {
      // The request is committed; a lost notification is a queue somebody finds
      // on their next visit rather than a join that did not happen.
      this.logger.warn(
        `could not announce the join request on ${group.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async announceApproval(group: GroupRow, member: GroupMemberRow): Promise<void> {
    try {
      await this.notifications.trigger({
        templateKey: 'events.join_approved',
        recipients: [{ userId: member.userId }],
        variables: { groupName: group.name, groupUrl: `/groups/${group.slug}` },
        idempotencyKey: `group:${group.id}:join_approved:${member.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not announce the approval on ${group.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * A name for the notification, falling back to something that is not a uuid.
   *
   * "Someone" rather than the id: an organizer reading "3f2a…-…-… asked to
   * join" learns nothing, and an account with no display name is an ordinary
   * state rather than an error.
   */
  private async displayNameOf(userId: string): Promise<string> {
    const names = await this.names.displayNamesOf([userId]);
    return names.get(userId) ?? 'Someone';
  }
}

/** The identity half of an existing membership, for an update-shaped upsert. */
function idOf(row: GroupMemberRow): { groupId: string; userId: string } {
  return { groupId: row.groupId, userId: row.userId };
}

/** Re-exported so a controller can map both rejection families in one place. */
export { GroupRejectedError };
