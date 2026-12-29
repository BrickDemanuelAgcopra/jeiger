/**
 * Request bodies for voucher offers (TASK-338 · `PAY-4`). The pipe checks
 * types; the contracts schema and `voucherOfferProblems` judge the terms.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ADMIN_VOUCHER_VIEWS,
  VOUCHER_FINE_PRINT_MAX,
  VOUCHER_KINDS,
  VOUCHER_OFFER_STATUSES,
  VOUCHER_TITLE_MAX,
  type AdminVoucherView,
  type VoucherKind,
  type VoucherOfferStatus,
} from '@jeiger/contracts';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

export class VoucherBusinessParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

export class VoucherOfferParamDto extends VoucherBusinessParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  offerId!: string;
}

export class AdminVoucherOfferParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  offerId!: string;
}

export class VoucherOfferWriteDto {
  @ApiProperty({ enum: VOUCHER_KINDS })
  @IsIn(VOUCHER_KINDS)
  kind!: VoucherKind;

  @ApiProperty({ maxLength: VOUCHER_TITLE_MAX })
  @IsString()
  @Length(1, VOUCHER_TITLE_MAX)
  title!: string;

  @ApiProperty({ maxLength: VOUCHER_FINE_PRINT_MAX })
  @IsString()
  @MaxLength(VOUCHER_FINE_PRINT_MAX)
  finePrint!: string;

  @ApiProperty({ description: 'What the buyer pays, in minor units.' })
  @IsInt()
  @Min(1)
  paidMinor!: number;

  @ApiProperty({ description: 'What the voucher is worth, in minor units.' })
  @IsInt()
  @Min(1)
  faceMinor!: number;

  @ApiProperty({ minLength: 3, maxLength: 3 })
  @IsString()
  @Length(3, 3)
  currency!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601()
  promoEndsAt?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  quantityCap?: number | null;
}

export class VoucherOfferMoveDto {
  @ApiProperty({ enum: VOUCHER_OFFER_STATUSES })
  @IsIn(VOUCHER_OFFER_STATUSES)
  status!: VoucherOfferStatus;
}

export class VoucherOfferDecisionDto {
  @ApiProperty()
  @IsBoolean()
  approve!: boolean;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class AdminVoucherOfferQueryDto {
  @ApiPropertyOptional({ enum: VOUCHER_OFFER_STATUSES })
  @IsOptional()
  @IsIn(VOUCHER_OFFER_STATUSES)
  status?: VoucherOfferStatus;
}

export class AdminVoucherOfferMoveDto {
  @ApiProperty({ enum: ['paused', 'ended'] })
  @IsIn(['paused', 'ended'])
  status!: 'paused' | 'ended';
}

export class VoucherIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  voucherId!: string;
}

export class VoucherCheckDto {
  @ApiProperty({ description: 'The code the customer shows.' })
  @IsString()
  @Length(1, 40)
  code!: string;
}

export class VoucherRedeemDto extends VoucherCheckDto {
  @ApiProperty({ description: 'How much of the voucher to redeem, in minor units.' })
  @IsInt()
  @Min(1)
  amountMinor!: number;
}

export class AdminVoucherQueryDto {
  @ApiPropertyOptional({ enum: ADMIN_VOUCHER_VIEWS })
  @IsOptional()
  @IsIn(ADMIN_VOUCHER_VIEWS)
  view?: AdminVoucherView;
}

export class VoucherRefundRequestParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  requestId!: string;
}

export class VoucherRefundDecisionDto {
  @ApiProperty()
  @IsBoolean()
  approve!: boolean;

  @ApiPropertyOptional({ maxLength: 500, description: 'Required when declining.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
