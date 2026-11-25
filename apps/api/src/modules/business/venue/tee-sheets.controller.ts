/**
 * A golf offer's tee sheet — TASK-243c (`RST-7`; PRD §12 q1350, ADR-181 §3).
 *
 * `GET|PUT /businesses/:businessId/tee-sheets/:venueTypeId` and its blocks. The
 * owner's dashboard (`permission.business.edit`); the flag `venue_tee_sheets` is
 * asked in the service, and no `@Requires()` is carried: the venue type was the
 * `venue.book` write, and a tee sheet sells nothing more (waived `universal`).
 */

import {
  BadRequestException,
  Body,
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
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import {
  fieldErrorsFromZod,
  VENUE_TEE_BLOCK_REASONS,
  VENUE_TEE_PAIRINGS,
  VenueTeeBlockWriteSchema,
  VenueTeeSheetSchema,
  type VenueTeeSheetView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { TeeSheetsService } from './tee-sheets.service.js';
import { VenueRejectedError } from './venue-rejected.error.js';

const EDIT = 'permission.business.edit';

export class TeeSheetParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  venueTypeId!: string;
}

export class TeeBlockParamDto extends TeeSheetParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  blockId!: string;
}

/** Validated by `VenueTeeSheetSchema`. */
export class SetTeeSheetDto {
  @ApiProperty({ example: '07:00' })
  @IsString()
  firstTee!: string;

  @ApiProperty({ example: '16:00' })
  @IsString()
  lastTee!: string;

  @ApiProperty({ example: 10 })
  @IsInt()
  intervalMin!: number;

  @ApiProperty({ type: [Number], description: '0 = Sunday … 6 = Saturday.' })
  @IsArray()
  days!: number[];

  @ApiProperty({ example: 4 })
  @IsInt()
  playersPerTeeTime!: number;

  @ApiProperty({ example: 1 })
  @IsInt()
  minPlayers!: number;

  @ApiProperty({ enum: VENUE_TEE_PAIRINGS })
  @IsIn(VENUE_TEE_PAIRINGS)
  pairing!: string;

  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description: '`{ holes: 9 | 18, pricePerPlayerMinor }` per round sold.',
  })
  @IsArray()
  products!: unknown[];

  @ApiProperty({
    required: false,
    nullable: true,
    example: 130,
    description:
      'TASK-243j: minutes from the first tee to the tenth — the course has two nines and a back-nine start. Null: one start.',
  })
  @IsOptional()
  @IsInt()
  turnMin?: number | null;

  @ApiProperty({
    required: false,
    description:
      'TASK-243k: two-tee (crossover) starts — 18-hole rounds start on hole 10 too and cross at the turn. Needs `turnMin`.',
  })
  @IsOptional()
  @IsBoolean()
  crossover?: boolean;
}

/** Validated by `VenueTeeBlockWriteSchema`. */
export class AddTeeBlockDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  endsAt!: string;

  @ApiProperty({ enum: VENUE_TEE_BLOCK_REASONS })
  @IsIn(VENUE_TEE_BLOCK_REASONS)
  reason!: string;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof VenueRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      throw new BadRequestException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}

@ApiTags('businesses')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/tee-sheets/:venueTypeId', version: '1' })
export class BusinessTeeSheetsController {
  constructor(private readonly sheets: TeeSheetsService) {}

  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'A golf offer’s tee sheet and its blocks ahead.' })
  @ApiOkResponse({ description: '`VenueTeeSheetView`.' })
  async get(@Param() params: TeeSheetParamDto): Promise<VenueTeeSheetView> {
    return translate(async () => this.sheets.view(params.businessId, params.venueTypeId));
  }

  @Put()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Set a golf offer’s tee sheet.',
    description: 'Refused while the `venue_tee_sheets` flag is off, or for a type sold by unit.',
  })
  @ApiOkResponse({ description: '`VenueTeeSheetView`, as saved.' })
  async set(
    @CurrentUser() principal: Principal,
    @Param() params: TeeSheetParamDto,
    @Body() body: SetTeeSheetDto,
  ): Promise<VenueTeeSheetView> {
    const parsed = VenueTeeSheetSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translate(async () =>
      this.sheets.put(params.businessId, params.venueTypeId, parsed.data, principal.id),
    );
  }

  @Post('blocks')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Close the tee times in a span (a closure, tournament or maintenance).',
  })
  @ApiOkResponse({ description: '`VenueTeeSheetView`, with the block.' })
  async addBlock(
    @CurrentUser() principal: Principal,
    @Param() params: TeeSheetParamDto,
    @Body() body: AddTeeBlockDto,
  ): Promise<VenueTeeSheetView> {
    const parsed = VenueTeeBlockWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translate(async () =>
      this.sheets.addBlock(params.businessId, params.venueTypeId, parsed.data, principal.id),
    );
  }

  @Delete('blocks/:blockId')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Reopen the tee times a block closed.' })
  @ApiOkResponse({ description: '`VenueTeeSheetView`, without the block.' })
  async removeBlock(@Param() params: TeeBlockParamDto): Promise<VenueTeeSheetView> {
    return translate(async () =>
      this.sheets.removeBlock(params.businessId, params.venueTypeId, params.blockId),
    );
  }
}
