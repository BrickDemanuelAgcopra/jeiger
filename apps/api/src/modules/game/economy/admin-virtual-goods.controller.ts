/**
 * `/api/v1/admin/virtual-goods/items` — the catalogue (P102a · `RPS-8`;
 * feature map §13 "Virtual-goods catalog… drop rates", §40 Games ▸ assets and
 * Monetization ▸ Virtual Goods — the consoles are TASK-102d's).
 *
 * Reads at `permission.games.read`, writes at `permission.games.manage`, each
 * write audited in its own transaction. Every write passes the compliance
 * guard **and** the catalogue rule (the active drop rates sum to at most one);
 * a refusal is 422 `compliance` with the guard's reasons, so the console can
 * say which word or key it was.
 */

import { BadRequestException, Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminVirtualGoodCreateSchema,
  AdminVirtualGoodUpdateSchema,
  type VirtualGood,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answerEconomy } from './virtual-goods.controller.js';
import {
  AdminVirtualGoodCreateDto,
  AdminVirtualGoodUpdateDto,
  VirtualGoodIdParamDto,
  sentFields,
} from './virtual-goods.dto.js';
import { VirtualGoodsService } from './virtual-goods.service.js';

const READ = 'permission.games.read';
const MANAGE = 'permission.games.manage';

export const VIRTUAL_GOODS_AUDIT_ENTITY_TYPE = 'virtual_good';
export const VIRTUAL_GOODS_AUDIT_ACTIONS = {
  create: 'virtual_goods.item.create',
  update: 'virtual_goods.item.update',
} as const;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/virtual-goods/items', version: '1' })
export class AdminVirtualGoodsController {
  constructor(
    private readonly goods: VirtualGoodsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every catalogue item, on sale or not.' })
  @ApiOkResponse({ description: '`{ items: VirtualGood[] }`.' })
  async list(): Promise<{ items: VirtualGood[] }> {
    return { items: await this.goods.adminItems() };
  }

  @Post()
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Add an item (off sale unless `active`).',
    description:
      '422 `compliance` with `violations` when the guard refuses it. Written to admin_audit.',
  })
  @ApiCreatedResponse({ description: 'The saved `VirtualGood`.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: AdminVirtualGoodCreateDto,
  ): Promise<VirtualGood> {
    const parsed = AdminVirtualGoodCreateSchema.safeParse(sentFields(body));
    if (!parsed.success) {
      throw new BadRequestException({ reason: 'invalid_request', issues: parsed.error.issues });
    }
    return answerEconomy(() =>
      this.goods.createItem(parsed.data, (manager, item) =>
        this.audit.record(
          {
            actorId: principal.id,
            action: VIRTUAL_GOODS_AUDIT_ACTIONS.create,
            entityType: VIRTUAL_GOODS_AUDIT_ENTITY_TYPE,
            entityId: item.id,
            before: null,
            after: item,
          },
          manager,
        ),
      ),
    );
  }

  @Patch(':id')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Change an item. Its SKU and kind never change.',
    description:
      '422 `compliance` with `violations` when the guard refuses the result. Written to admin_audit.',
  })
  @ApiOkResponse({ description: 'The saved `VirtualGood`.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: VirtualGoodIdParamDto,
    @Body() body: AdminVirtualGoodUpdateDto,
  ): Promise<VirtualGood> {
    const parsed = AdminVirtualGoodUpdateSchema.safeParse(sentFields(body));
    if (!parsed.success) {
      throw new BadRequestException({ reason: 'invalid_request', issues: parsed.error.issues });
    }
    return answerEconomy(() =>
      this.goods.updateItem(params.id, parsed.data, (manager, before, after) =>
        this.audit.record(
          {
            actorId: principal.id,
            action: VIRTUAL_GOODS_AUDIT_ACTIONS.update,
            entityType: VIRTUAL_GOODS_AUDIT_ENTITY_TYPE,
            entityId: after.id,
            before,
            after,
          },
          manager,
        ),
      ),
    );
  }
}
