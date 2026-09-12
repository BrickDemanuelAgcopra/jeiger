/**
 * `GET /api/v1/me/can?keys=…` — the batch gate every JEIGER surface renders
 * from (`PLAN-2`, PDD §6, §14).
 *
 * PDD §6 requires that the client gate and the API guard return **the same
 * `Decision`**, and this endpoint is how that is arranged: it is the same
 * `EntitlementResolver` `@Requires()` runs, called with `consume: false`. A
 * screen therefore cannot show a button the mutation behind it will refuse, and
 * cannot hide one the mutation would have allowed.
 *
 * **It never consumes.** A dashboard resolves a dozen capabilities on every
 * render; spending a SuperSwipe to decide whether to grey out a button would be
 * absurd. `canAll` does not take the option, so this is a property of the
 * method rather than of the call site.
 *
 * **Batch, not one endpoint per key.** A page with twenty gated controls is
 * twenty round trips otherwise, on first paint, before anything is drawn. The
 * 50-key ceiling is the same number `CanQuerySchema` states, so the client SDK
 * chunks against exactly what the server accepts.
 *
 * **It is authenticated.** Unlike `/flags/evaluate`, which is `@Public()`
 * because the masonry home feed is the landing page for signed-out visitors,
 * every answer here depends on who is asking: the plans they hold, the roles
 * they carry, the allowance they have left. An anonymous caller's answer would
 * be "denied, plan" for everything, which is a response not worth an endpoint.
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { buildEntitlementContext } from './entitlement-context.js';
import { EntitlementResolver } from './entitlement-resolver.service.js';
import { CanQueryDto, CanResponseDto } from './dto/can.dto.js';
import type { GatedRequest } from './requires.guard.js';

@ApiTags('entitlement')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeCanController {
  constructor(private readonly resolver: EntitlementResolver) {}

  @Get('can')
  @ApiOperation({
    summary: 'Resolve capabilities for the caller, for UI gating.',
    description:
      'Runs the PDD §6 pipeline — flag, geo, mode, plan, role, quota — for each requested key ' +
      'and returns the same Decision the API guard would. It never consumes a quota: the ' +
      'remaining allowance is reported, not spent. A plan refusal carries the plan slug to ' +
      'offer; a quota refusal carries when the allowance refills.',
  })
  @ApiOkResponse({ type: CanResponseDto })
  @ApiUnauthorizedResponse({ description: 'No or invalid access token.' })
  async can(@Req() request: GatedRequest, @Query() query: CanQueryDto): Promise<CanResponseDto> {
    const decisions = await this.resolver.canAll(buildEntitlementContext(request), query.keys);
    return { decisions };
  }
}
