/**
 * The CMS's Nest boundary (P90 · `CMS-1`): `class-validator` DTOs for what a
 * route takes, and response classes for the OpenAPI document. The bodies an
 * editor writes are validated **again**, fully, by the contracts schemas in the
 * service (`CMS_BODY_SCHEMAS`) — a DTO here only says "an object".
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CATALOG_LOCALE_PATTERN,
  CMS_ANNOUNCEMENT_TONES,
  CMS_DOCUMENT_KINDS,
  CMS_DOCUMENT_STATUSES,
  CMS_DOCUMENT_TYPES,
  CMS_NAV_MENUS,
  CMS_PAGE_KINDS,
  FLAG_PLATFORMS,
  LEGAL_DOCUMENT_KINDS,
  MAX_PAGE_SIZE,
  type CmsDocumentKind,
  type CmsDocumentStatus,
  type CmsDocumentType,
  type CmsNavMenu,
  type CmsPageKind,
  type FlagPlatform,
  type LegalDocumentKind,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ queries */

export class CmsLocaleQueryDto {
  @ApiPropertyOptional({
    example: 'en',
    description: 'The language to read. Falls back to the region’s default, then the platform’s.',
  })
  @IsOptional()
  @IsString()
  @Matches(CATALOG_LOCALE_PATTERN)
  locale?: string;
}

export class CmsViewerQueryDto extends CmsLocaleQueryDto {
  @ApiPropertyOptional({
    enum: FLAG_PLATFORMS,
    description:
      'The surface asking. The one fact the server cannot establish, and it grants nothing: a ' +
      'rule naming a platform only decides where an item is drawn.',
  })
  @IsOptional()
  @IsIn(FLAG_PLATFORMS)
  platform?: FlagPlatform;
}

export class CmsPagesQueryDto extends CmsLocaleQueryDto {
  @ApiPropertyOptional({ enum: CMS_PAGE_KINDS, description: 'Only pages of this kind.' })
  @IsOptional()
  @IsIn(CMS_PAGE_KINDS)
  kind?: CmsPageKind;
}

export class CmsSeoQueryDto extends CmsLocaleQueryDto {
  @ApiProperty({ example: '/', description: 'The path whose metadata to read.' })
  @IsString()
  @MaxLength(500)
  path!: string;
}

export class AdminCmsDocumentsQueryDto {
  @ApiPropertyOptional({ enum: CMS_DOCUMENT_TYPES })
  @IsOptional()
  @IsIn(CMS_DOCUMENT_TYPES)
  type?: CmsDocumentType;

  @ApiPropertyOptional({ enum: CMS_DOCUMENT_STATUSES })
  @IsOptional()
  @IsIn(CMS_DOCUMENT_STATUSES)
  status?: CmsDocumentStatus;

  /**
   * P90c · the draft's kind, any of these (repeat the parameter). A page's and a
   * band's vocabularies are disjoint, so the console's Homepage and Featured
   * Content — two §40 nodes over one type — each page through their own rows.
   */
  @ApiPropertyOptional({ enum: CMS_DOCUMENT_KINDS, isArray: true })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(CMS_DOCUMENT_KINDS, { each: true })
  kind?: CmsDocumentKind[];

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/* ------------------------------------------------------------------- params */

export class CmsSlugParamDto {
  @ApiProperty({ example: 'about' })
  @IsString()
  @MaxLength(64)
  slug!: string;
}

export class LegalKindParamDto {
  @ApiProperty({ enum: LEGAL_DOCUMENT_KINDS })
  @IsIn(LEGAL_DOCUMENT_KINDS)
  kind!: LegalDocumentKind;
}

export class LegalVersionParamDto extends LegalKindParamDto {
  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}

export class CmsMenuParamDto {
  @ApiProperty({ enum: CMS_NAV_MENUS })
  @IsIn(CMS_NAV_MENUS)
  menu!: CmsNavMenu;
}

export class CmsDocumentIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
  id!: string;
}

export class CmsRevisionParamDto extends CmsDocumentIdParamDto {
  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}

/* ------------------------------------------------------------------- bodies */

export class AcceptLegalDocumentDto {
  @ApiProperty({ enum: LEGAL_DOCUMENT_KINDS })
  @IsIn(LEGAL_DOCUMENT_KINDS)
  kind!: LegalDocumentKind;

  @ApiProperty({ minimum: 1, description: 'The version the account was shown — must be current.' })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional({ example: 'en', description: 'The language the text was read in.' })
  @IsOptional()
  @IsString()
  @Matches(CATALOG_LOCALE_PATTERN)
  locale?: string;

  @ApiPropertyOptional({ enum: FLAG_PLATFORMS })
  @IsOptional()
  @IsIn(FLAG_PLATFORMS)
  platform?: FlagPlatform;
}

export class CreateCmsDocumentDto {
  @ApiProperty({ enum: CMS_DOCUMENT_TYPES })
  @IsIn(CMS_DOCUMENT_TYPES)
  type!: CmsDocumentType;

  @ApiProperty({
    description:
      'A slug for a page, band or announcement; the kind for a legal document; the menu for a ' +
      'navigation menu; the path for an SEO entry.',
  })
  @IsString()
  @MaxLength(500)
  key!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The body, validated against the type’s schema (`CMS_BODY_SCHEMAS`).',
  })
  @IsObject()
  draft!: Record<string, unknown>;
}

export class SaveCmsDraftDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  draft!: Record<string, unknown>;
}

/* ---------------------------------------------------------------- responses */

const BLOCKS = {
  type: 'array',
  items: { type: 'object', additionalProperties: true },
  description: 'Typed blocks (`CmsBlockSchema`): heading, paragraph, list, link, image, faq, cta.',
} as const;

class CmsSeoFieldsResponse {
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
}

export class CmsPageResponse {
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: CMS_PAGE_KINDS }) kind!: string;
  @ApiProperty() locale!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) summary!: string | null;
  @ApiProperty(BLOCKS) blocks!: unknown[];
  @ApiProperty({ type: CmsSeoFieldsResponse }) seo!: CmsSeoFieldsResponse;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) ogMediaId!: string | null;
  @ApiProperty() noindex!: boolean;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
}

class CmsPageListItemResponse {
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: CMS_PAGE_KINDS }) kind!: string;
  @ApiProperty() locale!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) summary!: string | null;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
}

export class CmsPageListResponse {
  @ApiProperty({ type: [CmsPageListItemResponse] }) items!: CmsPageListItemResponse[];
}

export class LegalDocumentResponse {
  @ApiProperty({ enum: LEGAL_DOCUMENT_KINDS }) kind!: string;
  @ApiProperty() version!: number;
  @ApiProperty() requiresAcceptance!: boolean;
  @ApiProperty() locale!: string;
  @ApiProperty() title!: string;
  @ApiProperty(BLOCKS) blocks!: unknown[];
  @ApiProperty({ type: CmsSeoFieldsResponse }) seo!: CmsSeoFieldsResponse;
  @ApiProperty({ type: String, nullable: true }) changeSummary!: string | null;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
  @ApiProperty({ description: 'A newer version exists.' }) superseded!: boolean;
}

class CmsNavLeafResponse {
  @ApiProperty() id!: string;
  @ApiProperty() label!: string;
  @ApiProperty() href!: string;
  @ApiProperty() external!: boolean;
  @ApiProperty({ type: String, nullable: true }) icon!: string | null;
  @ApiProperty({ type: 'array', items: { type: 'object' }, maxItems: 0 }) children!: never[];
}

class CmsNavNodeResponse {
  @ApiProperty() id!: string;
  @ApiProperty() label!: string;
  @ApiProperty() href!: string;
  @ApiProperty() external!: boolean;
  @ApiProperty({ type: String, nullable: true }) icon!: string | null;
  @ApiProperty({ type: [CmsNavLeafResponse] }) children!: CmsNavLeafResponse[];
}

export class CmsNavigationResponse {
  @ApiProperty({ enum: CMS_NAV_MENUS }) menu!: string;
  @ApiProperty({ type: Number, nullable: true, description: 'Null when never published.' })
  version!: number | null;
  @ApiProperty({ type: [CmsNavNodeResponse] }) items!: CmsNavNodeResponse[];
}

class CmsAnnouncementResponse {
  @ApiProperty() key!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: CMS_ANNOUNCEMENT_TONES }) tone!: string;
  @ApiProperty() locale!: string;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ type: String, nullable: true }) ctaLabel!: string | null;
  @ApiProperty({ type: String, nullable: true }) href!: string | null;
  @ApiProperty() external!: boolean;
  @ApiProperty() dismissible!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) endsAt!: string | null;
}

export class CmsAnnouncementListResponse {
  @ApiProperty({ type: [CmsAnnouncementResponse] }) items!: CmsAnnouncementResponse[];
}

export class CmsSeoResponse {
  @ApiProperty() path!: string;
  @ApiProperty() locale!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) ogMediaId!: string | null;
  @ApiProperty() noindex!: boolean;
}

class MyLegalDocumentResponse {
  @ApiProperty({ enum: LEGAL_DOCUMENT_KINDS }) kind!: string;
  @ApiProperty({ type: Number, nullable: true }) currentVersion!: number | null;
  @ApiProperty({ type: Number, nullable: true }) requiredVersion!: number | null;
  @ApiProperty({ type: Number, nullable: true }) acceptedVersion!: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) acceptedAt!: string | null;
  @ApiProperty() needsAcceptance!: boolean;
}

export class MyLegalStatusResponse {
  @ApiProperty({ type: [MyLegalDocumentResponse] }) documents!: MyLegalDocumentResponse[];
}

export class LegalAcceptanceResponse {
  @ApiProperty({ enum: LEGAL_DOCUMENT_KINDS }) kind!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) acceptedAt!: string;
}

export class CmsDocumentSummaryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: CMS_DOCUMENT_TYPES }) type!: string;
  @ApiProperty() key!: string;
  @ApiProperty({ enum: CMS_DOCUMENT_STATUSES }) status!: string;
  @ApiProperty({ enum: CMS_DOCUMENT_KINDS, nullable: true }) kind!: string | null;
  @ApiProperty({ type: Number, nullable: true }) publishedVersion!: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) publishedAt!: string | null;
  @ApiProperty() hasUnpublishedChanges!: boolean;
  @ApiProperty({ type: [String] }) locales!: string[];
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class CmsDocumentListResponse {
  @ApiProperty({ type: [CmsDocumentSummaryResponse] }) items!: CmsDocumentSummaryResponse[];
  @ApiProperty() total!: number;
}

class CmsRevisionSummaryResponse {
  @ApiProperty() version!: number;
  @ApiProperty() requiresAcceptance!: boolean;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) publishedBy!: string | null;
}

export class CmsDocumentDetailResponse extends CmsDocumentSummaryResponse {
  @ApiProperty({ type: 'object', additionalProperties: true }) draft!: unknown;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) published!: unknown;
  @ApiProperty({ type: [CmsRevisionSummaryResponse] }) revisions!: CmsRevisionSummaryResponse[];
}

export class CmsRevisionDetailResponse extends CmsRevisionSummaryResponse {
  @ApiProperty({ type: 'object', additionalProperties: true }) body!: unknown;
}

class LegalAcceptanceCountResponse {
  @ApiProperty() version!: number;
  @ApiProperty() requiresAcceptance!: boolean;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
  @ApiProperty({ description: 'Accounts that accepted this version. Nobody is named.' })
  acceptances!: number;
}

export class LegalAcceptanceCountsResponse {
  @ApiProperty({ enum: LEGAL_DOCUMENT_KINDS }) kind!: string;
  @ApiProperty({ type: [LegalAcceptanceCountResponse] }) versions!: LegalAcceptanceCountResponse[];
}
