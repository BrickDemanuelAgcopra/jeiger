/**
 * `/businesses/:businessId/**` — the dashboard's own writes (`BIZ-1`, `BIZ-4`).
 *
 * ## Two gates, and they answer different questions
 *
 * `@RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })`
 * asks **may this person edit this listing** — a business role at this scope,
 * so an Owner of one business cannot touch another's. `@Requires('<key>')` asks
 * **is this capability available here at all** — PDD §6's six steps, including
 * step 3's per-category rule.
 *
 * Both are on the two routes that need both: highlights (`highlights` is a paid
 * business capability, feature map §29) and the venue block (`venue.book` is
 * what `TAX-4` gates on category). Every other route here is a permission
 * question only, because editing your own opening hours is not a capability
 * anybody sells.
 *
 * ## `@WithBusinessCategoryContext()` is at the class, and has to be
 *
 * Nest runs guards **global → controller → route**, and `@Requires()` attaches
 * `RequiresGuard` at the route. So the guard that writes `request.categoryIds`
 * — PDD §6 step 3's input, which `entitlement-context.ts` has said since P14
 * that P19 would attach — must be declared at the class to be guaranteed to run
 * first.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import {
  fieldErrorsFromZod,
  VenueOffersWriteSchema,
  VenueLayoutWriteSchema,
  VenueUnitDetailsWriteSchema,
  type HighlightOptions,
  type VenueLayout,
  type VenueOffersView,
  type VenueUnitDetails,
} from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { WithBusinessCategoryContext } from './category-context.guard.js';
import {
  BusinessAttributeParamDto,
  BusinessParamDto,
  BusinessResponse,
  PutAttributeDto,
  SetCategoriesDto,
  SetHighlightsDto,
  SetVenueCapabilityDto,
  SetVenueLayoutDto,
  SetVenueTypesDto,
  UpdateBusinessDto,
} from './dto/business.dto.js';
import {
  AdoptHolidayTemplateDto,
  ClosureParamDto,
  ClosureResponse,
  RequestClosureDto,
  ScheduleResponse,
  SetTimezoneDto,
  SetWeeklyHoursDto,
  SpecialHoursDateParamDto,
  SpecialHoursDto,
} from './dto/hours.dto.js';
import { HoursRejectedError, HoursService } from './hours/hours.service.js';
import { BusinessRejectedError, BusinessService } from './listing/business.service.js';
import { VenueOfferProblemsError, VenueOffersService } from './venue/venue-offers.service.js';
import { VenueUnitDetailsDto, VenueUnitParamDto } from './venue/venue-unit-details.dto.js';
import { VenueLayoutProblemsError, VenueUnitsService } from './venue/venue-units.service.js';
import { VenueRejectedError, VenueService } from './venue/venue.service.js';

/** The permission every route on this controller is scoped by. */
const EDIT = 'permission.business.edit';

@ApiTags('businesses')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class BusinessListingController {
  constructor(
    private readonly businesses: BusinessService,
    private readonly hours: HoursService,
    private readonly venues: VenueService,
    private readonly venueOffers: VenueOffersService,
    private readonly venueUnits: VenueUnitsService,
  ) {}

  /**
   * The dashboard's own read, which differs from the public one in exactly two
   * ways: it works on an unpublished listing, and it carries `ownerUserId`.
   */
  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The listing as its owner sees it, published or not.' })
  @ApiOkResponse({ type: BusinessResponse })
  async get(@Param() params: BusinessParamDto): Promise<Partial<BusinessResponse>> {
    return translate(async () => {
      const row = await this.businesses.get(params.businessId);
      const aggregate = await this.businesses.aggregate(row);
      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        specialties: row.specialties,
        history: row.history,
        meetTheOwner: row.meetTheOwner,
        address: row.address,
        coordinates: aggregate.coordinates,
        locationId: row.locationId,
        phone: row.phone,
        website: row.website,
        email: row.email,
        priceLevel: row.priceLevel,
        yearsInBusiness: row.yearsInBusiness,
        categoryIds: aggregate.categories.map((category) => category.categoryId),
        primaryCategoryId:
          aggregate.categories.find((category) => category.isPrimary)?.categoryId ?? null,
        attributes: [...aggregate.attributes],
        highlights: row.highlights,
        venueCapable: row.venueCapable,
        venueCapacity: row.venueCapacity,
        venuePricing: row.venuePricing,
        venueAvailability: row.venueAvailability,
        status: row.status,
        ownerUserId: row.ownerUserId,
        claimedAt: row.claimedAt?.toISOString() ?? null,
        verifiedAt: row.verifiedAt?.toISOString() ?? null,
        licenseVerifiedAt: row.licenseVerifiedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  /**
   * `BIZ-1`'s edit.
   *
   * **No `name`.** Feature map §7 puts "Approve name changes" with the Super
   * Admin, so a rename is a `name_change` submission — see
   * `/businesses/submissions`.
   */
  @Patch()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Edit the listing. A rename goes through the §8 queue instead.' })
  @ApiOkResponse({ description: 'The updated listing’s id and slug.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: UpdateBusinessDto,
  ): Promise<{ id: string; slug: string }> {
    return translate(async () => {
      const row = await this.businesses.update(params.businessId, body as never, principal.id);
      return { id: row.id, slug: row.slug };
    });
  }

  @Put('categories')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Replace the listing’s categories.',
    description:
      'Exactly one is primary, enforced by a partial unique index — which is what makes ' +
      '`request.categoryIds`, and therefore PDD §6 step 3, trustworthy.',
  })
  @ApiNoContentResponse()
  async setCategories(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetCategoriesDto,
  ): Promise<void> {
    await translate(async () =>
      this.businesses.setCategories(
        params.businessId,
        body.categoryIds,
        body.primaryCategoryId,
        principal.id,
      ),
    );
  }

  @Put('attributes/:attributeId')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Answer one `TAX-3` attribute.' })
  @ApiNoContentResponse()
  async putAttribute(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessAttributeParamDto,
    @Body() body: PutAttributeDto,
  ): Promise<void> {
    await translate(async () =>
      this.businesses.putAttribute(params.businessId, params.attributeId, body.value, principal.id),
    );
  }

  @Delete('attributes/:attributeId')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unanswer one attribute.' })
  @ApiNoContentResponse()
  async removeAttribute(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessAttributeParamDto,
  ): Promise<void> {
    await translate(async () =>
      this.businesses.removeAttribute(params.businessId, params.attributeId, principal.id),
    );
  }

  @Get('highlights/options')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'The highlights this listing may choose from, and the ones it holds.',
    description:
      'TASK-325. The vocabulary is `business.highlight_keys` where the listing is. Not gated by a plan; the write is.',
  })
  @ApiOkResponse({ description: 'The keys on offer and the keys the listing holds.' })
  async highlightOptions(@Param() params: BusinessParamDto): Promise<HighlightOptions> {
    return translate(() => this.businesses.highlightOptions(params.businessId));
  }

  /**
   * Feature map §7's "Select highlights".
   *
   * Both gates: the permission says who, and `@Requires('highlights')` says
   * whether this business's plan includes them at all (feature map §29). The
   * vocabulary is `business.highlight_keys`, which ships empty — so on a fresh
   * platform the only legal write is `[]`, and that is the placeholder working
   * rather than a stub.
   */
  @Put('highlights')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('highlights')
  @ApiOperation({ summary: 'Select the listing’s highlights.' })
  @ApiOkResponse({ description: 'The highlights now held.' })
  async setHighlights(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetHighlightsDto,
  ): Promise<{ highlights: string[] }> {
    return translate(async () => ({
      highlights: await this.businesses.setHighlights(
        params.businessId,
        body.highlights,
        principal.id,
      ),
    }));
  }

  /*
   * ------------------------------------------------------------------- hours
   */

  @Get('hours')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The full schedule, as the editor renders it.' })
  @ApiOkResponse({ type: ScheduleResponse })
  async schedule(@Param() params: BusinessParamDto): Promise<ScheduleResponse> {
    return translate(async () => {
      const row = await this.businesses.get(params.businessId);
      const { schedule, timezone } = await this.hours.scheduleOf(row);
      const openState = await this.hours.openState(row);
      return {
        weekly: schedule.weekly,
        special: schedule.special,
        holidays: schedule.holidays,
        closures: schedule.closures,
        timezone,
        openState: openState as ScheduleResponse['openState'],
      };
    });
  }

  @Put('hours')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Replace the regular weekly hours (`BIZ-1`).' })
  @ApiOkResponse({ description: 'The hours now held.' })
  async setHours(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetWeeklyHoursDto,
  ): Promise<{ hours: unknown }> {
    return translate(async () => ({
      hours: await this.hours.setWeeklyHours(params.businessId, body.hours as never, principal.id),
    }));
  }

  @Put('hours/timezone')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'The zone the listing’s clock runs on.' })
  @ApiNoContentResponse()
  async setTimezone(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetTimezoneDto,
  ): Promise<void> {
    await translate(async () =>
      this.hours.setTimezone(params.businessId, body.timezone, principal.id),
    );
  }

  @Put('hours/special')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Write one dated override (`BIZ-1` special/holiday hours).' })
  @ApiOkResponse({ type: SpecialHoursDto })
  async putSpecialHours(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SpecialHoursDto,
  ): Promise<unknown> {
    return translate(async () =>
      this.hours.putSpecialHours(params.businessId, body as never, principal.id),
    );
  }

  @Delete('hours/special/:date')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove one dated override.' })
  @ApiNoContentResponse()
  async removeSpecialHours(
    @CurrentUser() principal: Principal,
    @Param() params: SpecialHoursDateParamDto,
  ): Promise<void> {
    await translate(async () =>
      this.hours.removeSpecialHours(params.businessId, params.date, principal.id),
    );
  }

  @Put('hours/holiday-template')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Adopt (or drop) a holiday template.' })
  @ApiNoContentResponse()
  async adoptTemplate(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: AdoptHolidayTemplateDto,
  ): Promise<void> {
    await translate(async () =>
      this.hours.setHolidayTemplate(params.businessId, body.templateId, principal.id),
    );
  }

  /*
   * ---------------------------------------------------------------- closures
   */

  @Get('closures')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'This listing’s closure requests and their decisions.' })
  @ApiOkResponse({ type: [ClosureResponse] })
  async closures(@Param() params: BusinessParamDto): Promise<unknown[]> {
    return translate(async () => this.hours.closures(params.businessId));
  }

  /**
   * Feature map §7's "request closure/reopen" — the business half.
   *
   * The row lands at `requested` and changes nothing about whether the listing
   * is open. `/admin/business-closures/:id` is the approval.
   */
  @Post('closures')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Request a temporary or permanent closure.' })
  @ApiCreatedResponse({ type: ClosureResponse })
  async requestClosure(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: RequestClosureDto,
  ): Promise<unknown> {
    return translate(async () =>
      this.hours.requestClosure(
        params.businessId,
        {
          kind: body.kind,
          startsOn: body.startsOn,
          endsOn: body.endsOn,
          reason: body.reason ?? null,
        },
        principal.id,
      ),
    );
  }

  /**
   * §7's "request … reopen", the business half.
   *
   * The closure stays in force until an operator decides `reopened` — see
   * `HoursService.requestReopen`, which explains why a request is a timestamp
   * beside the status rather than a status of its own.
   *
   * Idempotent: asking twice answers 200 with the first request's timestamp
   * rather than 409, because a second press is somebody who did not see the
   * first one land.
   */
  @Post('closures/:closureId/reopen-request')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Ask for an approved closure to be lifted.' })
  @ApiOkResponse({ type: ClosureResponse })
  async requestReopen(
    @CurrentUser() principal: Principal,
    @Param() params: ClosureParamDto,
  ): Promise<unknown> {
    return translate(async () =>
      this.hours.requestReopen(params.businessId, params.closureId, principal.id),
    );
  }

  /*
   * ------------------------------------------------------------------- venue
   */

  /**
   * `BIZ-4`'s venue block.
   *
   * `@Requires('venue.book')` is what makes per-category eligibility real: the
   * class-level guard has already put this listing's categories on the request,
   * so PDD §6 step 3 refuses a dentist marking itself a venue with
   * `reason: 'mode'`. No code in this module knows what a dentist is.
   */
  @Put('venue')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Mark the listing available as a venue, with capacity, pricing and availability.',
    description:
      'Refused with `details.reason = "mode"` when this category is not venue-eligible ' +
      '(`TAX-4`, feature map §7 “Venue eligibility per category”).',
  })
  @ApiOkResponse({ description: 'The venue block now held.' })
  async setVenue(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetVenueCapabilityDto,
  ): Promise<{ venueCapable: boolean; venueCapacity: number | null }> {
    return translate(async () => {
      const row = await this.venues.setCapability(params.businessId, body as never, principal.id);
      return { venueCapable: row.venueCapable, venueCapacity: row.venueCapacity };
    });
  }

  /**
   * TASK-240 (`BIZ-8`, PRD §12 q1347): the venue types this listing offers and
   * the ones its categories let it add.
   */
  @Get('venue-types')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The venue types this listing offers, and those it may add.' })
  @ApiOkResponse({ description: '`VenueOffersView`.' })
  async venueTypes(@Param() params: BusinessParamDto): Promise<VenueOffersView> {
    return translate(async () => this.venueOffers.view(params.businessId));
  }

  /**
   * Replace the offered venue types. Each must be open to this listing's
   * categories, and its facility answers must fit the type's fields; every
   * problem comes back as a field error (`items.0.details.surface`).
   */
  @Put('venue-types')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Set the venue types this listing offers, with units and facility details.',
    description: 'Refused while the `venue_types` flag is off, or before the listing is a venue.',
  })
  @ApiOkResponse({ description: '`VenueOffersView`, as saved.' })
  async setVenueTypes(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetVenueTypesDto,
  ): Promise<VenueOffersView> {
    const parsed = VenueOffersWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translate(async () => {
      try {
        return await this.venueOffers.replace(params.businessId, parsed.data, principal.id);
      } catch (error) {
        if (error instanceof VenueOfferProblemsError) {
          throw new ValidationFailedException(error.fieldErrors);
        }
        throw error;
      }
    });
  }

  /**
   * TASK-241a/b (`RST-5`, PRD §12 q1348): the venue's courts, tables and rooms
   * and the spaces they stand on. Units for offers saved before they existed
   * are created on this read (with `venue_units` on).
   */
  @Get('venue-spaces')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The venue’s spaces and units (courts, tables, rooms).' })
  @ApiOkResponse({ description: '`VenueLayout`.' })
  async venueSpaces(@Param() params: BusinessParamDto): Promise<VenueLayout> {
    return translate(async () => this.venueUnits.layout(params.businessId));
  }

  /**
   * Replace the layout: spaces cut into cells and the units over them. A unit
   * left out is retired; each offered type's unit count follows. Every problem
   * is a field error (`units.2.cells`).
   */
  @Put('venue-spaces')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Lay the venue’s units out over shared spaces.',
    description: 'Refused while the `venue_shared_space` flag is off.',
  })
  @ApiOkResponse({ description: '`VenueLayout`, as saved.' })
  async setVenueSpaces(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetVenueLayoutDto,
  ): Promise<VenueLayout> {
    const parsed = VenueLayoutWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translate(async () => {
      try {
        return await this.venueUnits.replaceLayout(params.businessId, parsed.data, principal.id);
      } catch (error) {
        if (error instanceof VenueLayoutProblemsError) {
          throw new ValidationFailedException(error.fieldErrors);
        }
        throw error;
      }
    });
  }

  /**
   * TASK-285 (`BIZ-11`; PRD §12 q1498 (6)): describe one court — its sports,
   * indoor or not, VIP or regular, its surface. Labels the calendar shows;
   * not behind `venue_shared_space`, because a court of a plain offer has them.
   */
  @Put('venue-units/:unitId/details')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Describe one unit (court, lane, table): sports, indoor, VIP, surface.',
  })
  @ApiOkResponse({ description: '`VenueUnitDetails`, as saved.' })
  async setVenueUnitDetails(
    @CurrentUser() principal: Principal,
    @Param() params: VenueUnitParamDto,
    @Body() body: VenueUnitDetailsDto,
  ): Promise<VenueUnitDetails> {
    const parsed = VenueUnitDetailsWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    const saved = await this.venueUnits.setDetails(
      params.businessId,
      params.unitId,
      parsed.data,
      principal.id,
    );
    if (saved === undefined) throw new NotFoundException('No such unit at this venue.');
    return saved;
  }
}

/**
 * Domain refusals to HTTP.
 *
 * In one place rather than a `try` per handler, and mapped by *reason* rather
 * than by message: `not_found` is a 404, a conflict is a 409, everything else a
 * caller can fix is a 400. An unrecognised error is rethrown untouched so the
 * filter reports a 500 rather than this function guessing.
 */
async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof BusinessRejectedError ||
      error instanceof HoursRejectedError ||
      error instanceof VenueRejectedError
    ) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      if (error.reason === 'slug_taken' || error.reason === 'decided') {
        throw new ConflictException(error.message);
      }
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
