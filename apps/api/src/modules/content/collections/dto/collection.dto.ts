/**
 * Request and response shapes for the collections surface (`COL-1`).
 *
 * Three things are absent from every request DTO here and each absence is a
 * decision:
 *
 * - **`kind`.** Every collection a person creates is `custom`; the two defaults
 *   are the platform's, and a payload that could claim `wishlist` would produce
 *   a second one `COL-2` could not choose between.
 * - **`shareSlug`.** The server mints it. A client-chosen slug is a guessable
 *   one, which would make `unlisted` mean nothing.
 * - **`ownerId`.** It is the authenticated principal, always.
 *
 * The length bounds are the *schema* ceilings from `@jeiger/contracts`, not the
 * configured limits: `collection.name_max_length` is an administrator's rule
 * and is checked in the service, where a config read is possible. A DTO that
 * hard-coded the configured number would need a deploy to change it.
 */

import {
  COLLECTION_DESCRIPTION_CEILING,
  COLLECTION_EDITORIAL_KINDS,
  COLLECTION_ENTITY_TYPES,
  COLLECTION_INVITE_STATUSES,
  COLLECTION_KINDS,
  COLLECTION_NAME_CEILING,
  COLLECTION_NOTE_CEILING,
  COLLECTION_RELATIONS,
  COLLECTION_VISIBILITIES,
  type CollectionEditorialKind,
  type CollectionEntityType,
  type CollectionInviteStatus,
  type CollectionKind,
  type CollectionRelation,
  type CollectionVisibility,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
} from 'class-validator';

/** A `report_reasons` catalogue key, matched here as well as in zod. */
const REASON_PATTERN = /^[a-z0-9][a-z0-9_-]*$/u;

export class CollectionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  collectionId!: string;
}

export class CollectionItemParamDto extends CollectionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  itemId!: string;
}

export class CollectionCollaboratorParamDto extends CollectionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class ShareSlugParamDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  @Matches(/^[a-z0-9]+$/u)
  shareSlug!: string;
}

export class CreateCollectionDto {
  @ApiProperty({ maxLength: COLLECTION_NAME_CEILING })
  @IsString()
  @Length(1, COLLECTION_NAME_CEILING)
  name!: string;

  @ApiPropertyOptional({ maxLength: COLLECTION_DESCRIPTION_CEILING })
  @IsOptional()
  @IsString()
  @Length(0, COLLECTION_DESCRIPTION_CEILING)
  description?: string;

  @ApiPropertyOptional({ enum: COLLECTION_VISIBILITIES })
  @IsOptional()
  @IsIn(COLLECTION_VISIBILITIES)
  visibility?: CollectionVisibility;
}

export class UpdateCollectionDto {
  @ApiPropertyOptional({ maxLength: COLLECTION_NAME_CEILING })
  @IsOptional()
  @IsString()
  @Length(1, COLLECTION_NAME_CEILING)
  name?: string;

  @ApiPropertyOptional({ maxLength: COLLECTION_DESCRIPTION_CEILING })
  @IsOptional()
  @IsString()
  @Length(0, COLLECTION_DESCRIPTION_CEILING)
  description?: string;

  @ApiPropertyOptional({ enum: COLLECTION_VISIBILITIES })
  @IsOptional()
  @IsIn(COLLECTION_VISIBILITIES)
  visibility?: CollectionVisibility;
}

export class AddCollectionItemDto {
  @ApiProperty({ enum: COLLECTION_ENTITY_TYPES })
  @IsIn(COLLECTION_ENTITY_TYPES)
  entityType!: CollectionEntityType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entityId!: string;

  @ApiPropertyOptional({ maxLength: COLLECTION_NOTE_CEILING })
  @IsOptional()
  @IsString()
  @Length(0, COLLECTION_NOTE_CEILING)
  note?: string;
}

export class UpdateCollectionItemDto {
  @ApiPropertyOptional({ maxLength: COLLECTION_NOTE_CEILING })
  @IsOptional()
  @IsString()
  @Length(0, COLLECTION_NOTE_CEILING)
  note?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class InviteCollaboratorDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class RespondToInviteDto {
  @ApiProperty({ description: 'True accepts the invitation, false declines it.' })
  @IsBoolean()
  accept!: boolean;
}

export class ReportCollectionDto {
  @ApiProperty({
    maxLength: 100,
    description:
      'A report_reasons catalogue key. The vocabulary is a Super Admin decision (feature map §35) and is not fixed here.',
  })
  @IsString()
  @Length(1, 100)
  @Matches(REASON_PATTERN)
  reason!: string;

  @ApiPropertyOptional({ maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @Length(0, 2_000)
  detail?: string;
}

export class EntityRefQueryDto {
  @ApiProperty({ enum: COLLECTION_ENTITY_TYPES })
  @IsIn(COLLECTION_ENTITY_TYPES)
  entityType!: CollectionEntityType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entityId!: string;
}

/** The public editorial browse. `kind` defaults to `featured`. */
export class EditorialQueryDto {
  @ApiPropertyOptional({ enum: COLLECTION_EDITORIAL_KINDS })
  @IsOptional()
  @IsIn(COLLECTION_EDITORIAL_KINDS)
  kind?: CollectionEditorialKind;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Slots for this place, plus the global ones.',
  })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;
}

/* --------------------------------------------------------------- admin DTOs */

export class CreateEditorialSlotDto {
  @ApiProperty({ enum: COLLECTION_EDITORIAL_KINDS })
  @IsIn(COLLECTION_EDITORIAL_KINDS)
  kind!: CollectionEditorialKind;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  collectionId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Required for a `city` slot; null is global.',
  })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;

  @ApiProperty({
    maxLength: 500,
    description:
      'Why it was pinned. An editorial decision with no reason is one nobody can review.',
  })
  @IsString()
  @Length(1, 500)
  reason!: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;
}

export class EditorialSlotIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  slotId!: string;
}

export class EditorialSlotQueryDto {
  @ApiPropertyOptional({ enum: COLLECTION_EDITORIAL_KINDS })
  @IsOptional()
  @IsIn(COLLECTION_EDITORIAL_KINDS)
  kind?: CollectionEditorialKind;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Slots for this place, plus the global ones.',
  })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;
}

/* ---------------------------------------------------------------- responses */

export class CollectionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) ownerId!: string;
  @ApiProperty({ enum: COLLECTION_KINDS }) kind!: CollectionKind;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ enum: COLLECTION_VISIBILITIES }) visibility!: CollectionVisibility;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The opaque half of the share URL. Null while the collection is private.',
  })
  shareSlug!: string | null;
  @ApiProperty() itemCount!: number;
  @ApiProperty() followerCount!: number;
  @ApiProperty() collaboratorCount!: number;
  @ApiProperty({
    enum: COLLECTION_RELATIONS,
    description: 'What the asking principal may do. Clients render affordances from this.',
  })
  relation!: CollectionRelation;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class CollectionListResponse {
  @ApiProperty({ type: [CollectionResponse] }) items!: CollectionResponse[];
}

export class CollectionItemResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) collectionId!: string;
  @ApiProperty({ enum: COLLECTION_ENTITY_TYPES }) entityType!: CollectionEntityType;
  @ApiProperty({ format: 'uuid' }) entityId!: string;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ format: 'uuid' }) addedBy!: string;
  @ApiProperty() position!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  /** `CollectionItemSchema` requires it; omitted until P94d, so every phone parse failed. */
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  /** TASK-294: the combination a product entry names, on the lists. */
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  variantId?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, example: 'Navy / M' })
  variantLabel?: string | null;
}

export class CollectionItemListResponse {
  @ApiProperty({ type: [CollectionItemResponse] }) items!: CollectionItemResponse[];
}

export class CollaboratorResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ enum: COLLECTION_INVITE_STATUSES }) status!: CollectionInviteStatus;
  @ApiProperty({ format: 'uuid' }) invitedBy!: string;
  @ApiProperty({ format: 'date-time' }) invitedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) respondedAt!: string | null;
}

export class CollaboratorListResponse {
  @ApiProperty({ type: [CollaboratorResponse] }) items!: CollaboratorResponse[];
}

/** Which of the caller's own collections already hold an entity. */
export class CollectionMembershipResponse {
  @ApiProperty({ format: 'uuid' }) collectionId!: string;
  @ApiProperty({ enum: COLLECTION_KINDS }) kind!: CollectionKind;
}

export class CollectionMembershipListResponse {
  @ApiProperty({ type: [CollectionMembershipResponse] }) items!: CollectionMembershipResponse[];
}

export class EditorialSlotResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: COLLECTION_EDITORIAL_KINDS }) kind!: CollectionEditorialKind;
  @ApiProperty({ format: 'uuid' }) collectionId!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) locationId!: string | null;
  @ApiProperty() position!: number;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) startsAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) endsAt!: string | null;
}

export class EditorialSlotListResponse {
  @ApiProperty({ type: [EditorialSlotResponse] }) items!: EditorialSlotResponse[];
}
