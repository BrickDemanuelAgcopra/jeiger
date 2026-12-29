/**
 * `/businesses/:businessId/floor/rotation` and `/floor/servers` — whose turn it
 * is, and who may be a section's server (TASK-331 · `RST-8`).
 *
 * All four ask `permission.reservation.manage` at the business, the floor's own
 * key. Choosing the **rule** is a setting of the Guest Manager add-on and
 * carries `@Requires('guest_manager')`; reading the rotation and sending a
 * server off or bringing them back are working the floor and carry nothing, so
 * a venue whose plan lapsed still runs tonight's service (TASK-081b's rule).
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  FloorRotationWriteSchema,
  FloorServerDutyWriteSchema,
  fieldErrorsFromZod,
  type FloorRotationView,
  type FloorServerOption,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../restaurant.errors.js';
import { FloorRotationService } from './floor-rotation.service.js';
import { FloorRotationRuleDto, FloorServerDutyDto } from './guest-manager.dto.js';

const PERMISSION = 'permission.reservation.manage';
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('guest-manager')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/floor', version: '1' })
export class FloorRotationController {
  constructor(private readonly rotation: FloorRotationService) {}

  @Get('rotation')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Whose turn it is: every section in turn order, by the venue’s rule.',
    description:
      'A read over today’s seatings in the venue’s own day. A suggestion: the host seats whichever table they choose.',
  })
  @ApiOkResponse({ description: 'The rule, the next section, and each section’s standing.' })
  view(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<FloorRotationView> {
    return answer(() => this.rotation.view(businessId));
  }

  @Put('rotation')
  @RequiresPermission(PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Choose the rule the rotation follows.' })
  @ApiOkResponse({ description: 'The rotation under the new rule.' })
  setRule(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: FloorRotationRuleDto,
  ): Promise<FloorRotationView> {
    const parsed = FloorRotationWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'That is not a rotation rule.',
        fieldErrors: fieldErrorsFromZod(parsed.error),
      });
    }
    return answer(() => this.rotation.setRule(businessId, parsed.data.rule, principal.id));
  }

  @Put('rotation/sections/:sectionId/duty')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Send a section’s server off, or bring them back.',
    description: 'A server who is off is never suggested. Never gated by a plan.',
  })
  @ApiOkResponse({ description: 'The rotation as it now stands.' })
  setDuty(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() body: FloorServerDutyDto,
  ): Promise<FloorRotationView> {
    const parsed = FloorServerDutyWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Say whether the server is on or off.',
        fieldErrors: fieldErrorsFromZod(parsed.error),
      });
    }
    return answer(() =>
      this.rotation.setDuty(businessId, sectionId, parsed.data.onDuty, principal.id),
    );
  }

  @Get('servers')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The people who may work this floor, for choosing a section’s server.',
    description:
      'Everybody holding the reservation permission at this business, by display name. Answers PRD §12 q877.',
  })
  @ApiOkResponse({ description: 'The people, by name.' })
  async servers(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: FloorServerOption[] }> {
    return answer(async () => ({ items: await this.rotation.servers(businessId) }));
  }
}
