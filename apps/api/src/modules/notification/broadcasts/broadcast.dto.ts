/**
 * The wire shapes of P88a's broadcast routes. The rules live in
 * `@jeiger/contracts` (`broadcasts.ts`); these are the class-validator halves
 * the global `ValidationPipe` enforces and the classes Swagger documents.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BROADCAST_AUDIENCE_KINDS,
  BROADCAST_BODY_HARD_MAX,
  BROADCAST_CUSTOM_MAX,
  BROADCAST_STATUSES,
  BROADCAST_SUBJECT_TYPES,
  BROADCAST_TITLE_HARD_MAX,
  type BroadcastAudienceKind,
  type BroadcastStatus,
  type BroadcastSubjectType,
} from '@jeiger/contracts';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class BroadcastIdParamDto {
  @IsUUID('4')
  id!: string;
}

/** The subject a list, a preview or an export is about. */
export class BroadcastSubjectQueryDto {
  @ApiProperty({ enum: BROADCAST_SUBJECT_TYPES })
  @IsIn(BROADCAST_SUBJECT_TYPES)
  subjectType!: BroadcastSubjectType;

  @ApiProperty()
  @IsUUID('4')
  subjectId!: string;
}

export class BroadcastAudienceQueryDto extends BroadcastSubjectQueryDto {
  @ApiProperty({ enum: BROADCAST_AUDIENCE_KINDS })
  @IsIn(BROADCAST_AUDIENCE_KINDS)
  audience!: BroadcastAudienceKind;
}

export class BroadcastAudienceDto {
  @ApiProperty({ enum: BROADCAST_AUDIENCE_KINDS })
  @IsIn(BROADCAST_AUDIENCE_KINDS)
  kind!: BroadcastAudienceKind;

  @ApiPropertyOptional({
    type: [String],
    maxItems: BROADCAST_CUSTOM_MAX,
    description: 'For `custom` only: the people picked, each of whom must be in the audience.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BROADCAST_CUSTOM_MAX)
  @IsUUID('4', { each: true })
  userIds?: string[];

  @ApiPropertyOptional({
    description: 'For `segment` only (P100e): the saved segment of this group or network.',
  })
  @IsOptional()
  @IsUUID('4')
  segmentId?: string;
}

export class SendBroadcastDto extends BroadcastSubjectQueryDto {
  @ApiProperty({ type: BroadcastAudienceDto })
  @ValidateNested()
  @Type(() => BroadcastAudienceDto)
  audience!: BroadcastAudienceDto;

  @ApiProperty({ description: 'At most `broadcast.title_max_length`.' })
  @IsString()
  @MaxLength(BROADCAST_TITLE_HARD_MAX)
  title!: string;

  @ApiProperty({ description: 'At most `broadcast.body_max_length`.' })
  @IsString()
  @MaxLength(BROADCAST_BODY_HARD_MAX)
  body!: string;
}

export class BroadcastAudiencePreviewResponse {
  @ApiProperty({ enum: BROADCAST_SUBJECT_TYPES }) subjectType!: BroadcastSubjectType;
  @ApiProperty() subjectId!: string;
  @ApiProperty({ enum: BROADCAST_AUDIENCE_KINDS }) audience!: BroadcastAudienceKind;
  @ApiProperty({ description: 'How many people it would reach now.' }) count!: number;
}

export class BroadcastWindowLimitResponse {
  @ApiProperty({ description: 'At most this many broadcasts…' }) max!: number;
  @ApiProperty({ description: '…in any window of this many hours.' }) windowHours!: number;
}

export class BroadcastRulesResponse {
  @ApiProperty({ description: 'Whether `organizer_broadcasts` is on for this caller.' })
  open!: boolean;
  @ApiProperty({ description: '`broadcast.title_max_length`.' }) titleMaxLength!: number;
  @ApiProperty({ description: '`broadcast.body_max_length`.' }) bodyMaxLength!: number;
  @ApiProperty({ type: BroadcastWindowLimitResponse, description: '`broadcast.subject_limit`.' })
  subjectLimit!: BroadcastWindowLimitResponse;
  @ApiProperty({ type: BroadcastWindowLimitResponse, description: '`broadcast.sender_limit`.' })
  senderLimit!: BroadcastWindowLimitResponse;
}

export class BroadcastTrackingResponse {
  @ApiProperty({ description: 'The audience size when it was sent.' }) targeted!: number;
  @ApiProperty({ description: 'People a notification was triggered for.' }) notified!: number;
  @ApiProperty({ description: 'In-app copies delivered.' }) inboxDelivered!: number;
  @ApiProperty({ description: 'In-app copies read.' }) inboxRead!: number;
  @ApiProperty({ description: 'People who opened the broadcast page.' }) opened!: number;
}

export class BroadcastResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: BROADCAST_SUBJECT_TYPES }) subjectType!: BroadcastSubjectType;
  @ApiProperty() subjectId!: string;
  @ApiProperty() senderUserId!: string;
  @ApiProperty({ enum: BROADCAST_AUDIENCE_KINDS }) audience!: BroadcastAudienceKind;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: BROADCAST_STATUSES }) status!: BroadcastStatus;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ nullable: true, type: String }) completedAt!: string | null;
  @ApiProperty({ type: BroadcastTrackingResponse }) tracking!: BroadcastTrackingResponse;
}

export class BroadcastListResponse {
  @ApiProperty({ type: [BroadcastResponse] }) items!: BroadcastResponse[];
}

export class ReceivedBroadcastResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: BROADCAST_SUBJECT_TYPES }) subjectType!: BroadcastSubjectType;
  @ApiProperty() subjectId!: string;
  @ApiProperty() subjectName!: string;
  @ApiProperty() senderName!: string;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty() sentAt!: string;
}
