/**
 * A restaurant's floor, from its dashboard (P97a · `RST-2`; feature map §22 row
 * 3 "Full FOH console": tables, floor plans, assignment, statuses, course
 * status, server sections, party management; ADR-130).
 *
 * Every route asks **`permission.reservation.manage` at the business** — the
 * key the Restaurant Host role holds, whose `gates` now carry `guest_manager`.
 *
 * **`@Requires('guest_manager')`** is on what takes the add-on on: creating or
 * changing a floor plan, a section or a table, and setting tables aside for a
 * booking. The service asks the same key of the **owner's** plan too, because
 * this one reads the caller's (ADR-130 §2). Reading the floor, seating,
 * clearing, courses, blocking a table, releasing one and archiving carry none:
 * a restaurant whose add-on lapsed still clears the guests it has (ADR-089 §2).
 *
 * No path here has a literal and a parameter at the same depth, so the order of
 * declaration decides nothing (P54); the test asserts the route table anyway.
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
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  FloorPlan,
  FloorState,
  RestaurantTable,
  TableAssignment,
  TableSeating,
  TableSection,
} from '@jeiger/contracts';

import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { RESERVATION_PERMISSION } from '../restaurant-capabilities.service.js';
import { answer } from '../restaurant.errors.js';
import {
  ClearSeatingDto,
  CourseUpdateDto,
  FloorPlanWriteDto,
  RestaurantTableWriteDto,
  SeatRequestDto,
  TableAssignmentQueryDto,
  TableAssignmentWriteDto,
  TableHostActionDto,
  TableSectionWriteDto,
} from './guest-manager.dto.js';
import { FloorService } from './floor.service.js';
import { SeatingService } from './seating.service.js';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-floor')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/floor', version: '1' })
export class GuestManagerController {
  constructor(
    private readonly floor: FloorService,
    private readonly seating: SeatingService,
  ) {}

  /* ------------------------------------------------------------------- read */

  @Get()
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The floor now: floor plans, sections, tables with their status, open seatings.',
  })
  @ApiOkResponse({ description: '`FloorState`. Never gated by a plan.' })
  async state(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<FloorState> {
    return this.floor.floor(businessId);
  }

  @Get('assignments')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Tables set aside for bookings that still stand, with each booking’s own slot.',
  })
  @ApiOkResponse({ description: '`TableAssignment[]`, earliest first.' })
  async assignments(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: TableAssignmentQueryDto,
  ): Promise<TableAssignment[]> {
    return this.seating.assignments(businessId, {
      ...(query.from === undefined ? {} : { from: new Date(query.from) }),
      ...(query.to === undefined ? {} : { to: new Date(query.to) }),
    });
  }

  /* ------------------------------------------------------------ floor plans */

  @Post('plans')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Draw a floor plan (a room).' })
  @ApiCreatedResponse({ description: 'The floor plan.' })
  async createPlan(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: FloorPlanWriteDto,
  ): Promise<FloorPlan> {
    return answer(() => this.floor.createPlan(businessId, body, principal.id));
  }

  @Put('plans/:planId')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Rename or resize a floor plan; it must still hold its tables.' })
  @ApiOkResponse({ description: 'The floor plan.' })
  async updatePlan(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('planId', ParseUUIDPipe) planId: string,
    @CurrentUser() principal: Principal,
    @Body() body: FloorPlanWriteDto,
  ): Promise<FloorPlan> {
    return answer(() => this.floor.updatePlan(businessId, planId, body, principal.id));
  }

  @Post('plans/:planId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Archive a floor plan and its tables. Refused while one is seated or set aside.',
  })
  @ApiNoContentResponse({ description: 'Archived, with its tables.' })
  async archivePlan(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('planId', ParseUUIDPipe) planId: string,
  ): Promise<void> {
    await answer(() => this.floor.archivePlan(businessId, planId));
  }

  /* --------------------------------------------------------------- sections */

  @Post('sections')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Add a server section, optionally naming who works it.' })
  @ApiCreatedResponse({ description: 'The section.' })
  async createSection(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: TableSectionWriteDto,
  ): Promise<TableSection> {
    return answer(() => this.floor.createSection(businessId, body));
  }

  @Put('sections/:sectionId')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Rename, recolour or reassign a server section.' })
  @ApiOkResponse({ description: 'The section.' })
  async updateSection(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() body: TableSectionWriteDto,
  ): Promise<TableSection> {
    return answer(() => this.floor.updateSection(businessId, sectionId, body));
  }

  @Post('sections/:sectionId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Archive a section; its tables stay, in no section.' })
  @ApiNoContentResponse({ description: 'Archived.' })
  async archiveSection(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
  ): Promise<void> {
    await answer(() => this.floor.archiveSection(businessId, sectionId));
  }

  /* ----------------------------------------------------------------- tables */

  @Post('tables')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Place a table on a floor plan.' })
  @ApiCreatedResponse({ description: 'The table, `available`.' })
  async createTable(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: RestaurantTableWriteDto,
  ): Promise<RestaurantTable> {
    return answer(() => this.floor.createTable(businessId, body));
  }

  @Put('tables/:tableId')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Move, resize, relabel or re-section a table. Not its status.' })
  @ApiOkResponse({ description: 'The table.' })
  async updateTable(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() body: RestaurantTableWriteDto,
  ): Promise<RestaurantTable> {
    return answer(() => this.floor.updateTable(businessId, tableId, body));
  }

  @Post('tables/:tableId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Take a table off the floor. Refused while seated or set aside.' })
  @ApiNoContentResponse({ description: 'Archived.' })
  async archiveTable(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('tableId', ParseUUIDPipe) tableId: string,
  ): Promise<void> {
    await answer(() => this.floor.archiveTable(businessId, tableId));
  }

  @Post('tables/:tableId/action')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Block, unblock or mark clean — each only from its own status (`TABLE_HOST_ACTIONS`).',
  })
  @ApiOkResponse({ description: 'The table in its new status.' })
  async tableAction(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() body: TableHostActionDto,
  ): Promise<RestaurantTable> {
    return answer(() => this.seating.tableAction(businessId, tableId, body));
  }

  /* --------------------------------------------------------------- seatings */

  @Post('seatings')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Seat a reservation, a waitlist party or a walk-in at one or more tables.',
    description:
      'Seats the reservation or takes the party out of the line in the same transaction. ' +
      'Never gated by a plan.',
  })
  @ApiCreatedResponse({ description: 'The seating.' })
  async seat(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: SeatRequestDto,
  ): Promise<TableSeating> {
    return answer(() => this.seating.seat(businessId, body, principal.id));
  }

  @Post('seatings/:seatingId/clear')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The party left: free its tables (to `cleaning` by default); a reservation completes.',
  })
  @ApiOkResponse({ description: 'The cleared seating.' })
  async clear(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('seatingId', ParseUUIDPipe) seatingId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ClearSeatingDto,
  ): Promise<TableSeating> {
    return answer(() => this.seating.clear(businessId, seatingId, body, principal.id));
  }

  @Put('seatings/:seatingId/course')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Move a seated party’s course (`guest_manager.course_statuses`).' })
  @ApiOkResponse({ description: 'The seating.' })
  async course(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('seatingId', ParseUUIDPipe) seatingId: string,
    @Body() body: CourseUpdateDto,
  ): Promise<TableSeating> {
    return answer(() => this.seating.course(businessId, seatingId, body));
  }

  /* ------------------------------------------------------------ assignments */

  @Post('assignments')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({
    summary:
      'Set tables, or a whole floor plan, aside for a reservation or accepted venue booking.',
  })
  @ApiCreatedResponse({ description: 'The assignments for this booking, each with its slot.' })
  async assign(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: TableAssignmentWriteDto,
  ): Promise<TableAssignment[]> {
    return answer(() => this.seating.assign(businessId, body, principal.id));
  }

  @Delete('assignments/:assignmentId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Release one table from a booking. Never gated.' })
  @ApiNoContentResponse({ description: 'Released.' })
  async unassign(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
  ): Promise<void> {
    await answer(() => this.seating.unassign(businessId, assignmentId));
  }
}
