/**
 * `/api/v1/affiliate-clicks` — following an affiliate link, and claiming the
 * click once signed in (TASK-106c · `MON-4`; feature map §39 "tracking codes,
 * cookie windows").
 *
 * - `POST /affiliate-clicks` is **public** (waived `beacon`): a visitor
 *   follows a link before anybody knows who they are. Its only credential is
 *   the tracking code, so it sits in the token-guessing bucket
 *   (`InvitationThrottle`). A signed-in visitor's token is still read (the
 *   guard attaches a principal on a public route when one is sent), and the
 *   click is claimed for them in the same call.
 * - `POST /affiliate-clicks/:clickId/claim` binds a click the client kept to
 *   the signed-in account (waived `universal`: every account may be the one
 *   who followed a link). It answers 204 whatever happened, so a click id
 *   cannot be probed for whose it is (q1112).
 *
 * Neither carries `@Requires()`: §29's matrix sells no tier of following a
 * link, and the program's switch (`affiliates`) is asked in the service.
 *
 * An impersonating administrator claims nothing: a click bound during
 * impersonation would credit a partner with a purchase the person never chose
 * to make through its link.
 */

import { Body, Controller, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AffiliateClickInputSchema, type AffiliateClick } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { buildRequestContext } from '../../identity/request-context.js';
import { AffiliateClicksService } from './affiliate-clicks.service.js';
import { AffiliateClickDto, ClickIdParamDto } from './affiliates.dto.js';
import { parse, run } from './affiliates.http.js';

type ClickRequest = RequestWithPrincipal & {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
};

@ApiTags('affiliate-clicks')
@Controller({ path: 'affiliate-clicks', version: '1' })
export class AffiliateClicksController {
  constructor(private readonly clicks: AffiliateClicksService) {}

  @Post()
  @Public()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Follow an affiliate link: where it goes, and the click id to keep until sign-in.',
  })
  @ApiCreatedResponse({ description: 'An `AffiliateClick`.' })
  @ApiForbiddenResponse({ description: 'The program is switched off here (`reason: flag`).' })
  @ApiNotFoundResponse({ description: '`unknown_code`: no link can be followed with this code.' })
  async click(
    @Req() request: ClickRequest,
    @Body() body: AffiliateClickDto,
  ): Promise<AffiliateClick> {
    const input = parse(AffiliateClickInputSchema, body);
    const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
    return run(async () => {
      const click = await this.clicks.click(input, { ip: client.ip });
      const principal = request.user;
      if (principal !== undefined && principal.impersonatedBy === null) {
        await this.clicks.claim(click.clickId, principal.id);
      }
      return click;
    });
  }

  @Post(':clickId/claim')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Bind a kept click to the signed-in account (first claim wins).' })
  @ApiNoContentResponse({ description: 'Whatever happened — a click cannot be probed.' })
  async claim(
    @CurrentUser() principal: Principal,
    @Param() params: ClickIdParamDto,
  ): Promise<void> {
    // An administrator acting as somebody never buys as them, so never claims for them.
    if (principal.impersonatedBy !== null) return;
    await this.clicks.claim(params.clickId, principal.id);
  }
}
