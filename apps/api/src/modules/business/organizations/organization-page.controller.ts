/**
 * `GET /organization-pages/:organizationId` — a brand's public page and its
 * store locator (TASK-336 · `ADS-5`, PRD §12 q973).
 *
 * `@Public()`, and its own path rather than one under `/organizations`: that
 * controller is the console's, with a member check on every read, and a
 * visitor's route beside it is how a console read ends up answered by the
 * public one (P82b).
 *
 * `?lat=&lng=` orders the locations nearest first. The point is used for this
 * answer and kept nowhere.
 */

import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  OrganizationPageQuerySchema,
  type ListingOrganization,
  type OrganizationPage,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { asSubmitted } from '../../../common/dto/as-submitted.js';
import {
  OrganizationPageListingParamDto,
  OrganizationPageParamDto,
  OrganizationPageQueryDto,
} from './organization.dto.js';
import { OrganizationPageService } from './organization-page.service.js';

@ApiTags('organizations')
@Controller({ path: 'organization-pages', version: '1' })
export class OrganizationPageController {
  constructor(private readonly pages: OrganizationPageService) {}

  @Public()
  @Get('by-listing/:businessId')
  @ApiOperation({
    summary: 'The brand a listing is a live location of, when the brand has more than one.',
  })
  @ApiOkResponse({ description: '`ListingOrganization`.' })
  @ApiNotFoundResponse({
    description: 'The listing is not a location of a live brand with others.',
  })
  async ofListing(@Param() params: OrganizationPageListingParamDto): Promise<ListingOrganization> {
    const found = await this.pages.ofListing(params.businessId);
    if (found === null) throw new NotFoundException('This listing is not part of a brand.');
    return found;
  }

  @Public()
  @Get(':organizationId')
  @ApiOperation({
    summary: 'An organization’s public page: its name, its words and its live locations.',
    description:
      'With `lat` and `lng` the locations are nearest first, each with its distance; without, by name.',
  })
  @ApiOkResponse({ description: '`OrganizationPage`.' })
  @ApiNotFoundResponse({ description: 'No such organization is live.' })
  async page(
    @Param() params: OrganizationPageParamDto,
    @Query() query: OrganizationPageQueryDto,
  ): Promise<OrganizationPage> {
    const parsed = OrganizationPageQuerySchema.safeParse(asSubmitted(query));
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'The request is not valid.');
    }
    const origin =
      parsed.data.lat === undefined || parsed.data.lng === undefined
        ? null
        : { latitude: parsed.data.lat, longitude: parsed.data.lng };
    const page = await this.pages.pageOf(params.organizationId, origin);
    if (page === null) throw new NotFoundException('There is no such organization.');
    return page;
  }
}
