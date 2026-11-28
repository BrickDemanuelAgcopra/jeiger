/**
 * The wire shapes of the tournament routes (TASK-244b). The views are the
 * `.strict()` schemas in `@jeiger/contracts` (`tournament-records.ts`); these
 * are the request bodies, queries and parameters, as class-validator and
 * Swagger mirrors under the global `whitelist` + `forbidNonWhitelisted` pipe.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  GAME_SCORE_MAX,
  GRAND_FINAL_RESETS,
  MATCH_OUTCOMES,
  RULESET_STATUSES,
  ROTATING_COURTS_MAX,
  ROTATING_ROUNDS_MAX,
  SWISS_ROUNDS_MAX,
  SWISS_TIEBREAKS,
  TEAM_TIE_RUBBERS_MAX,
  TEAM_TIE_SYSTEM_KEYS,
  TOURNAMENT_DIVISION_SEEDINGS,
  TOURNAMENT_COURT_LABEL_MAX,
  TOURNAMENT_SCHEDULE_BATCH_MAX,
  TOURNAMENT_BROWSE_LIMIT_MAX,
  TOURNAMENT_PARTNER_EMAIL_MAX,
  TOURNAMENT_COURT_GROUPS_MAX,
  TOURNAMENT_ROSTER_ROLES,
  TOURNAMENT_TEAM_NAME_MAX,
  TOURNAMENT_ENTRY_KINDS,
  TOURNAMENT_FEE_PAYERS,
  TOURNAMENT_FEE_RAILS,
  TOURNAMENT_FORMATS,
  TOURNAMENT_SPORTS,
  TOURNAMENT_STAFF_ROLES,
  TOURNAMENT_STATUSES,
  type GrandFinalReset,
  type MatchOutcome,
  type MatchSide,
  type RulesetStatus,
  type SwissTiebreak,
  type TeamTieSystem,
  type TournamentDivisionSeeding,
  type TournamentEntryKind,
  type TournamentFeePayer,
  type TournamentFeeRail,
  type TournamentFormat,
  type TournamentRosterRole,
  type TournamentSport,
  type TournamentStaffRole,
  type TournamentStatus,
} from '@jeiger/contracts';

/* -------------------------------------------------------------- parameters */

export class TournamentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  tournamentId!: string;
}

export class TournamentDivisionParamDto extends TournamentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  divisionId!: string;
}

export class TournamentEntryParamDto extends TournamentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entryId!: string;
}

export class TournamentStaffParamDto extends TournamentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class TournamentRulesetParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  rulesetId!: string;
}

/* ----------------------------------------------------------------- queries */

export class TournamentPageQueryDto {
  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** TASK-244i (q1365): `GET /tournaments` — the public browse. */
export class TournamentBrowseQueryDto {
  @ApiPropertyOptional({ enum: TOURNAMENT_SPORTS })
  @IsOptional()
  @IsIn(TOURNAMENT_SPORTS)
  sport?: TournamentSport;

  @ApiPropertyOptional({ example: 'US', description: 'ISO-3166-1 alpha-2.' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  region?: string;

  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description: '`true`: only tournaments whose registration is open now.',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  open?: 'true' | 'false';

  @ApiPropertyOptional({ format: 'date-time', description: 'Starts at or after.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Starts before.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The previous page’s `nextCursor`.' })
  @IsOptional()
  @IsUUID('4')
  cursor?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: TOURNAMENT_BROWSE_LIMIT_MAX })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TOURNAMENT_BROWSE_LIMIT_MAX)
  limit?: number;
}

/** TASK-244i: `GET /tournament-rulesets?sport=` — the published rulesets to pick from. */
export class TournamentPublishedRulesetQueryDto {
  @ApiPropertyOptional({ enum: TOURNAMENT_SPORTS })
  @IsOptional()
  @IsIn(TOURNAMENT_SPORTS)
  sport?: TournamentSport;
}

export class AdminTournamentListQueryDto extends TournamentPageQueryDto {
  @ApiPropertyOptional({ enum: TOURNAMENT_STATUSES })
  @IsOptional()
  @IsIn(TOURNAMENT_STATUSES)
  status?: TournamentStatus;
}

export class TournamentRulesetListQueryDto {
  @ApiPropertyOptional({ enum: TOURNAMENT_SPORTS })
  @IsOptional()
  @IsIn(TOURNAMENT_SPORTS)
  sport?: TournamentSport;

  @ApiPropertyOptional({ enum: RULESET_STATUSES })
  @IsOptional()
  @IsIn(RULESET_STATUSES)
  status?: RulesetStatus;
}

/* ------------------------------------------------------------------ admin */

export class CreateTournamentRulesetDto {
  @ApiProperty({ enum: TOURNAMENT_SPORTS })
  @IsIn(TOURNAMENT_SPORTS)
  sport!: TournamentSport;

  @ApiProperty({
    example: 'pickleball_local_rally',
    description:
      'A new key starts at version 1; an existing key of the same sport gets its next version.',
  })
  @Matches(/^[a-z0-9_]{2,64}$/u)
  key!: string;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The sport’s settings; validated by `TournamentRulesetSettingsSchema`.',
  })
  @IsObject()
  settings!: Record<string, unknown>;
}

export class UpdateTournamentRulesetDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  settings?: Record<string, unknown>;
}

/* -------------------------------------------------------------- organizer */

export class CreateTournamentDto {
  @ApiProperty({ enum: TOURNAMENT_SPORTS })
  @IsIn(TOURNAMENT_SPORTS)
  sport!: TournamentSport;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @Length(1, 120)
  title!: string;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiProperty({ example: 'US', description: 'ISO-3166-1 alpha-2.' })
  @Matches(/^[A-Z]{2}$/u)
  region!: string;

  @ApiProperty({ example: 'USD' })
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ example: 'America/New_York' })
  @IsTimeZone()
  timezone!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  endsAt!: string;

  @ApiPropertyOptional({ enum: TOURNAMENT_FEE_PAYERS, default: 'participant' })
  @IsOptional()
  @IsIn(TOURNAMENT_FEE_PAYERS)
  feePayer?: TournamentFeePayer;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A published ruleset of the sport; the newest published one when omitted.',
  })
  @IsOptional()
  @IsUUID('4')
  rulesetId?: string;
}

export class UpdateTournamentDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  title?: string;

  @ApiPropertyOptional({ maxLength: 4000, nullable: true, type: 'string' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @ApiPropertyOptional({ example: 'US' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  region?: string;

  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @Matches(/^[A-Z]{3}$/u)
  currency?: string;

  @ApiPropertyOptional({ example: 'America/New_York' })
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;

  @ApiPropertyOptional({ enum: TOURNAMENT_FEE_PAYERS })
  @IsOptional()
  @IsIn(TOURNAMENT_FEE_PAYERS)
  feePayer?: TournamentFeePayer;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  rulesetId?: string;
}

/**
 * TASK-248 (q1396): a Swiss division's rounds, what a bye scores and the
 * tie-break order (`SwissSettingsSchema`).
 */
export class TournamentSwissSettingsDto {
  @ApiProperty({ minimum: 1, maximum: SWISS_ROUNDS_MAX })
  @IsInt()
  @Min(1)
  @Max(SWISS_ROUNDS_MAX)
  rounds!: number;

  @ApiProperty({ enum: [0, 1], description: '1: a bye scores as a win; 0: it scores nothing.' })
  @IsIn([0, 1])
  byeScore!: 0 | 1;

  @ApiProperty({ enum: SWISS_TIEBREAKS, isArray: true, maxItems: SWISS_TIEBREAKS.length })
  @IsArray()
  @ArrayMaxSize(SWISS_TIEBREAKS.length)
  @ArrayUnique()
  @IsIn(SWISS_TIEBREAKS, { each: true })
  tiebreaks!: SwissTiebreak[];
}

/**
 * TASK-248a (q1420): a `rotating_partners` division's rounds and courts
 * (`RotatingSettingsSchema`); `courts: null` plays as many games as fit.
 */
export class TournamentRotatingSettingsDto {
  @ApiProperty({ minimum: 1, maximum: ROTATING_ROUNDS_MAX })
  @IsInt()
  @Min(1)
  @Max(ROTATING_ROUNDS_MAX)
  rounds!: number;

  @ApiProperty({ minimum: 1, maximum: ROTATING_COURTS_MAX, nullable: true, type: Number })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(ROTATING_COURTS_MAX)
  courts!: number | null;
}

/**
 * TASK-245b (q1440): a table tennis team division's tie — the ITTF system its
 * rubbers follow and whether it stops once a team clinches it (the default).
 */
export class TournamentTeamTieSettingsDto {
  @ApiProperty({ enum: TEAM_TIE_SYSTEM_KEYS })
  @IsIn(TEAM_TIE_SYSTEM_KEYS)
  system!: TeamTieSystem;

  @ApiPropertyOptional({
    default: true,
    description: 'ITTF §3.7.7.5: stop once a team holds a majority of the rubbers.',
  })
  @IsOptional()
  @IsBoolean()
  stopOnClinch?: boolean;
}

export class TournamentDivisionDto {
  @ApiProperty({ minLength: 1, maxLength: 80 })
  @IsString()
  @Length(1, 80)
  name!: string;

  @ApiProperty({ enum: TOURNAMENT_ENTRY_KINDS })
  @IsIn(TOURNAMENT_ENTRY_KINDS)
  entryKind!: TournamentEntryKind;

  @ApiProperty({ enum: TOURNAMENT_FORMATS })
  @IsIn(TOURNAMENT_FORMATS)
  format!: TournamentFormat;

  @ApiPropertyOptional({ minimum: 2, maximum: 32, description: '`pools_knockout` only.' })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(32)
  pools?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 8, description: '`pools_knockout` only.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8)
  qualifiersPerPool?: number;

  @ApiPropertyOptional({ default: false, description: 'A bronze match in the bracket.' })
  @IsOptional()
  @IsBoolean()
  thirdPlace?: boolean;

  @ApiPropertyOptional({
    enum: GRAND_FINAL_RESETS,
    description: '`double_elimination` only (TASK-245a, q1375); `double` when omitted.',
  })
  @IsOptional()
  @IsIn(GRAND_FINAL_RESETS)
  grandFinalReset?: GrandFinalReset;

  @ApiPropertyOptional({
    enum: TOURNAMENT_DIVISION_SEEDINGS,
    description: '`single_elimination` only (TASK-245a, q1374); `standard` when omitted.',
  })
  @IsOptional()
  @IsIn(TOURNAMENT_DIVISION_SEEDINGS)
  seeding?: TournamentDivisionSeeding;

  @ApiPropertyOptional({
    type: TournamentSwissSettingsDto,
    description: '`swiss` only, and required there (TASK-248, q1396).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TournamentSwissSettingsDto)
  swiss?: TournamentSwissSettingsDto;

  @ApiPropertyOptional({
    type: TournamentRotatingSettingsDto,
    description: '`rotating_partners` only, and required there (TASK-248a, q1420).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TournamentRotatingSettingsDto)
  rotating?: TournamentRotatingSettingsDto;

  @ApiPropertyOptional({
    type: TournamentTeamTieSettingsDto,
    description: 'A table tennis team division only, and required there (TASK-245b, q1440).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TournamentTeamTieSettingsDto)
  teamTie?: TournamentTeamTieSettingsDto;

  @ApiProperty({ minimum: 2, maximum: 1024 })
  @IsInt()
  @Min(2)
  @Max(1024)
  capacity!: number;

  @ApiPropertyOptional({
    minimum: 0,
    default: 0,
    description: 'Integer minor units. Above 0 is refused until paid entry ships (TASK-244c).',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  entryFeeMinor?: number;
}

export class UpdateTournamentDivisionDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 80 })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  name?: string;

  @ApiPropertyOptional({ enum: TOURNAMENT_ENTRY_KINDS })
  @IsOptional()
  @IsIn(TOURNAMENT_ENTRY_KINDS)
  entryKind?: TournamentEntryKind;

  @ApiPropertyOptional({ enum: TOURNAMENT_FORMATS })
  @IsOptional()
  @IsIn(TOURNAMENT_FORMATS)
  format?: TournamentFormat;

  @ApiPropertyOptional({ minimum: 2, maximum: 32, nullable: true, type: 'integer' })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(32)
  pools?: number | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 8, nullable: true, type: 'integer' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8)
  qualifiersPerPool?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  thirdPlace?: boolean;

  @ApiPropertyOptional({ enum: GRAND_FINAL_RESETS, description: '`double_elimination` only.' })
  @IsOptional()
  @IsIn(GRAND_FINAL_RESETS)
  grandFinalReset?: GrandFinalReset;

  @ApiPropertyOptional({
    enum: TOURNAMENT_DIVISION_SEEDINGS,
    description: '`single_elimination` only.',
  })
  @IsOptional()
  @IsIn(TOURNAMENT_DIVISION_SEEDINGS)
  seeding?: TournamentDivisionSeeding;

  @ApiPropertyOptional({
    type: TournamentSwissSettingsDto,
    description: '`swiss` only, and required there (TASK-248, q1396).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TournamentSwissSettingsDto)
  swiss?: TournamentSwissSettingsDto;

  @ApiPropertyOptional({
    type: TournamentRotatingSettingsDto,
    description: '`rotating_partners` only, and required there (TASK-248a, q1420).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TournamentRotatingSettingsDto)
  rotating?: TournamentRotatingSettingsDto;

  @ApiPropertyOptional({
    type: TournamentTeamTieSettingsDto,
    description: 'A table tennis team division only, and required there (TASK-245b, q1440).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TournamentTeamTieSettingsDto)
  teamTie?: TournamentTeamTieSettingsDto;

  @ApiPropertyOptional({ minimum: 2, maximum: 1024 })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(1024)
  capacity?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  entryFeeMinor?: number;
}

export class TournamentCancelDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class TournamentSeedDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
    nullable: true,
    description: 'The manual seed, or `null` to draw this entry in registration order.',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== null)
  @IsInt()
  @Min(1)
  @Max(1024)
  seed!: number | null;
}

export class TournamentStaffDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({ enum: TOURNAMENT_STAFF_ROLES })
  @IsIn(TOURNAMENT_STAFF_ROLES)
  role!: TournamentStaffRole;
}

/* ------------------------------------------------------------ participant */

export class TournamentRegisterDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A doubles division’s partner, by account; they accept the invitation.',
  })
  @IsOptional()
  @IsUUID('4')
  partnerUserId?: string;

  @ApiPropertyOptional({
    maxLength: TOURNAMENT_PARTNER_EMAIL_MAX,
    description:
      'TASK-244i: a doubles partner by address instead of account — emailed a single-use ' +
      'link to claim the place. Not with `partnerUserId`.',
  })
  @IsOptional()
  @IsEmail()
  @MaxLength(TOURNAMENT_PARTNER_EMAIL_MAX)
  partnerEmail?: string;

  @ApiPropertyOptional({
    enum: TOURNAMENT_FEE_RAILS,
    description:
      'TASK-244c: how a paid division’s entry is paid — one of the region’s ' +
      '`tournament.payment_rails`; card when offered and omitted.',
  })
  @IsOptional()
  @IsIn(TOURNAMENT_FEE_RAILS)
  paymentRail?: TournamentFeeRail;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: TOURNAMENT_TEAM_NAME_MAX,
    description:
      'TASK-246: a team division’s entry names its team (required there, refused elsewhere).',
  })
  @IsOptional()
  @IsString()
  @Length(1, TOURNAMENT_TEAM_NAME_MAX)
  @Matches(/\S/u, { message: 'teamName must not be blank' })
  teamName?: string;
}

/** TASK-246 (q1383): one player or coach invited onto a team's roster, by account. */
export class TournamentRosterAddDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({ enum: TOURNAMENT_ROSTER_ROLES })
  @IsIn(TOURNAMENT_ROSTER_ROLES)
  role!: TournamentRosterRole;
}

/** TASK-246: one roster member of an entry. */
export class TournamentRosterMemberParamDto extends TournamentEntryParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

/**
 * TASK-246 (q1384): the courts that share one floor, as groups of court labels.
 * The shape is checked here; the labels by `TournamentCourtGroupsSchema` in the service.
 */
export class TournamentCourtGroupsDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'string' } },
    maxItems: TOURNAMENT_COURT_GROUPS_MAX,
  })
  @IsArray()
  @ArrayMaxSize(TOURNAMENT_COURT_GROUPS_MAX)
  @IsArray({ each: true })
  courtGroups!: string[][];
}

/** TASK-244c: the parameters of one share of an entry. */
export class TournamentPaymentParamDto extends TournamentEntryParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  paymentId!: string;
}

/** TASK-244c: a director's note on offline money — a receipt, a GCash reference. */
export class TournamentOfflinePaymentDto {
  @ApiProperty({
    minLength: 1,
    maxLength: 500,
    description: 'Required: what proves the money moved (receipt number, transfer reference).',
  })
  @IsString()
  @Length(1, 500)
  @Matches(/\S/u, { message: 'reference must not be blank' })
  reference!: string;
}

/**
 * TASK-244h (q1362): which share a card checkout pays. Omitted, the caller's
 * own; the entry's captain may name a partner's unpaid share.
 */
export class TournamentCheckoutDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The share to pay: omitted for your own; the captain may name a partner’s unpaid share.',
  })
  @IsOptional()
  @IsUUID('4')
  paymentId?: string;
}

/** TASK-244h: one of an organizer's offline-fee bills. */
export class TournamentFeeBillParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  billId!: string;
}

/** TASK-244h: why an administrator waives a fee bill (audited). */
export class TournamentFeeBillWaiveDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @Length(1, 500)
  @Matches(/\S/u, { message: 'reason must not be blank' })
  reason!: string;
}

/** PRD §12 q1371: a Super Admin cancels somebody else's tournament, with a reason. */
export class TournamentAdminCancelDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @Length(1, 500)
  @Matches(/\S/u, { message: 'reason must not be blank' })
  reason!: string;
}

/** TASK-244i (q1366): the token an emailed partner invitation carried. */
export class TournamentClaimDto {
  @ApiProperty({ minLength: 20, maxLength: 200 })
  @IsString()
  @Length(20, 200)
  @Matches(/^[A-Za-z0-9_-]+$/u, { message: 'token must be a base64url string' })
  token!: string;
}

/* ------------------------------------------------- TASK-244d: scoring, courts */

/** TASK-244d: one match of a tournament. */
export class TournamentMatchParamDto extends TournamentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  matchId!: string;
}

/** TASK-244d: one game's score, side A and side B (TASK-246: up to `GAME_SCORE_MAX`, q1382). */
export class TournamentGameScoreDto {
  @ApiProperty({ minimum: 0, maximum: GAME_SCORE_MAX })
  @IsInt()
  @Min(0)
  @Max(GAME_SCORE_MAX)
  a!: number;

  @ApiProperty({ minimum: 0, maximum: GAME_SCORE_MAX })
  @IsInt()
  @Min(0)
  @Max(GAME_SCORE_MAX)
  b!: number;
}

/**
 * TASK-244d (`TRN-7`): a reported score. The server validates it against the
 * tournament's frozen ruleset; `winner` is required when the match was not
 * played to its end (forfeit, retired, walkover) and derived otherwise.
 */
export class TournamentMatchReportDto {
  @ApiProperty({ enum: MATCH_OUTCOMES })
  @IsIn(MATCH_OUTCOMES)
  outcome!: MatchOutcome;

  @ApiProperty({ type: [TournamentGameScoreDto], maxItems: 7 })
  @IsArray()
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => TournamentGameScoreDto)
  games!: TournamentGameScoreDto[];

  @ApiPropertyOptional({ enum: ['a', 'b'], nullable: true })
  @IsOptional()
  @IsIn(['a', 'b'])
  winner?: MatchSide | null;
}

/**
 * TASK-245b (q1441): one rubber of a table tennis team tie — its index in the
 * division's system (the next one to play) and its score, read like a match.
 */
export class TournamentTieRubberDto extends TournamentMatchReportDto {
  @ApiProperty({ minimum: 0, maximum: TEAM_TIE_RUBBERS_MAX - 1 })
  @IsInt()
  @Min(0)
  @Max(TEAM_TIE_RUBBERS_MAX - 1)
  rubber!: number;
}

/** TASK-244d: a director's ruling or correction — a score and the reason for it. */
export class TournamentMatchRulingDto extends TournamentMatchReportDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @Length(1, 500)
  @Matches(/\S/u, { message: 'reason must not be blank' })
  reason!: string;
}

/** TASK-244d: why a side disputes a score, or why a director decided a held correction. */
export class TournamentMatchReasonDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @Length(1, 500)
  @Matches(/\S/u, { message: 'reason must not be blank' })
  reason!: string;
}

/** TASK-244d (`TRN-6`): a match's court and start; `null` clears either. */
export class TournamentMatchScheduleDto {
  @ApiProperty({ nullable: true, minLength: 1, maxLength: TOURNAMENT_COURT_LABEL_MAX })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Length(1, TOURNAMENT_COURT_LABEL_MAX)
  @Matches(/\S/u, { message: 'courtLabel must not be blank' })
  courtLabel!: string | null;

  @ApiProperty({ nullable: true, format: 'date-time' })
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  scheduledAt!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: 'uuid',
    description:
      'TASK-246 (q1385): the entry assigned to work (referee) the match; `null` clears it, ' +
      'absent keeps it.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID('4')
  workEntryId?: string | null;
}

/** TASK-244d: one item of a schedule batch. */
export class TournamentScheduleItemDto extends TournamentMatchScheduleDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  matchId!: string;
}

/** TASK-244d: many matches' courts and starts, checked and written together. */
export class TournamentScheduleBatchDto {
  @ApiProperty({ type: [TournamentScheduleItemDto], maxItems: TOURNAMENT_SCHEDULE_BATCH_MAX })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TOURNAMENT_SCHEDULE_BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => TournamentScheduleItemDto)
  items!: TournamentScheduleItemDto[];
}
