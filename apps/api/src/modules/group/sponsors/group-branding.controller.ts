/**
 * A group's branding and its sponsors, from the organizer console
 * (P82 · `PAGE-1`; feature map §25 rows 4 and 5).
 *
 * Both sit on `permission.group.edit` — §10's own key, whose description reads
 * "Name, description, cover, logo, location, topics, category, links and
 * sponsors" — and both are gated by the plan cell §29 names:
 * `@Requires('branding')` for the logo and the website, `@Requires('sponsors')`
 * for a sponsor.
 *
 * **Neither key is in the permission's `gates`, and that is correct.** PDD §6
 * step 5 gates only keys whose plan audience is exactly `['business']`;
 * `branding` is business *and* organizer and `sponsors` is organizer-only, so
 * step 5 allows them for everyone and the two decorators do the whole job —
 * `@RequiresPermission` says who, `@Requires` says whether the plan sells it.
 *
 * **Clearing and removing are never gated**: a group whose plan lapsed must
 * still be able to take its own logo and its own sponsors down.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { ReorderDto, SponsorWriteDto } from '../../business/page/business-page.dto.js';
import { toSponsor, type SponsorView } from '../../business/page/business-page.views.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { WithGroupContext } from '../organizer-context.guard.js';
import { GroupBrandingDto } from './group-branding.dto.js';
import { GroupBrandingService } from './group-branding.service.js';
import { SponsorService } from './sponsor.service.js';

const EDIT = 'permission.group.edit' as const;
const SCOPE = { scopeParam: 'groupId' } as const;

@ApiTags('group-branding')
@ApiBearerAuth()
@WithGroupContext()
@Controller({ path: 'groups/:groupId', version: '1' })
export class GroupBrandingController {
  constructor(
    private readonly branding: GroupBrandingService,
    private readonly sponsors: SponsorService,
  ) {}

  /* --------------------------------------------------------- branding */

  @Patch('branding')
  @RequiresPermission(EDIT, SCOPE)
  @Requires('branding')
  @ApiOperation({
    summary: 'The group’s logo and website.',
    description:
      '§25 row 4. The name, description, cover and social links are P42’s and are **not** gated ' +
      '— a group with no plan still has a name.',
  })
  @ApiOkResponse({ description: 'What the page now carries.' })
  async setBranding(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @CurrentUser() principal: Principal,
    @Body() body: GroupBrandingDto,
  ): Promise<{ logoMediaId: string | null; websiteUrl: string | null }> {
    return this.branding.set(groupId, body, principal.id);
  }

  @Delete('branding')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(EDIT, SCOPE)
  @ApiOperation({
    summary: 'Clear the logo and the website.',
    description: 'Never gated: a lapsed group must be able to take its own branding down.',
  })
  @ApiNoContentResponse()
  async clearBranding(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await this.branding.clear(groupId, principal.id);
  }

  /* --------------------------------------------------------- sponsors */

  @Get('sponsors')
  @RequiresPermission(EDIT, SCOPE)
  @ApiOperation({
    summary: 'This group’s sponsors, waiting ones included.',
    description: 'The organizer sees the queue and the reasons; a visitor sees only approved ones.',
  })
  @ApiOkResponse({ description: 'The sponsors, in the group’s order.' })
  async listSponsors(
    @Param('groupId', ParseUUIDPipe) groupId: string,
  ): Promise<{ items: SponsorView[] }> {
    const rows = await this.sponsors.listForOwner('group', groupId);
    return { items: rows.map(toSponsor) };
  }

  @Post('sponsors')
  @RequiresPermission(EDIT, SCOPE)
  @Requires('sponsors')
  @ApiOperation({
    summary: 'Add a sponsor.',
    description:
      'It ships `pending` and shows nobody until an administrator approves it — §25 gives the ' +
      'Super Admin "Approve", and a logo on a page other people’s members read needs a second reader.',
  })
  @ApiOkResponse({ description: 'The sponsor, waiting for approval.' })
  async addSponsor(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @CurrentUser() principal: Principal,
    @Body() body: SponsorWriteDto,
  ): Promise<SponsorView> {
    const row = await this.sponsors.create(
      'group',
      groupId,
      {
        name: body.name,
        logoMediaId: body.logoMediaId,
        url: body.url ?? null,
        description: body.description ?? null,
      },
      principal.id,
    );
    return toSponsor(row);
  }

  /**
   * Declared **before** `sponsors/:sponsorId`, and a test asserts the order.
   *
   * Nest matches in declaration order, so a parameterised route declared first
   * swallows every literal beside it — `order` would arrive as a `sponsorId`
   * and fail the uuid pipe. The P54 rule.
   */
  @Put('sponsors/order')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(EDIT, SCOPE)
  @ApiOperation({ summary: 'Reorder the sponsors.' })
  @ApiNoContentResponse()
  async reorderSponsors(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Body() body: ReorderDto,
  ): Promise<void> {
    await this.sponsors.reorder('group', groupId, body.ids);
  }

  @Put('sponsors/:sponsorId')
  @RequiresPermission(EDIT, SCOPE)
  @Requires('sponsors')
  @ApiOperation({
    summary: 'Edit a sponsor.',
    description:
      'Changing the name, the logo or the link puts an approved sponsor back in the queue — ' +
      'otherwise an approved row could quietly become a different sponsor.',
  })
  @ApiOkResponse({ description: 'The sponsor.' })
  async updateSponsor(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Param('sponsorId', ParseUUIDPipe) sponsorId: string,
    @Body() body: SponsorWriteDto,
  ): Promise<SponsorView> {
    await this.sponsors.assertBelongsTo(sponsorId, 'group', groupId);
    const row = await this.sponsors.update(sponsorId, {
      name: body.name,
      logoMediaId: body.logoMediaId,
      url: body.url ?? null,
      description: body.description ?? null,
    });
    return toSponsor(row);
  }

  @Delete('sponsors/:sponsorId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(EDIT, SCOPE)
  @ApiOperation({
    summary: 'Remove a sponsor.',
    description: 'Never gated, for the reason clearing the logo is not.',
  })
  @ApiNoContentResponse()
  async removeSponsor(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Param('sponsorId', ParseUUIDPipe) sponsorId: string,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await this.sponsors.assertBelongsTo(sponsorId, 'group', groupId);
    await this.sponsors.decide(sponsorId, 'removed', null, principal.id);
  }
}
