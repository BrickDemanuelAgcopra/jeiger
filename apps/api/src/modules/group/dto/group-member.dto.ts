/**
 * Membership at the boundary (`GRP-2`, feature map §10).
 *
 * The one thing here that is not a plain field: **`answers` is a
 * `Record<questionId, string>` validated as an object and parsed in the
 * service**, not a DTO class per question. The set of questions is a group's
 * own and changes when the organizer edits it, so no static class can name the
 * keys — and the service has to look the current questions up anyway to decide
 * which are required. `GroupMembershipAnswersSchema` in `@jeiger/contracts` is
 * what `apps/web` validates against before sending.
 *
 * As in `group.dto.ts`, the lengths here are memory ceilings; the product
 * limits are `group.membership_questions_max`,
 * `group.membership_answer_max_length` and `group.custom_title_max_length`,
 * which the service reads at the group's own region.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ASSIGNABLE_GROUP_ROLES,
  GROUP_MEMBER_STATUSES,
  type AssignableGroupRole,
  type GroupMemberStatus,
} from '@jeiger/contracts';

/** A generous ceiling; `group.membership_questions_max` is the product limit. */
const QUESTIONS_MAX = 20;

export class GroupQuestionDto {
  @ApiProperty()
  @IsString()
  @Length(1, 300)
  prompt!: string;

  @ApiProperty({ description: 'A required question refuses a join request that leaves it blank.' })
  @IsBoolean()
  required!: boolean;
}

export class SetGroupQuestionsDto {
  @ApiProperty({
    type: [GroupQuestionDto],
    description:
      'The whole set, replaced. Bounded by `group.membership_questions_max` — `GRP-2`’s "up to ' +
      '5" — which the service reads at the group’s own region.',
  })
  @IsArray()
  @ArrayMaxSize(QUESTIONS_MAX)
  @ValidateNested({ each: true })
  @Type(() => GroupQuestionDto)
  questions!: GroupQuestionDto[];
}

export class JoinGroupDto {
  @ApiPropertyOptional({
    description:
      'Question id → answer. An answer to a question that is no longer on the form is dropped ' +
      'rather than refused; a blank answer to a required one is a 400.',
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptional()
  @IsObject()
  answers?: Record<string, string>;
}

export class GroupMemberParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class DecideMembershipDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @ApiPropertyOptional({ description: 'Shown to organizers, never to the member.' })
  @IsOptional()
  @IsString()
  @Length(1, 4_000)
  note?: string;
}

export class SetMemberStatusDto {
  @ApiProperty({
    enum: ['removed', 'banned', 'active'],
    description:
      '§10’s "remove/ban/reinstate". `removed` may ask to join again, `banned` may not, and ' +
      '`active` is the reinstatement out of either.',
  })
  @IsIn(['removed', 'banned', 'active'])
  status!: 'removed' | 'banned' | 'active';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 4_000)
  note?: string;
}

export class SetMemberTitleDto {
  @ApiPropertyOptional({
    nullable: true,
    description:
      '§10’s "custom titles". Null clears it. A badge beside a name, never a permission.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  customTitle?: string | null;
}

export class MemberListQueryDto {
  @ApiPropertyOptional({ enum: GROUP_MEMBER_STATUSES, isArray: true })
  @IsOptional()
  // `?status=pending` arrives as a string and `?status=a&status=b` as an array;
  // without this the single-status query every directory page sends is a 400 (P51).
  @Transform(({ value }) => (typeof value === 'string' ? [value] : value))
  @IsArray()
  @IsIn(GROUP_MEMBER_STATUSES, { each: true })
  status?: GroupMemberStatus[];

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class GrantOrganizerRoleDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({
    enum: ASSIGNABLE_GROUP_ROLES,
    description:
      '`group.primary_organizer` is deliberately not offered: there is exactly one, and moving ' +
      'it is `POST /groups/:groupId/transfer` under `permission.group.transfer`.',
  })
  @IsIn(ASSIGNABLE_GROUP_ROLES)
  role!: AssignableGroupRole;
}

export class OrganizerAssignmentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  assignmentId!: string;
}
