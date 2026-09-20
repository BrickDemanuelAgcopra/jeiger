/**
 * `/admin/sponsors` — the approval queue §25 gives the Super Admin
 * (P82 · `PAGE-1`; feature map §25 row 5, §40 *Enterprise & Networks ▸
 * Sponsors*).
 *
 * In `modules/group` rather than beside `/admin/business-posts`, because
 * `sponsors` is this module's table: a controller in the business module would
 * have had to inject `SponsorService` across the boundary, which is the one
 * thing CLAUDE.md's module rule forbids — and `composition-roots.test.ts`
 * caught it before a reviewer did.
 *
 * **The permissions are the ones the routes actually ask**, the P55 rule:
 * `permission.community.read` for the queue and `permission.community.manage`
 * for the decision — the non-mutating/mutating pair P55 introduced so the
 * Read-only Auditor can see a console at all.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { SponsorDecisionDto, SponsorQueueQueryDto } from '../../business/page/business-page.dto.js';
import { toSponsor, type SponsorView } from '../../business/page/business-page.views.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { SponsorService } from './sponsor.service.js';

const DEFAULT_PAGE = { limit: 20, offset: 0 } as const;

@ApiTags('admin-sponsors')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/sponsors', version: '1' })
export class AdminSponsorsController {
  constructor(private readonly sponsors: SponsorService) {}

  @Get()
  @RequiresPermission('permission.community.read')
  @ApiOperation({
    summary: 'The sponsor approval queue.',
    description: 'A sponsor ships `pending` and shows nobody until it is approved here.',
  })
  @ApiOkResponse({ description: 'The sponsors in that state, oldest first.' })
  async queue(
    @Query() query: SponsorQueueQueryDto,
  ): Promise<{ items: SponsorView[]; total: number }> {
    const { items, total } = await this.sponsors.listForReview(query.status ?? 'pending', {
      limit: query.limit ?? DEFAULT_PAGE.limit,
      offset: query.offset ?? DEFAULT_PAGE.offset,
    });
    return { items: items.map(toSponsor), total };
  }

  @Post(':sponsorId/decision')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.community.manage')
  @ApiOperation({
    summary: 'Approve, reject or remove a sponsor.',
    description:
      'The same transition machine the organizer’s own edit applies, so the two cannot reach ' +
      'states the other would refuse.',
  })
  @ApiOkResponse({ description: 'The sponsor.' })
  async decide(
    @Param('sponsorId', ParseUUIDPipe) sponsorId: string,
    @CurrentUser() principal: Principal,
    @Body() body: SponsorDecisionDto,
  ): Promise<SponsorView> {
    return toSponsor(
      await this.sponsors.decide(sponsorId, body.status, body.note ?? null, principal.id),
    );
  }
}
