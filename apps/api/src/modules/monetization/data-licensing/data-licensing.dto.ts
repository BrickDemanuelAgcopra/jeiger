/**
 * DTOs for the data licensing routes (TASK-106d · `MON-3`). `class-validator`
 * shapes each request for the global pipe and OpenAPI; the rules that need
 * more than one field (a feed has a cadence, a licence ends after it starts,
 * no identifier column) are the contracts schemas', applied by the
 * controllers, so a console and the API cannot disagree about them.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  DATA_FEED_CADENCES,
  DATA_LICENCE_DELIVERIES,
  DATA_LICENCE_INVOICE_STATUSES,
  DATA_LICENCE_STATUSES,
  DATA_LICENSING_K_CEILING,
  DATA_LICENSING_K_FLOOR,
  DATASET_ACTIONS,
  DATASET_STATUSES,
  type DataFeedCadence,
  type DataLicenceDelivery,
  type DataLicenceInvoiceStatus,
  type DataLicenceStatus,
  type DatasetAction,
  type DatasetStatus,
} from '@jeiger/contracts';

import { DATA_LICENSING_MAX_PAGE } from './data-licensing.constants.js';

/* ------------------------------------------------------------------ params */

export class DatasetIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  datasetId!: string;
}

export class LicenceIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  licenceId!: string;
}

export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;
}

export class BusinessDatasetParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  datasetId!: string;
}

export class BusinessLicenceParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  licenceId!: string;
}

export class BusinessReleaseParamDto extends BusinessLicenceParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  releaseId!: string;
}

export class BusinessInvoiceParamDto extends BusinessLicenceParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  invoiceId!: string;
}

export class InvoiceIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  invoiceId!: string;
}

/* ------------------------------------------------------------------ queries */

export class PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: DATA_LICENSING_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(DATA_LICENSING_MAX_PAGE)
  limit?: number;
}

export class DatasetListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: DATASET_STATUSES })
  @IsOptional()
  @IsIn(DATASET_STATUSES)
  status?: DatasetStatus;
}

export class LicenceListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  datasetId?: string;

  @ApiPropertyOptional({ enum: DATA_LICENCE_STATUSES })
  @IsOptional()
  @IsIn(DATA_LICENCE_STATUSES)
  status?: DataLicenceStatus;
}

/** TASK-106j: the console's invoice list. */
export class InvoiceListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  licenceId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ enum: DATA_LICENCE_INVOICE_STATUSES })
  @IsOptional()
  @IsIn(DATA_LICENCE_INVOICE_STATUSES)
  status?: DataLicenceInvoiceStatus;
}

/* ------------------------------------------------------------------- bodies */

/** TASK-106j: paying a failed invoice by hand. */
export class DataLicenceInvoicePayDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One of the caller’s own saved methods.' })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;
}

export class DatasetWriteDto {
  @ApiProperty({ example: 'review-ratings-by-month', pattern: '^[a-z][a-z0-9-]{2,63}$' })
  @Matches(/^[a-z][a-z0-9-]{2,63}$/u)
  key!: string;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title!: string;

  @ApiProperty({ minLength: 1, maxLength: 2000 })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  description!: string;

  @ApiProperty({ example: 'content.reviews', description: 'A registered source’s key.' })
  @IsString()
  @MaxLength(64)
  source!: string;

  @ApiProperty({ type: [String], description: 'The source’s dimensions a cell is grouped by.' })
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  dimensions!: string[];

  @ApiProperty({ type: [String], description: 'The source’s measures a cell sums.' })
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  measures!: string[];

  @ApiProperty({
    minimum: DATA_LICENSING_K_FLOOR,
    maximum: DATA_LICENSING_K_CEILING,
    description:
      'The fewest distinct people a released cell holds; never below `data_licensing.k_min`.',
  })
  @IsInt()
  @Min(DATA_LICENSING_K_FLOOR)
  @Max(DATA_LICENSING_K_CEILING)
  k!: number;
}

export class DatasetTransitionDto {
  @ApiProperty({ enum: DATASET_ACTIONS })
  @IsIn(DATASET_ACTIONS)
  action!: DatasetAction;
}

export class DataLicenceRequestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  datasetId!: string;

  @ApiProperty({ minLength: 10, maxLength: 2000, description: 'What the data is for.' })
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  purpose!: string;

  @ApiProperty({ enum: DATA_LICENCE_DELIVERIES })
  @IsIn(DATA_LICENCE_DELIVERIES)
  delivery!: DataLicenceDelivery;

  @ApiProperty({
    enum: DATA_FEED_CADENCES,
    nullable: true,
    description: 'A feed’s; an export’s is null.',
  })
  @IsOptional()
  @IsIn(DATA_FEED_CADENCES)
  cadence!: DataFeedCadence | null;
}

export class DataLicenceOfferDto {
  @ApiProperty({ enum: DATA_LICENCE_DELIVERIES })
  @IsIn(DATA_LICENCE_DELIVERIES)
  delivery!: DataLicenceDelivery;

  @ApiProperty({ enum: DATA_FEED_CADENCES, nullable: true })
  @IsOptional()
  @IsIn(DATA_FEED_CADENCES)
  cadence!: DataFeedCadence | null;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt!: string;

  @ApiProperty({ format: 'date-time', description: 'Exclusive.' })
  @IsISO8601({ strict: true })
  endsAt!: string;

  @ApiProperty({ minimum: 0, description: 'Minor units; collected by TASK-106j.' })
  @IsInt()
  @Min(0)
  priceMinor!: number;

  @ApiProperty({ example: 'CAD' })
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ minLength: 10, maxLength: 10_000, description: 'The permitted use.' })
  @IsString()
  @MinLength(10)
  @MaxLength(10_000)
  terms!: string;
}

export class DataLicenceDecisionDto {
  @ApiProperty({ minLength: 1, maxLength: 2000, description: 'Shown to the business.' })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  note!: string;
}

export class DataConsentDto {
  @ApiProperty({ description: 'May my activity be counted in licensed, anonymised datasets?' })
  @IsBoolean()
  granted!: boolean;
}
