/**
 * A Pro Network's sponsors (P100b · `NET-1`; feature map §25 row 5
 * "Sponsors (group / network / global)", §27 row 2 "sponsors").
 *
 * The group's routes (`GroupBrandingController`, P82) at the network's scope,
 * and deliberately the same in every other respect — one `SponsorService`, one
 * queue at `/admin/sponsors`, one `sponsor.url_policy`, one
 * `sponsor.max_per_scope`:
 *
 * - **who** is `permission.network.manage` at the network — the Network
 *   Admin's own verb. `permission.group.edit`, which the role also carries,
 *   is a group's key and the network is not a group;
 * - **whether the plan sells it** is `@Requires('sponsors')` on the caller, as
 *   on a group, where any organizer holding the verb may add one;
 * - a sponsor ships `pending` and shows nobody until an administrator approves
 *   it; editing what was approved returns it to the queue;
 * - listing, reordering and removing are **never gated**, so a network whose
 *   plan lapsed can still take its own sponsors down.
 *
 * What a visitor sees is the network page's read (`GET /networks/:idOrSlug`),
 * which carries the approved ones — see `NetworkService.sponsorStrip`.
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
import { WithNetworkContext } from '../organizer-context.guard.js';
import { SponsorService } from '../sponsors/sponsor.service.js';
import { NETWORK_MANAGE } from './network.constants.js';

const AT_NETWORK = { scopeParam: 'networkId' } as const;

@ApiTags('networks')
@ApiBearerAuth()
@WithNetworkContext()
@Controller({ path: 'networks/:networkId/sponsors', version: '1' })
export class NetworkSponsorsController {
  constructor(private readonly sponsors: SponsorService) {}

  @Get()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({
    summary: 'This network’s sponsors, waiting ones included.',
    description: 'The admins see the queue and the reasons; a visitor sees only approved ones.',
  })
  @ApiOkResponse({ description: 'The sponsors, in the network’s order.' })
  async list(
    @Param('networkId', ParseUUIDPipe) networkId: string,
  ): Promise<{ items: SponsorView[] }> {
    const rows = await this.sponsors.listForOwner('network', networkId);
    return { items: rows.map(toSponsor) };
  }

  @Post()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @Requires('sponsors')
  @ApiOperation({
    summary: 'Add a sponsor.',
    description:
      'It ships `pending` and shows nobody until an administrator approves it at ' +
      '`/admin/sponsors` — the group’s rule (§25 row 5).',
  })
  @ApiOkResponse({ description: 'The sponsor, waiting for approval.' })
  async add(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @CurrentUser() principal: Principal,
    @Body() body: SponsorWriteDto,
  ): Promise<SponsorView> {
    const row = await this.sponsors.create(
      'network',
      networkId,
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
   * Declared **before** `:sponsorId`, and a test asserts the order: Nest
   * matches in declaration order, so the parameterised route would swallow
   * `order` (the P54 rule).
   */
  @Put('order')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({ summary: 'Reorder the sponsors.' })
  @ApiNoContentResponse()
  async reorder(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @Body() body: ReorderDto,
  ): Promise<void> {
    await this.sponsors.reorder('network', networkId, body.ids);
  }

  @Put(':sponsorId')
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @Requires('sponsors')
  @ApiOperation({
    summary: 'Edit a sponsor.',
    description:
      'Changing the name, the logo or the link puts an approved sponsor back in the queue.',
  })
  @ApiOkResponse({ description: 'The sponsor.' })
  async update(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @Param('sponsorId', ParseUUIDPipe) sponsorId: string,
    @Body() body: SponsorWriteDto,
  ): Promise<SponsorView> {
    await this.sponsors.assertBelongsTo(sponsorId, 'network', networkId);
    const row = await this.sponsors.update(sponsorId, {
      name: body.name,
      logoMediaId: body.logoMediaId,
      url: body.url ?? null,
      description: body.description ?? null,
    });
    return toSponsor(row);
  }

  @Delete(':sponsorId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({
    summary: 'Remove a sponsor.',
    description: 'Never gated: a network whose plan lapsed can still take its sponsors down.',
  })
  @ApiNoContentResponse()
  async remove(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @Param('sponsorId', ParseUUIDPipe) sponsorId: string,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await this.sponsors.assertBelongsTo(sponsorId, 'network', networkId);
    await this.sponsors.decide(sponsorId, 'removed', null, principal.id);
  }
}
