/**
 * `/api/v1/me/dating/candidates` — the candidate page (`DATE-2`; PDD §10).
 *
 * A read: ids and distances only, in the engine's order, with a cursor. P66's
 * swipe feed is built over it and hydrates a card from the profile; no
 * profile content crosses here.
 *
 * Date Mode off is a 403 `{ reason: 'mode' }`, the same word `can()` uses for
 * the gated `dating.*` keys, so a client renders one sentence for both. No
 * home location is a 200 with `reason: 'no_location'`: there is nothing to
 * be near, and that is a state the settings screen fixes, not a refusal.
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { DEFAULT_PAGE_SIZE } from '@jeiger/contracts';

import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import { DatingCandidatePageResponse, DatingCandidatesQueryDto } from '../dto/dating.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { CandidateEngine } from './candidate-engine.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating/candidates', version: '1' })
export class MeDatingCandidatesController {
  constructor(private readonly engine: CandidateEngine) {}

  @Get()
  @ApiOperation({
    summary: 'People for you, ranked (DATE-2).',
    description:
      'Nearest eligible people, filtered by your saved filters (a premium tier you no longer ' +
      'hold is dropped, not refused), ranked by `dating.weights` with Premium+ priority and ' +
      'fast-track likes, in an order that is stable for you for the day. `relaxed` marks people ' +
      'outside your filters shown because you ran out. Ids and distances only.',
  })
  @ApiOkResponse({ type: DatingCandidatePageResponse })
  @ApiForbiddenResponse({ description: 'Date Mode is off (`reason: "mode"`).' })
  @ApiServiceUnavailableResponse({
    description: 'The people index or the block list is unreachable.',
  })
  async page(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: DatingCandidatesQueryDto,
  ): Promise<DatingCandidatePageResponse> {
    return translateDatingError(async () =>
      this.engine.page(actorOf(principal, request), {
        cursor: query.cursor,
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
      }),
    );
  }
}
