/**
 * The venue's desk over its courts — TASK-284 and TASK-287 (`BIZ-11`; PRD §12
 * q1498 (3), (9)).
 *
 * - `GET|POST /businesses/:businessId/venue-blocks`, `DELETE …/:blockId` —
 *   hours the venue keeps for itself (`permission.reservation.manage`, the
 *   key the bookings calendar asks). 404 while `venue_availability_calendar`
 *   is off.
 * - `GET|POST /businesses/:businessId/venue-promos`,
 *   `PUT …/:promoId/status` — the venue's promo codes
 *   (`permission.business.edit`, the key its prices are set with). Writes are
 *   refused while `venue_promo_codes` is off; the list still reads.
 *
 * Giving blocked hours back (`DELETE …/venue-blocks/:blockId`) carries no
 * `@Requires()`: it stops something, and a lapsed plan must not keep a court
 * closed (the `universal` waiver).
 */

import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  fieldErrorsFromZod,
  VENUE_BLOCK_KINDS,
  VENUE_PROMO_KINDS,
  VenueBlockWriteSchema,
  VenuePromoStatusWriteSchema,
  VenuePromoWriteSchema,
  type VenueBlock,
  type VenueBlockList,
  type VenuePromo,
  type VenuePromoList,
} from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { BusinessParamDto } from '../business/dto/business.dto.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  VenueBlockRefusedError,
  VenueBlocksOffError,
  VenueBlocksService,
} from './venue-blocks.service.js';
import { VenuePromoRejectedError, VenuePromosService } from './venue-promos.service.js';

const EDIT = 'permission.business.edit';
const MANAGE = 'permission.reservation.manage';

export class VenueBlockDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  venueTypeId!: string;

  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  unitIds!: string[];

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  start!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  end!: string;

  @ApiProperty({ enum: VENUE_BLOCK_KINDS })
  @IsIn([...VENUE_BLOCK_KINDS])
  kind!: string;

  @ApiPropertyOptional({ maxLength: 120, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  note?: string | null;
}

export class VenueBlockParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  blockId!: string;
}

export class VenuePromoDto {
  @ApiProperty({ example: 'SUMMER10' })
  @IsString()
  @MaxLength(24)
  code!: string;

  @ApiProperty({ enum: VENUE_PROMO_KINDS })
  @IsIn([...VENUE_PROMO_KINDS])
  kind!: string;

  @ApiProperty({ nullable: true, type: Number, description: 'Basis points off (1–10000).' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  percentBp!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'Minor units off.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  amountMinor!: number | null;

  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  venueTypeId!: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt!: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt!: string | null;

  @ApiProperty({ nullable: true, type: Number })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxUses!: number | null;
}

export class VenuePromoStatusDto {
  @ApiProperty()
  @IsBoolean()
  active!: boolean;
}

export class VenuePromoParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  promoId!: string;
}

/** Every nullable field the DTO left unsent, as `null` (the schema wants them present). */
function withNulls<T extends object>(body: T, keys: readonly (keyof T)[]): T {
  const out = { ...asSubmitted(body) } as Record<string, unknown>;
  for (const key of keys) if (out[key as string] === undefined) out[key as string] = null;
  return out as T;
}

async function translateBlocks<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof VenueBlocksOffError) throw new NotFoundException(error.message);
    if (error instanceof VenueBlockRefusedError) {
      throw new ConflictException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}

async function translatePromos<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof VenuePromoRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      throw new ConflictException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/venue-blocks', version: '1' })
export class VenueBlocksController {
  constructor(private readonly blocks: VenueBlocksService) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The hours the venue keeps on its courts, not over yet.' })
  @ApiOkResponse({ description: '`VenueBlockList`.' })
  async list(@Param() params: BusinessParamDto): Promise<VenueBlockList> {
    return translateBlocks(async () => this.blocks.list(params.businessId));
  }

  @Post()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({ summary: 'Keep hours on courts for the venue: blocked, coaching, open play.' })
  @ApiCreatedResponse({ description: '`VenueBlock`, as made.' })
  @ApiConflictResponse({ description: '`unknown_unit`, `unit_taken` or `too_many` in `reason`.' })
  async create(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: VenueBlockDto,
  ): Promise<VenueBlock> {
    const parsed = VenueBlockWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateBlocks(async () =>
      this.blocks.create(params.businessId, parsed.data, principal.id),
    );
  }

  @Delete(':blockId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Give the hours back.' })
  @ApiNoContentResponse({ description: 'Gone (or already gone).' })
  async remove(@Param() params: VenueBlockParamDto): Promise<void> {
    await translateBlocks(async () => this.blocks.remove(params.businessId, params.blockId));
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/venue-promos', version: '1' })
export class VenuePromosController {
  constructor(private readonly promos: VenuePromosService) {}

  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The venue’s promo codes and how many bookings stand on each.' })
  @ApiOkResponse({ description: '`VenuePromoList`.' })
  async list(@Param() params: BusinessParamDto): Promise<VenuePromoList> {
    return this.promos.list(params.businessId);
  }

  @Post()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({ summary: 'Make a promo code: a percentage or an amount off the courts.' })
  @ApiCreatedResponse({ description: '`VenuePromo`, as made.' })
  @ApiConflictResponse({ description: '`off`, `code_taken` or `too_many` in `reason`.' })
  async create(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: VenuePromoDto,
  ): Promise<VenuePromo> {
    const parsed = VenuePromoWriteSchema.safeParse(
      withNulls(body, ['percentBp', 'amountMinor', 'venueTypeId', 'startsAt', 'endsAt', 'maxUses']),
    );
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translatePromos(async () =>
      this.promos.create(params.businessId, parsed.data, principal.id),
    );
  }

  @Put(':promoId/status')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({ summary: 'Stop or restart a promo code; bookings that took it keep it.' })
  @ApiOkResponse({ description: '`VenuePromo`, as changed.' })
  @ApiConflictResponse({ description: '`off` in `reason`.' })
  async status(
    @Param() params: VenuePromoParamDto,
    @Body() body: VenuePromoStatusDto,
  ): Promise<VenuePromo> {
    const parsed = VenuePromoStatusWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translatePromos(async () =>
      this.promos.setActive(params.businessId, params.promoId, parsed.data.active),
    );
  }
}
