/**
 * Request and response shapes for conversations, messages and the business
 * inbox (`SOC-1`, `INB-1`).
 *
 * The message-length ceiling here is the *schema* one from
 * `@jeiger/contracts` (20 000 characters — what a malformed request meets
 * first), not `messaging.max_message_length`, which is an administrator's rule
 * checked in the service. A DTO that hard-coded the configured number would
 * need a deploy to change it.
 *
 * `senderId` appears in no request DTO: it is the authenticated principal,
 * always.
 */

import {
  ASSIGNABLE_BUSINESS_THREAD_STATUSES,
  BUSINESS_THREAD_STATUSES,
  CONVERSATION_KINDS,
  CONVERSATION_PARTICIPANT_ROLES,
  CREATABLE_CONVERSATION_KINDS,
  INBOX_SUBJECT_FILTERS,
  MESSAGE_KINDS,
  type BusinessThreadStatus,
  type ConversationKind,
  type ConversationParticipantRole,
  type CreatableConversationKind,
  type InboxSubjectFilter,
  type MessageKind,
  type MessagePayload,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  Matches,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';

export class ConversationIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  conversationId!: string;
}

export class MessageParamDto extends ConversationIdParamDto {
  @ApiProperty({ format: 'uuid', description: 'A Cassandra timeuuid, rendered as a uuid.' })
  @IsUUID()
  messageId!: string;
}

export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

export class BusinessThreadParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  conversationId!: string;
}

export class CreateConversationDto {
  @ApiProperty({
    enum: CREATABLE_CONVERSATION_KINDS,
    description:
      '`match` and `event` are catalogued but not creatable here — they belong to the dating and event modules, which attach rules a conversation opened from this route would not have.',
  })
  @IsIn(CREATABLE_CONVERSATION_KINDS)
  kind!: CreatableConversationKind;

  @ApiProperty({ type: [String], format: 'uuid', maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  participantIds!: string[];

  @ApiPropertyOptional({ format: 'uuid', description: 'Required for a `user_business` thread.' })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string;

  @ApiPropertyOptional({
    maxLength: 20_000,
    description: 'The first message, so opening and saying something is one request.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 20_000)
  body?: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid', maxItems: 20 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  attachmentIds?: string[];
}

export class SendMessageDto {
  @ApiPropertyOptional({ maxLength: 20_000 })
  @IsOptional()
  @IsString()
  @Length(1, 20_000)
  body?: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid', maxItems: 20 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  attachmentIds?: string[];

  @ApiPropertyOptional({
    minLength: 8,
    maxLength: 64,
    description:
      "The client's own dedupe token, scoped to the conversation. A retry after a timeout returns the first message rather than posting twice.",
  })
  @IsOptional()
  @IsString()
  @Length(8, 64)
  clientToken?: string;

  @ApiPropertyOptional({
    description:
      'P71 · a chat extra: `{ type: "gif", gifId }`, `{ type: "voice", mediaId }` or ' +
      '`{ type: "question", key | text, locale? }`. Ids and keys only — the server resolves ' +
      'every URL and wording. Parsed against `SendMessageExtraSchema` in the controller.',
    type: Object,
  })
  @IsOptional()
  @IsObject()
  extra?: unknown;

  @ApiPropertyOptional({
    description:
      'Review Before You Send: the sender saw the `review_warn` prompt and sends anyway. ' +
      'Answers a warning only, never `review_require_edit` or `review_block`.',
  })
  @IsOptional()
  @IsBoolean()
  reviewAcknowledged?: boolean;
}

export class GifSearchQueryDto {
  @ApiProperty({
    minLength: 1,
    maxLength: 50,
    description: 'The provider limits a query to 50 characters.',
  })
  @IsString()
  @Length(1, 50)
  q!: string;

  @ApiPropertyOptional({ description: 'A BCP-47 tag; its language is passed to the provider.' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u)
  locale?: string;
}

export class QuestionGameQueryDto {
  @ApiPropertyOptional({ description: 'A BCP-47 tag; the platform default when absent.' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u)
  locale?: string;
}

export class AddParticipantsDto {
  @ApiProperty({ type: [String], format: 'uuid', maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  userIds!: string[];
}

export class MarkReadDto {
  @ApiPropertyOptional({ description: 'Defaults to now. The cursor only ever moves forward.' })
  @IsOptional()
  @IsISO8601()
  readAt?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  messageId?: string;
}

export class ArchiveDto {
  @ApiProperty()
  @IsBoolean()
  archived!: boolean;
}

export class MuteDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'When the mute lapses. `null` unmutes; a far-future value is "mute forever".',
  })
  @IsOptional()
  @IsISO8601()
  until?: string | null;
}

export class InboxQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Keyset cursor: the `lastMessageAt` of the last row seen.' })
  @IsOptional()
  @IsISO8601()
  before?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  includeArchived?: boolean;
}

export class MessagePageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Read strictly older than this instant.' })
  @IsOptional()
  @IsISO8601()
  before?: string;
}

export class BusinessInboxQueryDto {
  @ApiPropertyOptional({ enum: BUSINESS_THREAD_STATUSES })
  @IsOptional()
  @IsIn(BUSINESS_THREAD_STATUSES)
  status?: BusinessThreadStatus;

  @ApiPropertyOptional({
    enum: INBOX_SUBJECT_FILTERS,
    description:
      'What the thread is about. `none` selects threads with no subject — a customer’s own message.',
  })
  @IsOptional()
  @IsIn(INBOX_SUBJECT_FILTERS)
  subjectType?: InboxSubjectFilter;

  @ApiPropertyOptional({
    maxLength: 200,
    description:
      'Full-text over the thread title and the AI lead summary. Message bodies are in Cassandra and are not searched here.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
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

export class SetThreadStatusDto {
  @ApiProperty({
    enum: ASSIGNABLE_BUSINESS_THREAD_STATUSES,
    description: '`replied` is set by the platform when the business answers, never by hand.',
  })
  @IsIn(ASSIGNABLE_BUSINESS_THREAD_STATUSES)
  status!: BusinessThreadStatus;
}

/*
 * ---------------------------------------------------------------------------
 * Responses
 * ---------------------------------------------------------------------------
 */

export class MessageResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) conversationId!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) senderId!: string | null;
  @ApiProperty({ enum: MESSAGE_KINDS }) kind!: MessageKind;
  @ApiProperty() body!: string;
  @ApiProperty({ type: [String], format: 'uuid' }) attachmentIds!: string[];
  @ApiProperty() sentAt!: string;
  @ApiProperty({ nullable: true, type: String }) editedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) deletedAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: Object,
    description:
      'P71 · a chat extra’s structured half (`MessagePayloadSchema`), keyed by `type` = the kind; ' +
      '`null` for text, media and system lines.',
  })
  payload!: MessagePayload | null;
}

export class MessageListResponse {
  @ApiProperty({ type: [MessageResponse] }) items!: MessageResponse[];
}

export class ParticipantResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ enum: CONVERSATION_PARTICIPANT_ROLES }) role!: ConversationParticipantRole;
  @ApiProperty({ nullable: true, type: String }) lastReadAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) archivedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) mutedUntil!: string | null;
  @ApiProperty({ nullable: true, type: String }) leftAt!: string | null;
}

export class ConversationResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: CONVERSATION_KINDS }) kind!: ConversationKind;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) businessId!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'What the thread is about. P44: `venue_booking` (render Accept / Decline / Propose time ' +
      'against `subjectId`) or `theme_notice`.',
  })
  subjectType!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) subjectId!: string | null;
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ enum: BUSINESS_THREAD_STATUSES, nullable: true, type: String })
  status!: BusinessThreadStatus | null;
  @ApiProperty({ nullable: true, type: String }) aiSummary!: string | null;
  @ApiProperty({ nullable: true, type: String }) lastMessageAt!: string | null;
  @ApiProperty() messageCount!: number;
  @ApiProperty() unreadCount!: number;
  @ApiProperty({ type: [ParticipantResponse] }) participants!: ParticipantResponse[];
}

export class ConversationListResponse {
  @ApiProperty({ type: [ConversationResponse] }) items!: ConversationResponse[];
}

export class BusinessInboxResponse {
  @ApiProperty({ type: [ConversationResponse] }) items!: ConversationResponse[];
  @ApiProperty() total!: number;
}

/* P71 · `SOC-2`: the composer's two reads. */

export class GifResponse {
  @ApiProperty({ enum: ['giphy'] }) provider!: 'giphy';
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ description: 'The animated image (https), resolved by the server.' }) url!: string;
  @ApiProperty({ nullable: true, type: String }) mp4Url!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'A still, for reduced motion.' })
  stillUrl!: string | null;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
}

export class GifSearchResponse {
  @ApiProperty({ type: [GifResponse] }) items!: GifResponse[];
  @ApiProperty({ enum: ['none', 'giphy'] }) provider!: 'none' | 'giphy';
}

export class QuestionGameItemResponse {
  @ApiProperty({ description: 'Send it with `extra: { type: "question", key }`.' }) key!: string;
  @ApiProperty() text!: string;
}

export class QuestionGameResponse {
  @ApiProperty({ type: [QuestionGameItemResponse] }) items!: QuestionGameItemResponse[];
}
