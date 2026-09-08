/**
 * `/api/v1/profile-fields` — what a client renders a profile form from
 * (`PROF-3`).
 *
 * One read, and the only interesting thing about it is where the country comes
 * from: `request.geo`, which `GeoContextMiddleware` writes, and **not** a query
 * parameter. `PROF-3`'s region availability is a rule about what may be
 * collected where; a caller who could name their own country could ask for the
 * field set of a jurisdiction that offers more, which is precisely what the
 * rule exists to stop.
 *
 * `@Public()`, because the sign-up flow renders this form before there is an
 * account — and because the response contains no personal data at all, only the
 * catalogue.
 */

import { Controller, Get, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { ProfileFieldForCountryResponse } from '../dto/profile-field.dto.js';
import { ProfileFieldService, type ProfileFieldForCountry } from './profile-field.service.js';

/** The slice of the request this reads — the shape `EntitlementRequest` uses. */
interface GeoAwareRequest {
  geo?: { country?: string };
}

@ApiTags('profile-fields')
@Public()
@Controller({ path: 'profile-fields', version: '1' })
export class ProfileFieldsController {
  constructor(private readonly fields: ProfileFieldService) {}

  @Get()
  @ApiOperation({
    summary: 'The profile fields this caller is offered, and which they must answer.',
    description:
      'Region rules are already applied: a field hidden here is **absent**, not flagged, and ' +
      '`required` carries the catalogue flag or a `requiredIn` rule for this country. Both ' +
      'unknowns fail closed — an allow-listed field is hidden from a caller whose country the ' +
      'request could not establish, and a `requiredIn` field is still required of one.',
  })
  @ApiOkResponse({ type: [ProfileFieldForCountryResponse] })
  async list(@Req() request: GeoAwareRequest): Promise<ProfileFieldForCountry[]> {
    return this.fields.forCountry(request.geo?.country);
  }
}
