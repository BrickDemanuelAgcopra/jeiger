/**
 * Request and response shapes for `/me/account/*`, `/me/activity`,
 * `/auth/account/restore`, `/auth/recovery/request` and `/admin/data-requests`
 * (`AUTH-6`, `AUTH-8`).
 *
 * Same arrangement as the other DTO files in this folder: `class-validator` at
 * the Nest boundary, bounds mirroring `@jeiger/contracts`' `account-data.ts`,
 * and response classes so `@nestjs/swagger` has something to generate from.
 *
 * Three things are deliberately **not** here, because they are never rendered:
 * the export's `objectKey`, its `downloadTokenHash`, and the `subjectEncrypted`
 * of a recovery request. The first two are a bearer capability for somebody's
 * whole account and the third is an address; a DTO that could carry them is a
 * DTO somebody eventually returns.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  DATA_REQUEST_KINDS,
  DATA_REQUEST_STATUSES,
  MAX_PAGE_SIZE,
  type DataRequestKind,
  type DataRequestStatus,
} from '@jeiger/contracts';

/** ITU-T E.164, as in `phone.dto.ts`. */
const E164 = /^\+[1-9]\d{1,14}$/u;

/*
 * ---------------------------------------------------------------------------
 * Deletion, restore, erasure — `AUTH-6`
 * ---------------------------------------------------------------------------
 */

/**
 * `DELETE /me/account`.
 *
 * The password is optional in the schema and demanded by the service only where
 * the account has one — a social-only account (P11) has nothing to re-enter, and
 * a required field it cannot fill would make deletion impossible for it.
 */
export class DeleteAccountDto {
  @ApiPropertyOptional({ description: 'Re-entered. Required when the account has a password.' })
  @IsOptional()
  @IsString()
  @Length(1, 256)
  password?: string;

  @ApiPropertyOptional({ description: 'Free text, for the operator. Never rendered publicly.' })
  @IsOptional()
  @IsString()
  @Length(0, 1_000)
  reason?: string;
}

/**
 * `POST /me/account/email` — ask to move to a new address (`AUTH-3`).
 *
 * The password is optional here for the same reason it is on `DeleteAccountDto`
 * and demanded by the service on the same condition: an account that has one
 * must re-enter it, and a social-only account has nothing to re-enter.
 */
export class EmailChangeRequestDto {
  @ApiProperty({ description: 'The address to move to. Nothing changes until it is confirmed.' })
  @IsEmail()
  @Length(3, 320)
  email!: string;

  @ApiPropertyOptional({ description: 'Re-entered. Required when the account has a password.' })
  @IsOptional()
  @IsString()
  @Length(1, 256)
  password?: string;
}

export class EmailChangeStartedDto {
  @ApiProperty({ description: 'When the confirmation link stops working.' })
  expiresAt!: string;
}

/** `POST /auth/email/confirm` — the token from the link, and nothing else. */
export class EmailChangeConfirmDto {
  @ApiProperty({ description: 'From the emailed link. Single-use.' })
  @IsString()
  @Length(20, 500)
  token!: string;
}

export class EmailChangeConfirmedDto {
  @ApiProperty({ description: 'The address the account now signs in with.' })
  email!: string;
  @ApiProperty() changedAt!: string;
  @ApiProperty({ description: 'Every session ends, including the one that asked.' })
  sessionsRevoked!: number;
}

export class AccountDeletionDto {
  @ApiProperty() deletedAt!: string;
  @ApiProperty({ description: 'After this instant nobody, support included, can restore it.' })
  restoreUntil!: string;
  @ApiProperty() sessionsRevoked!: number;
}

/** `POST /auth/account/restore` — the token from the deletion email. */
export class RestoreAccountDto {
  @ApiProperty()
  @IsString()
  @Length(20, 500)
  token!: string;
}

export class AccountRestoredDto {
  @ApiProperty() restored!: true;
}

export class ErasureRequestedDto {
  @ApiProperty({ description: 'Quote this to support.' }) requestId!: string;
}

/*
 * ---------------------------------------------------------------------------
 * Data requests — `AUTH-6`
 * ---------------------------------------------------------------------------
 */

export class DataRequestDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: DATA_REQUEST_KINDS }) kind!: DataRequestKind;
  @ApiProperty({ enum: DATA_REQUEST_STATUSES }) status!: DataRequestStatus;
  @ApiProperty() requestedAt!: string;
  @ApiProperty({ nullable: true }) completedAt!: string | null;
  @ApiProperty({ nullable: true }) downloadExpiresAt!: string | null;
  @ApiProperty({ nullable: true }) sizeBytes!: number | null;
}

export class DataRequestListDto {
  @ApiProperty({ type: [DataRequestDto] }) requests!: DataRequestDto[];
}

/** What redeeming a download token answers with: a short-lived signed URL. */
export class DownloadGrantDto {
  @ApiProperty({ description: 'Valid for five minutes. Fetch it, do not store it.' })
  url!: string;

  @ApiProperty({ description: 'When the *request* stops being downloadable at all.' })
  expiresAt!: string;
}

/**
 * `POST /auth/recovery/request` — feature map §1, "Account recovery via support".
 *
 * Either identifier, and the pair is checked in the handler rather than by a
 * decorator: `class-validator` has no cross-field rule that produces a message
 * a person can act on, and "give us the address or the number you used" is the
 * whole of the requirement.
 */
export class AccountRecoveryDto {
  @ApiPropertyOptional({ maxLength: 320 })
  @IsOptional()
  @IsEmail()
  @Length(1, 320)
  email?: string;

  @ApiPropertyOptional({ example: '+14155550123' })
  @IsOptional()
  @IsString()
  @Matches(E164, { message: 'Expected an E.164 phone number, for example +14155550123' })
  phone?: string;

  @ApiProperty({ description: 'What happened, in their words. Reaches an operator.' })
  @IsString()
  @Length(1, 2_000)
  note!: string;

  @ApiPropertyOptional({ maxLength: 4_096 })
  @IsOptional()
  @IsString()
  @Length(1, 4_096)
  captchaToken?: string;
}

/*
 * ---------------------------------------------------------------------------
 * Activity trail — `AUTH-8`
 * ---------------------------------------------------------------------------
 */

export class ActivityLocationDto {
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ nullable: true }) region!: string | null;
  @ApiProperty({ nullable: true }) city!: string | null;
}

export class ActivityEventDto {
  @ApiProperty() id!: string;
  @ApiProperty() at!: string;
  @ApiProperty() action!: string;
  @ApiProperty({ enum: ['success', 'failure'] }) outcome!: 'success' | 'failure';
  @ApiProperty({ nullable: true }) platform!: string | null;
  @ApiProperty({ nullable: true }) device!: string | null;

  @ApiProperty({
    type: ActivityLocationDto,
    nullable: true,
    description: 'Null wherever no lawful basis was established. See lawfulBasis.',
  })
  location!: ActivityLocationDto | null;

  @ApiProperty({
    description:
      'Whether an approximate location could lawfully be recorded for this action. False ' +
      'means none was recorded — a decision, not a gap.',
  })
  lawfulBasis!: boolean;
}

export class ActivityPageDto {
  @ApiProperty({ type: [ActivityEventDto] }) items!: ActivityEventDto[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

/** `GET /me/activity?limit=&cursor=`. */
export class ActivityQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ description: 'Opaque. Echo back what the last page returned.' })
  @IsOptional()
  @IsString()
  @Length(1, 4_096)
  cursor?: string;
}

/*
 * ---------------------------------------------------------------------------
 * The admin queue — feature map §1, §38
 * ---------------------------------------------------------------------------
 */

export class AdminDataRequestDto extends DataRequestDto {
  @ApiProperty({ nullable: true, description: 'Null for a recovery request with no match yet.' })
  userId!: string | null;

  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ nullable: true }) handledBy!: string | null;
}

export class AdminDataRequestPageDto {
  @ApiProperty({ type: [AdminDataRequestDto] }) items!: AdminDataRequestDto[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

/** `GET /admin/data-requests?kind=&status=&limit=&cursor=`. */
export class AdminDataRequestQueryDto {
  @ApiPropertyOptional({ enum: DATA_REQUEST_KINDS })
  @IsOptional()
  @IsIn(DATA_REQUEST_KINDS)
  kind?: DataRequestKind;

  @ApiPropertyOptional({ enum: DATA_REQUEST_STATUSES })
  @IsOptional()
  @IsIn(DATA_REQUEST_STATUSES)
  status?: DataRequestStatus;

  @ApiPropertyOptional({ description: 'Search by the address or number a request named.' })
  @IsOptional()
  @IsString()
  @Length(1, 320)
  identifier?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 4_096)
  cursor?: string;
}

/**
 * `PATCH /admin/data-requests/:id` — closing one.
 *
 * The note is **mandatory**, unlike the one on a deletion: this row is what an
 * auditor reads six months later, and "rejected" with no reason beside it is
 * a decision nobody can review. It is written to `admin_audit` with the change.
 */
export class DataRequestDecisionDto {
  @ApiProperty({ enum: ['completed', 'rejected'] })
  @IsIn(['completed', 'rejected'])
  status!: 'completed' | 'rejected';

  @ApiProperty({ description: 'Why. Audited.' })
  @IsString()
  @Length(1, 2_000)
  note!: string;
}

/*
 * ---------------------------------------------------------------------------
 * Country hints — TASK-133, PRD §12 q1236
 * ---------------------------------------------------------------------------
 */

/** `GET /me/country-hints`: two alpha-2 codes, never the number. */
export class MyCountryHintsDto {
  @ApiProperty({ nullable: true, example: 'PH', description: 'The account’s own `country`.' })
  country!: string | null;

  @ApiProperty({
    nullable: true,
    example: 'PH',
    description: 'The country of the account’s own phone number, when it has one in a country.',
  })
  phoneCountry!: string | null;
}
