/**
 * Paying a venue by QR, confirmed by the venue — TASK-282 (`EVT-26`, `BIZ-11`;
 * PRD §12 q1494–q1496).
 *
 * - `GET|PUT /businesses/:businessId/venue-payment-profile` — the venue's QR,
 *   account name, wallet and instructions (`permission.business.edit`).
 * - `POST /events/:eventId/venue-payment/proof` — the organizer sends the
 *   reference, the amount and the receipt (an idempotency key is required).
 * - `GET|POST /businesses/:businessId/venue-bookings/:bookingId/payment` — the
 *   venue's view of the payment and its one answer, received or not
 *   (`permission.reservation.manage`).
 *
 * The proof route carries no `@Requires()`: it finishes a payment the hold or
 * the accepted request already opened (the `universal` waiver, as the card
 * step beside it), and gating it would strand an organizer who has paid.
 */

import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import {
  fieldErrorsFromZod,
  VENUE_PAYMENT_WALLETS,
  VENUE_PROOF_OUTCOMES,
  VenuePaymentDecisionWriteSchema,
  VenuePaymentProfileWriteSchema,
  VenuePaymentProofWriteSchema,
  type VenueBookingPaymentForVenue,
  type VenuePaymentProfile,
} from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { BusinessParamDto } from '../business/dto/business.dto.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto, VenueBookingParamDto } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import {
  VenueManualPaymentRejectedError,
  VenueManualPaymentService,
} from './venue-manual-payment.service.js';

const EDIT = 'permission.business.edit';
const MANAGE = 'permission.reservation.manage';

async function translateManual<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await translateVenueBookingError(run);
  } catch (error) {
    if (error instanceof VenueManualPaymentRejectedError) {
      if (error.fieldErrors.length > 0) throw new ValidationFailedException(error.fieldErrors);
      throw new ConflictException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}

export class VenuePaymentProfileDto {
  @ApiProperty()
  @IsBoolean()
  active!: boolean;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  @IsOptional()
  @IsUUID()
  qrMediaId!: string | null;

  @ApiProperty({ maxLength: 100 })
  @IsString()
  @MaxLength(100)
  accountName!: string;

  @ApiProperty({ enum: VENUE_PAYMENT_WALLETS })
  @IsIn([...VENUE_PAYMENT_WALLETS])
  wallet!: string;

  @ApiPropertyOptional({ maxLength: 500, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  instructions!: string | null;
}

export class VenuePaymentProofDto {
  @ApiProperty({ example: '9012 345 678', description: 'The reference number on the receipt.' })
  @IsString()
  @MaxLength(40)
  reference!: string;

  @ApiProperty({ description: 'What was paid, in minor units — exactly what is owed.' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amountMinor!: number;

  @ApiProperty({ format: 'uuid', description: 'The receipt photo, a `venue_payment` media item.' })
  @IsUUID()
  receiptMediaId!: string;
}

export class VenuePaymentDecisionDto {
  @ApiProperty({ enum: VENUE_PROOF_OUTCOMES })
  @IsIn([...VENUE_PROOF_OUTCOMES])
  outcome!: string;
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/venue-payment-profile', version: '1' })
export class VenuePaymentProfileController {
  constructor(private readonly manual: VenueManualPaymentService) {}

  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'How organizers pay this venue by QR (its payment profile).' })
  @ApiOkResponse({ description: '`VenuePaymentProfile`.' })
  async get(@Param() params: BusinessParamDto): Promise<VenuePaymentProfile> {
    return this.manual.profile(params.businessId);
  }

  @Put()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({ summary: 'Set the QR, account name, wallet and instructions organizers pay by.' })
  @ApiOkResponse({ description: '`VenuePaymentProfile`, as saved.' })
  async put(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: VenuePaymentProfileDto,
  ): Promise<VenuePaymentProfile> {
    const parsed = VenuePaymentProfileWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateManual(async () =>
      this.manual.putProfile(params.businessId, parsed.data, principal.id),
    );
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-payment/proof', version: '1' })
export class EventVenuePaymentProofController {
  constructor(private readonly manual: VenueManualPaymentService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Send the proof of a QR payment to the venue: reference, amount and receipt.',
  })
  @ApiNoContentResponse({ description: 'Sent; the venue is told.' })
  @ApiConflictResponse({ description: '`not_due`, `not_manual` or `proof_sent` in `reason`.' })
  async send(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
    @Body() body: VenuePaymentProofDto,
  ): Promise<void> {
    const parsed = VenuePaymentProofWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    await translateManual(async () =>
      this.manual.submitProof(principal.id, params.eventId, parsed.data),
    );
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/venue-bookings/:bookingId/payment', version: '1' })
export class VenueBookingPaymentDecisionController {
  constructor(private readonly manual: VenueManualPaymentService) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'This booking’s payment as the venue sees it, with any QR proof.' })
  @ApiOkResponse({ description: '`VenueBookingPaymentForVenue`, or an empty body when none.' })
  async get(@Param() params: VenueBookingParamDto): Promise<VenueBookingPaymentForVenue | null> {
    return translateManual(async () => this.manual.forVenue(params.businessId, params.bookingId));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Answer a QR payment proof once: received (the booking is confirmed) or not.',
  })
  @ApiOkResponse({ description: '`VenueBookingPaymentForVenue`, as decided.' })
  @ApiConflictResponse({ description: '`not_manual`, `no_proof` or `decided` in `reason`.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: VenuePaymentDecisionDto,
  ): Promise<VenueBookingPaymentForVenue> {
    const parsed = VenuePaymentDecisionWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateManual(async () =>
      this.manual.decide(params.businessId, params.bookingId, parsed.data.outcome, principal.id),
    );
  }
}
