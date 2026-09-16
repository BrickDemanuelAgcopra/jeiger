/**
 * The group aggregate at the boundary (`GRP-1`, `GRP-2`, feature map §10).
 *
 * `class-validator` here and `@jeiger/contracts` inside the service, the split
 * every module makes: the DTO is what the global `ValidationPipe` runs with
 * `whitelist` and `forbidNonWhitelisted`, so an undeclared field is a 400
 * before any code sees it, and it is what `@nestjs/swagger` reads to publish
 * the schema. The *rules* — slug shape, allowed link hosts, the question limit —
 * are configuration and live in the service, because a DTO cannot read the
 * `config` table and a decorator cannot say "at most whatever the admin set".
 *
 * **The lengths here are ceilings, not the limits.** `@Length(1, 200)` on a
 * name is a bound on what the parser will hold in memory; the *product* limit
 * is `group.name_max_length`, which an administrator may lower to 60 and which
 * the service checks. Two numbers with two jobs — the decorator stops an abuse,
 * the config row expresses a policy — and the DTO's is deliberately the looser
 * of the two so that raising the config value is not also a code change.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  GROUP_HIDDEN_SECTIONS,
  GROUP_MEMBERSHIP_POLICIES,
  GROUP_STATUSES,
  GROUP_VISIBILITIES,
  type GroupHiddenSection,
  type GroupMembershipPolicy,
  type GroupStatus,
  type GroupVisibility,
} from '@jeiger/contracts';

/** The outer bound on a name or a URL. The product limit is a config row. */
const NAME_MAX = 200;
const DESCRIPTION_MAX = 100_000;
const URL_MAX = 2_000;

export class GroupSocialLinkDto {
  @ApiProperty({ description: 'What the organizer calls it. Rendered as the link text.' })
  @IsString()
  @Length(1, 60)
  label!: string;

  @ApiProperty({
    description:
      'Checked against `group.allowed_domains` in the service: the scheme must be one the ' +
      'policy names, and where the policy lists hosts the URL must be one of them or a ' +
      'subdomain of one.',
  })
  @IsUrl({ require_protocol: true })
  @Length(1, URL_MAX)
  url!: string;
}

export class CreateGroupDto {
  @ApiProperty()
  @IsString()
  @Length(1, NAME_MAX)
  name!: string;

  @ApiPropertyOptional({
    description:
      '§10’s "custom URL". Validated against `group.slug_rules`; a collision is refused rather ' +
      'than silently suffixed, because somebody who asked for a URL and got a different one ' +
      'would put the first in their flyer. Omitted derives one from the name.',
  })
  @IsOptional()
  @IsString()
  @Length(1, NAME_MAX)
  slug?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, DESCRIPTION_MAX)
  description?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;

  @ApiPropertyOptional({
    description: 'ISO-4217. Omitted takes the currency of the group’s location.',
  })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'A `media` item this group owns.' })
  @IsOptional()
  @IsUUID('4')
  coverMediaId?: string;

  @ApiPropertyOptional({ type: [GroupSocialLinkDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => GroupSocialLinkDto)
  socialLinks?: GroupSocialLinkDto[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Bounded by `taxonomy.max_topics_per_group`, which the taxonomy module enforces.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  topicIds?: string[];

  @ApiPropertyOptional({ enum: GROUP_MEMBERSHIP_POLICIES })
  @IsOptional()
  @IsIn(GROUP_MEMBERSHIP_POLICIES)
  membershipPolicy?: GroupMembershipPolicy;

  @ApiPropertyOptional({ description: '§10’s "photo requirement" for joiners.' })
  @IsOptional()
  @IsBoolean()
  photoRequired?: boolean;
}

/**
 * Everything an organizer may change afterwards.
 *
 * Privacy, status and the primary organizer are **not** here: each is its own
 * route with its own permission, because each is a different decision. Folding
 * "make this private" into a general patch would gate a permanent, one-way
 * change on `permission.group.edit`.
 */
export class UpdateGroupDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, NAME_MAX)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, NAME_MAX)
  slug?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @Length(0, DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  locationId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  coverMediaId?: string | null;

  @ApiPropertyOptional({ type: [GroupSocialLinkDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => GroupSocialLinkDto)
  socialLinks?: GroupSocialLinkDto[];

  @ApiPropertyOptional({ enum: GROUP_MEMBERSHIP_POLICIES })
  @IsOptional()
  @IsIn(GROUP_MEMBERSHIP_POLICIES)
  membershipPolicy?: GroupMembershipPolicy;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  photoRequired?: boolean;
}

export class SetGroupPrivacyDto {
  @ApiProperty({
    enum: GROUP_VISIBILITIES,
    description:
      '§10 calls the change to `private` **permanent**: a group that has been made private is ' +
      'refused a move back to `public`, by this service and by a database CHECK.',
  })
  @IsIn(GROUP_VISIBILITIES)
  visibility!: GroupVisibility;

  @ApiProperty({
    enum: GROUP_HIDDEN_SECTIONS,
    isArray: true,
    description:
      'Which sections a non-member may not see. Only meaningful while private, and kept across ' +
      'a change so nothing is lost.',
  })
  @IsArray()
  @ArrayMaxSize(GROUP_HIDDEN_SECTIONS.length)
  @IsIn(GROUP_HIDDEN_SECTIONS, { each: true })
  hidden!: GroupHiddenSection[];
}

export class SetGroupTopicsDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  topicIds!: string[];
}

export class TransferGroupDto {
  @ApiProperty({ format: 'uuid', description: 'The account that becomes Primary Organizer.' })
  @IsUUID('4')
  userId!: string;
}

export class GroupParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;
}

export class GroupSlugParamDto {
  @ApiProperty({ description: 'A group id or its custom URL.' })
  @IsString()
  @Length(1, NAME_MAX)
  idOrSlug!: string;
}

export class GroupDecisionDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @ApiPropertyOptional({
    description:
      'Required on a rejection: "why not" is what the organizer is owed, and "why yes" is the ' +
      'absence of a reason. Recorded either way.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 4_000)
  note?: string;
}

export class GroupListQueryDto {
  @ApiPropertyOptional({ enum: GROUP_STATUSES, isArray: true })
  @IsOptional()
  /*
   * Repeated query parameters arrive as a **string** when there is one of them
   * and an array when there are several, so `@IsArray()` alone refuses
   * `?status=pending` — the single-value case every console filter sends. P55
   * hit this from a browser; the controller tests had only ever passed arrays.
   */
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(GROUP_STATUSES, { each: true })
  status?: GroupStatus[];

  @ApiPropertyOptional({
    enum: GROUP_VISIBILITIES,
    isArray: true,
    description: '§40’s *Groups ▸ Private* — a filter of the same list, not a second one.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(GROUP_VISIBILITIES, { each: true })
  visibility?: GroupVisibility[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, NAME_MAX)
  q?: string;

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
