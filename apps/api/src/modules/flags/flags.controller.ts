/**
 * `GET /api/v1/flags/evaluate` — the caller's own resolved flags (`FLAG-1`).
 *
 * One endpoint with one job: tell this client which features to show. Every
 * JEIGER surface needs it — `apps/web`'s server components, `apps/mobile` at
 * launch, `apps/business` — and PDD §6 says the client gate and the API guard
 * must return the same decision, so both sides have to be reading the same
 * resolution.
 *
 * **It returns booleans and nothing else** (P08's acceptance criterion). No
 * state, no `rollout_pct`, no `targeting_json`. That is a security boundary, not
 * tidiness: targeting rules name plan ids, group ids and cohort user ids, and
 * they describe the shape of unreleased features. A client learns *that* it may
 * see something, never *why*.
 *
 * **`@Public()`.** The masonry home feed is gated by `masonry_home_v2` and is
 * the landing page for signed-out visitors, so an endpoint that required a token
 * could not answer the question it exists for. An anonymous caller gets the
 * conservative answer: `beta` and `rollout` flags resolve off because there is
 * no identity to place in a cohort or a bucket. The default throttle bucket
 * applies (300/min), which is far above one call per page load.
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildFlagContext, type FlagRequestContext } from './flag-context.js';
import { EvaluateFlagsQueryDto, FlagEvaluationResponse } from './dto/flags.dto.js';
import { FlagsService } from './flags.service.js';

@ApiTags('flags')
@Controller({ path: 'flags', version: '1' })
export class FlagsController {
  constructor(private readonly flags: FlagsService) {}

  @Public()
  @Get('evaluate')
  @ApiOperation({
    summary: 'Every feature flag, resolved for the caller.',
    description:
      'Returns booleans only. Targeting rules, rollout percentages and flag states are never ' +
      'exposed: they name plan, group and cohort identifiers and describe unreleased features. ' +
      'Anonymous callers resolve beta and rollout flags to false — there is no identity to ' +
      'place in a cohort or a bucket.',
  })
  @ApiOkResponse({ type: FlagEvaluationResponse })
  async evaluate(
    @Req() request: FlagRequestContext,
    @Query() query: EvaluateFlagsQueryDto,
  ): Promise<FlagEvaluationResponse> {
    const context = buildFlagContext(request, {
      platform: query.platform,
      device: query.device,
    });

    return { flags: await this.flags.evaluateAll(context) };
  }
}
