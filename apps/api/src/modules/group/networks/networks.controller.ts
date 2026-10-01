/**
 * Pro Networks' routes (P100a · `NET-1`; feature map §27 row 2; ADR-135).
 *
 * | Route | Gate |
 * |---|---|
 * | `POST /networks` | `@Requires('network.create')` (flag `pro_networks`) |
 * | `GET /networks/:idOrSlug` | public when approved; its admins and Enterprise staff otherwise |
 * | `PATCH`, `DELETE /networks/:networkId`, `…/groups`, `…/admins`, `…/organizers` | `permission.network.manage` at the network |
 * | `GET /me/networks` | the caller's own grants |
 * | `GET /groups/:groupId/network-invitations`, `POST …/accept`, `…/decline`, `GET /groups/:groupId/network` (P100f), `POST /groups/:groupId/network/leave` | `permission.group.transfer` at the group — its Primary Organizer (q907) |
 *
 * Editing and running what you already made carries no `@Requires()` — the
 * event module's posture (P87b) — and each is `@RequiresPermission` at the
 * network, which the `@Requires` sweep accepts.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  GroupNetwork,
  MyNetworks,
  Network,
  NetworkInvitationList,
  NetworkLocalOrganizerList,
  NetworkMembership,
  NetworkMembershipList,
  RoleAssignment,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { GroupParamDto } from '../dto/group.dto.js';
import { GROUP_OWNER_PERMISSION, NETWORK_MANAGE } from './network.constants.js';
import {
  AddNetworkAdminDto,
  CreateNetworkDto,
  InviteNetworkGroupDto,
  NetworkAdminParamDto,
  NetworkGroupParamDto,
  NetworkInvitationParamDto,
  NetworkParamDto,
  NetworkSlugParamDto,
  UpdateNetworkDto,
} from './network.dto.js';
import { translateNetworkError } from './network.errors.js';
import { NetworkGroupsService } from './network-groups.service.js';
import { NetworkService } from './network.service.js';

const AT_NETWORK = { scopeParam: 'networkId' } as const;
const AT_GROUP = { scopeParam: 'groupId' } as const;

@ApiTags('networks')
@Controller({ path: 'networks', version: '1' })
export class NetworksController {
  constructor(
    private readonly networks: NetworkService,
    private readonly memberships: NetworkGroupsService,
  ) {}

  @Post()
  @ApiBearerAuth()
  @Requires('network.create')
  @ApiOperation({
    summary: 'Found a Pro Network (feature map §27 row 2).',
    description:
      'Lands `pending` until an administrator approves it; the founder becomes its first ' +
      'Network Admin. The profile follows the group rules (`group.slug_rules`, ' +
      '`group.name_max_length`, `group.max_social_links`, `group.allowed_domains`, ' +
      '`sponsor.url_policy`).',
  })
  @ApiCreatedResponse({ description: 'The network, as its admin sees it.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateNetworkDto,
  ): Promise<Network> {
    return translateNetworkError(async () => this.networks.create(body, principal.id));
  }

  @Get(':idOrSlug')
  @Public()
  @ApiOperation({
    summary: 'One network: its profile and its approved groups.',
    description: 'A network that is not approved is a 404 to anybody but its admins.',
  })
  @ApiOkResponse({ description: 'The network.' })
  @ApiNotFoundResponse({ description: 'No such network, or not one this viewer may see.' })
  async read(
    @Req() request: RequestWithPrincipal,
    @Param() params: NetworkSlugParamDto,
  ): Promise<Network> {
    return translateNetworkError(async () =>
      this.networks.read(params.idOrSlug, request.user ?? null),
    );
  }

  @Patch(':networkId')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({
    summary: 'Change the profile: name, URL, description, website, links, logo, header.',
    description: 'The logo and header must be the network’s own photos. `null` clears a field.',
  })
  @ApiOkResponse({ description: 'The network.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkParamDto,
    @Body() body: UpdateNetworkDto,
  ): Promise<Network> {
    return translateNetworkError(async () =>
      this.networks.update(params.networkId, body, principal.id),
    );
  }

  @Delete(':networkId')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Close the network.',
    description: 'Terminal. Every group in it, and every open invitation, is let go.',
  })
  @ApiNoContentResponse({ description: 'Closed.' })
  async close(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkParamDto,
  ): Promise<void> {
    await translateNetworkError(async () => this.networks.close(params.networkId, principal.id));
  }

  /* -------------------------------------------------------------- groups */

  @Get(':networkId/groups')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({ summary: 'Every group this network invited, holds or held.' })
  @ApiOkResponse({ description: 'Oldest invitation first.' })
  async groups(@Param() params: NetworkParamDto): Promise<NetworkMembershipList> {
    return translateNetworkError(async () => this.memberships.forNetwork(params.networkId));
  }

  @Post(':networkId/groups')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({
    summary: 'Invite a group into the network.',
    description:
      'The group’s Primary Organizer accepts or declines (PRD §12 q907); an invitation from ' +
      'somebody who is that group’s Primary Organizer joins at once. A group is in one network ' +
      'at a time (q906): 409 `in_other_network`.',
  })
  @ApiCreatedResponse({ description: 'The invitation, or the membership when it joined at once.' })
  async invite(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkParamDto,
    @Body() body: InviteNetworkGroupDto,
  ): Promise<NetworkMembership> {
    return translateNetworkError(async () =>
      this.memberships.invite(params.networkId, body.groupId, principal.id),
    );
  }

  @Delete(':networkId/groups/:groupId')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Withdraw an invitation, or take a group out of the network.' })
  @ApiNoContentResponse({ description: 'Removed.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkGroupParamDto,
  ): Promise<void> {
    await translateNetworkError(async () =>
      this.memberships.remove(params.networkId, params.groupId, principal.id),
    );
  }

  /* -------------------------------------------------------------- admins */

  @Get(':networkId/admins')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({ summary: 'The Network Admins.' })
  @ApiOkResponse({ description: 'The `network.admin` grants at this network.' })
  async admins(@Param() params: NetworkParamDto): Promise<RoleAssignment[]> {
    return translateNetworkError(async () => this.networks.admins(params.networkId));
  }

  @Post(':networkId/admins')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({
    summary: 'Make somebody a Network Admin.',
    description:
      'Bounded by `network.admins_max` (409 `too_many_admins`). A Network Admin holds every ' +
      'organizer verb the role carries at each group in the network while it is approved.',
  })
  @ApiCreatedResponse({ description: 'The grant.' })
  async addAdmin(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkParamDto,
    @Body() body: AddNetworkAdminDto,
  ): Promise<RoleAssignment> {
    return translateNetworkError(async () =>
      this.networks.addAdmin(params.networkId, body.userId, principal.id),
    );
  }

  @Delete(':networkId/admins/:assignmentId')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Take a Network Admin back.',
    description: 'Never the last one (409 `last_admin`).',
  })
  @ApiNoContentResponse({ description: 'Revoked.' })
  async removeAdmin(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkAdminParamDto,
  ): Promise<void> {
    await translateNetworkError(async () =>
      this.networks.removeAdmin(params.networkId, params.assignmentId, principal.id),
    );
  }

  @Get(':networkId/organizers')
  @ApiBearerAuth()
  @RequiresPermission(NETWORK_MANAGE, AT_NETWORK)
  @ApiOperation({
    summary: 'The local organizers: every organizer role at each group in the network (q908).',
  })
  @ApiOkResponse({ description: 'One row per grant.' })
  async organizers(@Param() params: NetworkParamDto): Promise<NetworkLocalOrganizerList> {
    return translateNetworkError(async () => this.networks.localOrganizers(params.networkId));
  }
}

@ApiTags('networks')
@ApiBearerAuth()
@Controller({ path: 'me/networks', version: '1' })
export class MeNetworksController {
  constructor(private readonly networks: NetworkService) {}

  @Get()
  @ApiOperation({ summary: 'The networks the caller administers, with what they may do there.' })
  @ApiOkResponse({ description: 'Sorted by name.' })
  async mine(@CurrentUser() principal: Principal): Promise<MyNetworks> {
    return this.networks.mine(principal.id);
  }
}

@ApiTags('networks')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId', version: '1' })
export class GroupNetworkController {
  constructor(private readonly memberships: NetworkGroupsService) {}

  @Get('network-invitations')
  @RequiresPermission(GROUP_OWNER_PERMISSION, AT_GROUP)
  @ApiOperation({ summary: 'Invitations from networks waiting on this group.' })
  @ApiOkResponse({ description: 'Oldest first.' })
  async invitations(@Param() params: GroupParamDto): Promise<NetworkInvitationList> {
    return this.memberships.invitationsFor(params.groupId);
  }

  @Post('network-invitations/:invitationId/accept')
  @RequiresPermission(GROUP_OWNER_PERMISSION, AT_GROUP)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Join the network that invited this group.',
    description:
      'Only the group’s Primary Organizer (q907). The network’s admins then hold their ' +
      'organizer verbs here while the network is approved (ADR-135).',
  })
  @ApiOkResponse({ description: 'The membership.' })
  async accept(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkInvitationParamDto,
  ): Promise<NetworkMembership> {
    return translateNetworkError(async () =>
      this.memberships.accept(params.groupId, params.invitationId, principal.id),
    );
  }

  @Post('network-invitations/:invitationId/decline')
  @RequiresPermission(GROUP_OWNER_PERMISSION, AT_GROUP)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline a network’s invitation.' })
  @ApiOkResponse({ description: 'The declined invitation.' })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkInvitationParamDto,
  ): Promise<NetworkMembership> {
    return translateNetworkError(async () =>
      this.memberships.decline(params.groupId, params.invitationId, principal.id),
    );
  }

  @Get('network')
  @RequiresPermission(GROUP_OWNER_PERMISSION, AT_GROUP)
  @ApiOperation({
    summary: 'The network this group is in now, or none.',
    description: 'What the group console draws its "leave" control on (P100f).',
  })
  @ApiOkResponse({ description: '`{ membership }`, `null` when the group is in no network.' })
  async network(@Param() params: GroupParamDto): Promise<GroupNetwork> {
    return this.memberships.networkOf(params.groupId);
  }

  @Post('network/leave')
  @RequiresPermission(GROUP_OWNER_PERMISSION, AT_GROUP)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take this group out of its network.' })
  @ApiNoContentResponse({ description: 'Left.' })
  async leave(@CurrentUser() principal: Principal, @Param() params: GroupParamDto): Promise<void> {
    await translateNetworkError(async () => this.memberships.leave(params.groupId, principal.id));
  }
}
