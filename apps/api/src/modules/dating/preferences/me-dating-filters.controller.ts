/**
 * `/api/v1/me/dating/filters` — feature map §15's filters (`DATE-2`).
 *
 * Two write routes, named after the gate each one asks for (the P54 rule):
 *
 * - `PUT /me/dating/filters` — the **basic** filters, with no `@Requires()`.
 *   A self-service preference with no catalogued feature key: a plan that
 *   could withhold a distance or an age band would be selling the feed
 *   itself. It is waived `self-service` in `test/requires-sweep.e2e.test.ts`,
 *   with `MeDatingModeController`, and this comment is the decision the sweep
 *   requires the controller to document.
 * - `PUT /me/dating/filters/advanced` — the **premium** filters, behind
 *   `@Requires('filters.advanced')`: a Free account answers 403
 *   `{ reason: 'plan' }` here, before any body is read. `ethnicity` in the
 *   body is asked again inside the service through `filters.ethnicity`,
 *   whose region is `eligibility_rules`.
 */

import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import type { DatingActor } from '../dating.types.js';
import {
  DatingAdvancedFiltersDto,
  DatingBasicFiltersDto,
  DatingFiltersViewResponse,
} from '../dto/dating.dto.js';
import { DatingFiltersService } from './dating-filters.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

export function actorOf(principal: Principal, request: ActorRequest): DatingActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request) };
}

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating/filters', version: '1' })
export class MeDatingFiltersController {
  constructor(private readonly filters: DatingFiltersService) {}

  @Get()
  @ApiOperation({
    summary:
      'Your dating filters, the fields you may filter on, and which tiers you hold (DATE-2).',
    description:
      '`fields` lists the advanced (premium) filters and, where available, the ethnicity filter, ' +
      'with their options for your country. `access` says whether each tier is yours, with the ' +
      '`can()` reason when it is not. `seeking` is your profile’s "who I want to date" answer.',
  })
  @ApiOkResponse({ type: DatingFiltersViewResponse })
  async view(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingFiltersViewResponse> {
    return translateDatingError(async () => this.filters.view(actorOf(principal, request)));
  }

  @Put()
  @ApiOperation({
    summary:
      'Save your basic filters: age, distance, verified, languages, similar interests (DATE-2).',
    description:
      'Self-service — no plan gates a distance. Language keys are checked against the `languages` ' +
      'field’s options; an unknown one is a 400 with `fieldErrors`.',
  })
  @ApiOkResponse({ type: DatingFiltersViewResponse })
  @ApiBadRequestResponse({ description: 'A malformed filter, as `fieldErrors`.' })
  async updateBasic(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: DatingBasicFiltersDto,
  ): Promise<DatingFiltersViewResponse> {
    return translateDatingError(async () =>
      this.filters.saveBasic(actorOf(principal, request), body),
    );
  }

  @Put('advanced')
  @Requires('filters.advanced')
  @ApiOperation({
    summary: 'Save your advanced filters (DATE-2, `filters.advanced`).',
    description:
      'Keyed by profile-field key; only fields the catalogue marks premium are accepted, plus ' +
      '`ethnicity` where `filters.ethnicity` allows it — a refusal there carries the pipeline’s ' +
      'reason (`geo` outside its markets). A field that is not a filter, a wrong shape for its ' +
      'type or an option it does not offer is a 400 with `fieldErrors`.',
  })
  @ApiOkResponse({ type: DatingFiltersViewResponse })
  @ApiBadRequestResponse({ description: 'A malformed filter, as `fieldErrors`.' })
  @ApiForbiddenResponse({
    description: 'Your plan does not include advanced filters (`reason: "plan"`).',
  })
  async updateAdvanced(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: DatingAdvancedFiltersDto,
  ): Promise<DatingFiltersViewResponse> {
    return translateDatingError(async () =>
      this.filters.saveAdvanced(actorOf(principal, request), body.filters),
    );
  }
}
