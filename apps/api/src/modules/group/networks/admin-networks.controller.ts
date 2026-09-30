/**
 * §27's Super Admin column for Pro Networks — "Approve/manage" (P100a ·
 * `NET-1`). Reading is `permission.enterprise.read` (non-mutating, so the
 * Read-only Auditor sees the queue); deciding is `permission.enterprise.manage`
 * and audited inside the decision's transaction. The console is TASK-100g.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdminNetwork, AdminNetworkList } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdminNetworkListQueryDto, NetworkDecisionDto, NetworkParamDto } from './network.dto.js';
import { translateNetworkError } from './network.errors.js';
import { NetworkService } from './network.service.js';

const READ = 'permission.enterprise.read';
const MANAGE = 'permission.enterprise.manage';
const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/networks', version: '1' })
export class AdminNetworksController {
  constructor(private readonly networks: NetworkService) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every Pro Network, newest first, optionally one status.' })
  @ApiOkResponse({ description: 'A keyset page.' })
  async list(@Query() query: AdminNetworkListQueryDto): Promise<AdminNetworkList> {
    return translateNetworkError(async () =>
      this.networks.adminList(query.status, query.cursor, query.limit ?? DEFAULT_LIMIT),
    );
  }

  @Get(':networkId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One network, with who founded it and who decided.' })
  @ApiOkResponse({ description: 'The network.' })
  async read(@Param() params: NetworkParamDto): Promise<AdminNetwork> {
    return translateNetworkError(async () => this.networks.adminRead(params.networkId));
  }

  @Post(':networkId/decision')
  @RequiresPermission(MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve, reject, suspend or reinstate a network (feature map §27).',
    description:
      '`approve`/`reject` from `pending`, `suspend` from `approved`, `reinstate` from ' +
      '`suspended`; anything else is 409. A suspended network’s admins reach none of its ' +
      'groups until it is reinstated (ADR-135).',
  })
  @ApiOkResponse({ description: 'The network after the decision.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: NetworkParamDto,
    @Body() body: NetworkDecisionDto,
  ): Promise<AdminNetwork> {
    return translateNetworkError(async () =>
      this.networks.decide(params.networkId, body.decision, body.note, principal.id),
    );
  }
}
