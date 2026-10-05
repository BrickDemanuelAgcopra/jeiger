/**
 * `/api/v1/me/data-licensing/consent` — a person's answer to "may my activity
 * be counted in licensed, anonymised datasets?" (TASK-106d · `MON-3`; feature
 * map §39 "consent rules"; the settings screens are TASK-106r/h).
 *
 * No `@Requires()`, waived `self-service`: this is a data-protection choice
 * about the account's own activity, and a plan that could withhold it would be
 * selling the ability to say no. The flag does not gate it either — an answer
 * given while licensing is switched off is the answer when it is switched on.
 */

import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DataLicensingConsentWriteSchema, type DataLicensingConsent } from '@jeiger/contracts';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { DataConsentService } from './data-consent.service.js';
import { DataConsentDto } from './data-licensing.dto.js';
import { parse } from './data-licensing.http.js';

@ApiTags('me/data-licensing')
@ApiBearerAuth()
@Controller({ path: 'me/data-licensing', version: '1' })
export class MeDataLicensingController {
  constructor(private readonly consent: DataConsentService) {}

  @Get('consent')
  @ApiOperation({
    summary: 'Whether my activity may be counted in licensed datasets, and the rule that applies.',
  })
  @ApiOkResponse({ description: 'A `DataLicensingConsent`.' })
  async get(@CurrentUser() principal: Principal): Promise<DataLicensingConsent> {
    return this.consent.of(principal.id);
  }

  @Put('consent')
  @ApiOperation({ summary: 'Say yes or no to being counted in licensed, anonymised datasets.' })
  @ApiOkResponse({ description: 'The `DataLicensingConsent` now in force.' })
  async set(
    @CurrentUser() principal: Principal,
    @Body() body: DataConsentDto,
  ): Promise<DataLicensingConsent> {
    const input = parse(DataLicensingConsentWriteSchema, body);
    return this.consent.set(principal.id, input.granted);
  }
}
