/**
 * What a group, a member and a question look like on the wire, and the three
 * functions that build them (`GRP-1`..`GRP-3`).
 *
 * The presenters are here beside the classes rather than in the services,
 * because **privacy is a presentation decision** and putting it anywhere else
 * would mean each route re-deciding it. `toGroupResponse` takes the viewer's
 * relation, asks `groupVisibilityFor` — the same pure function the search
 * contributor and the media contributor ask — and blanks what §10 says to hide:
 *
 * | Hide option | What comes back |
 * |---|---|
 * | `descriptions` | `description: null` |
 * | `locations` | `locationId: null` |
 * | `member_list` | `memberCount: null` |
 * | `discussions`, `albums` | reported in `hiddenForViewer`; P50/P17 own the sections |
 *
 * `memberCount` is nulled rather than zeroed on purpose: zero is a claim about
 * the group, and an outsider being told a hidden community has no members is a
 * lie rather than a withholding. `hiddenForViewer` is always populated, so a
 * client renders "the organizers have hidden this" instead of an empty section
 * that looks broken.
 *
 * **The reviewer's evidence never reaches this file.** `duplicate_of_id`,
 * `duplicate_score`, `policy_findings_json` and `decision_note` are on the row
 * and are read by `AdminGroupResponse` alone — a consumer being shown which
 * group the platform thought theirs was a copy of, or which words a scan
 * flagged, is a disclosure of a moderation posture.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { GroupUpgrades } from '@jeiger/contracts';
import {
  GROUP_VIEWER_RELATIONS,
  groupVisibilityFor,
  type GroupHiddenSection,
  type GroupMemberStatus,
  type GroupStatus,
  type GroupSocialLink,
  type GroupViewerRelation,
  type GroupVisibility,
  type PolicyFinding,
  type Topic,
} from '@jeiger/contracts';

import type { GroupMemberRow } from '../entities/group-member.entity.js';
import type { GroupQuestionRow } from '../entities/group-question.entity.js';
import type { GroupRow } from '../entities/group.entity.js';
import { PublicSponsorResponse } from '../sponsors/sponsor.dto.js';

export class GroupResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ nullable: true }) coverMediaId!: string | null;
  /**
   * P82b · §25 row 4. Rendered only while the group holds `can('branding')`,
   * resolved on the primary organizer's plan by `GroupUpgradesService` — the
   * columns are never cleared by a lapse, so buying the plan again brings the
   * logo back (ADR-090 §2). A caller that did not resolve the upgrade passes
   * nothing and renders neither.
   */
  @ApiProperty({ nullable: true }) logoMediaId!: string | null;
  @ApiProperty({ nullable: true }) websiteUrl!: string | null;
  /**
   * P82b · §25 row 5. Approved sponsors in the organizer's order, and only
   * while the group holds `can('sponsors')`. Never the review state — see
   * `PublicSponsorResponse`.
   */
  @ApiProperty({ type: [PublicSponsorResponse] }) sponsors!: PublicSponsorResponse[];
  /** Which §25 upgrades this page carries, on the primary organizer's plan. */
  @ApiProperty({ description: 'Which §25 upgrades this group’s page carries.' })
  upgrades!: GroupUpgrades;
  @ApiProperty({ nullable: true }) categoryId!: string | null;
  @ApiProperty({ nullable: true }) locationId!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: [String] }) topicIds!: string[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) socialLinks!: GroupSocialLink[];
  @ApiProperty() status!: GroupStatus;
  @ApiProperty() visibility!: GroupVisibility;
  @ApiProperty({ description: '§10’s permanent privacy change, once made.' })
  privacyLocked!: boolean;
  @ApiProperty() membershipPolicy!: string;
  @ApiProperty() photoRequired!: boolean;
  @ApiProperty({ nullable: true }) primaryOrganizerId!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      'Null — not zero — when the member list is hidden from this viewer. Zero would be a claim ' +
      'about the group rather than a withholding.',
  })
  memberCount!: number | null;

  @ApiProperty({
    type: [String],
    description:
      'The sections this viewer must not be shown, so a client can say "the organizers have ' +
      'hidden this" rather than render an empty one.',
  })
  hiddenForViewer!: GroupHiddenSection[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'The hide options as configured — present for an organizer only (P51). `hiddenForViewer` ' +
      'is always empty for an organizer, who sees everything, so without this the console could ' +
      'not show which options are set.',
  })
  hiddenSections?: GroupHiddenSection[];

  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

/** The reviewer's view. Everything above, plus what the queue decided on. */
export class AdminGroupResponse extends GroupResponse {
  @ApiProperty({ nullable: true }) decisionNote!: string | null;
  @ApiProperty({ nullable: true }) decidedBy!: string | null;
  @ApiProperty({ nullable: true }) decidedAt!: string | null;
  @ApiProperty({ nullable: true }) duplicateOfId!: string | null;
  @ApiProperty({ nullable: true }) duplicateScore!: number | null;
  @ApiProperty({ type: 'array', items: { type: 'object' } }) policyFindings!: PolicyFinding[];
  @ApiProperty({ nullable: true }) createdBy!: string | null;
}

export class GroupMemberResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({
    nullable: true,
    description:
      'The profile display name, through `PROFILE_NAMES` (P51) — a directory of user ids is not a ' +
      'directory. Null for somebody with no name.',
  })
  displayName!: string | null;
  @ApiProperty() status!: GroupMemberStatus;
  @ApiProperty({ nullable: true }) customTitle!: string | null;
  @ApiProperty({ type: [String], description: 'Organizer roles held at this group.' })
  roles!: string[];
  @ApiProperty({ nullable: true }) joinedAt!: string | null;
  @ApiProperty({ nullable: true }) lastActiveAt!: string | null;
  @ApiProperty() createdAt!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'Present only for a viewer holding `permission.membership.manage`. Keyed by question id, ' +
      'and filtered to the questions currently on the form.',
  })
  answers?: Record<string, string>;
}

export class GroupQuestionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() position!: number;
  @ApiProperty() prompt!: string;
  @ApiProperty() required!: boolean;
}

export class GroupListResponse {
  @ApiProperty({ type: [GroupResponse] }) items!: GroupResponse[];
  @ApiProperty() total!: number;
}

export class AdminGroupListResponse {
  @ApiProperty({ type: [AdminGroupResponse] }) items!: AdminGroupResponse[];
  @ApiProperty() total!: number;
}

export class GroupMemberListResponse {
  @ApiProperty({ type: [GroupMemberResponse] }) items!: GroupMemberResponse[];
  @ApiProperty() total!: number;
}

/** `GET /groups/:groupId/members/me` (P51). */
export class GroupViewerResponse {
  @ApiProperty({ enum: GROUP_VIEWER_RELATIONS }) relation!: GroupViewerRelation;

  @ApiProperty({
    type: GroupMemberResponse,
    nullable: true,
    description:
      'The caller’s membership row, whatever its status — which is what tells "asked and ' +
      'waiting" from "never asked", both of which `relation` reports as `outsider`.',
  })
  membership!: GroupMemberResponse | null;
}

/** One group in `GET /me/groups` (P51) — the group twin of `MyBusinessResponse`. */
export class MyGroupResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty() status!: GroupStatus;
  @ApiProperty() visibility!: GroupVisibility;
  @ApiProperty() memberCount!: number;
  @ApiProperty({ type: [String], description: 'Group-scoped roles held **at this group**.' })
  roles!: string[];
  @ApiProperty({ type: [String], description: 'What those roles confer **here**.' })
  permissions!: string[];
}

export class MyGroupsResponse {
  @ApiProperty({ type: [MyGroupResponse] }) items!: MyGroupResponse[];
}

/**
 * One group, as this viewer may see it.
 *
 * The relation is resolved by the controller (organizer > member > outsider)
 * and the hiding is `groupVisibilityFor`'s — never a second opinion here.
 */
export function toGroupResponse(
  row: GroupRow,
  relation: GroupViewerRelation,
  topics: readonly Topic[] = [],
  branding: { readonly logoMediaId: string | null; readonly websiteUrl: string | null } = {
    logoMediaId: null,
    websiteUrl: null,
  },
  sponsors: readonly PublicSponsorResponse[] = [],
  upgrades: GroupUpgrades = { branding: false, sponsors: false },
): GroupResponse {
  const decision = groupVisibilityFor(
    { status: row.status, visibility: row.visibility, hidden: row.hiddenSections },
    relation,
  );
  const hides = (section: GroupHiddenSection): boolean => decision.hidden.includes(section);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: hides('descriptions') ? null : row.description,
    coverMediaId: row.coverMediaId,
    logoMediaId: branding.logoMediaId,
    websiteUrl: branding.websiteUrl,
    sponsors: [...sponsors],
    upgrades,
    categoryId: row.categoryId,
    locationId: hides('locations') ? null : row.locationId,
    currency: row.currency,
    topicIds: topics.map((topic) => topic.id),
    socialLinks: row.socialLinks,
    status: row.status,
    visibility: row.visibility,
    privacyLocked: row.privacyLocked,
    membershipPolicy: row.membershipPolicy,
    photoRequired: row.photoRequired,
    primaryOrganizerId: row.primaryOrganizerId,
    memberCount: hides('member_list') ? null : row.memberCount,
    hiddenForViewer: [...decision.hidden],
    ...(relation === 'organizer' ? { hiddenSections: [...row.hiddenSections] } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The reviewer's view. Always presented at `organizer`, so nothing is blanked. */
export function toAdminGroupResponse(
  row: GroupRow,
  topics: readonly Topic[] = [],
): AdminGroupResponse {
  return {
    // An administrator reads the **row**, not the rendering: a reviewer
    // deciding on a logo has to see the logo whether or not the plan that
    // shows it is live.
    ...toGroupResponse(row, 'organizer', topics, {
      logoMediaId: row.logoMediaId,
      websiteUrl: row.websiteUrl,
    }),
    decisionNote: row.decisionNote,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    duplicateOfId: row.duplicateOfId,
    duplicateScore: row.duplicateScore,
    policyFindings: row.policyFindings,
    createdBy: row.createdBy,
  };
}

/**
 * One member.
 *
 * `answers` is included only when the caller may manage membership — the join
 * answers are what somebody wrote to persuade an organizer, and the directory
 * is readable by every member.
 *
 * The answers are filtered to the questions **currently** on the form:
 * `setQuestions` replaces the set with new ids, so a stored answer may be keyed
 * by a question nobody can see any more, and rendering it would show a reviewer
 * a reply with no prompt.
 */
export function toGroupMemberResponse(
  row: GroupMemberRow,
  roles: readonly string[],
  options: {
    readonly includeAnswers: boolean;
    readonly questionIds?: readonly string[];
    /** From `PROFILE_NAMES`; absent means the lookup had no name. */
    readonly displayName?: string | null;
  } = {
    includeAnswers: false,
  },
): GroupMemberResponse {
  const base: GroupMemberResponse = {
    id: row.id,
    groupId: row.groupId,
    userId: row.userId,
    displayName: options.displayName ?? null,
    status: row.status,
    customTitle: row.customTitle,
    roles: [...roles],
    joinedAt: row.joinedAt?.toISOString() ?? null,
    lastActiveAt: row.lastActiveAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };

  if (!options.includeAnswers) return base;

  const live = new Set(options.questionIds ?? []);
  return {
    ...base,
    answers: Object.fromEntries(
      Object.entries(row.answers).filter(([questionId]) => live.has(questionId)),
    ),
  };
}

export function toGroupQuestionResponse(row: GroupQuestionRow): GroupQuestionResponse {
  return { id: row.id, position: row.position, prompt: row.prompt, required: row.required };
}
