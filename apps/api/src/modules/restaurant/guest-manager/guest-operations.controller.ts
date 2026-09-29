/**
 * Everything around the floor, from the dashboard (P97b · `RST-2`; feature map
 * §22 row 3; ADR-131): the guestbook and guest profiles, visit notes, email
 * capture, two-way texting, to-go orders, the Guest Manager's settings, the
 * book's calendar and the daily report.
 *
 * Every route asks **`permission.reservation.manage` at the business**, as the
 * floor does. **`@Requires('guest_manager')`** is on what adds something the
 * add-on sells — a profile, an address, a visit note, a text, a to-go order,
 * the settings — and the service asks the same key of the **owner** (ADR-130
 * §2, q868). Reading, forgetting an address and moving a to-go order along
 * carry none: a lapsed add-on must not strand a bag on the counter or keep an
 * address nobody may remove.
 *
 * No path here has a literal and a parameter at the same depth under this
 * prefix, and none collides with `GuestManagerController`'s `floor/…` routes
 * (`floor/seatings/:seatingId/note` sits beside its `…/clear` and `…/course`).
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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  BookCalendar,
  DailyReport,
  GuestbookEntry,
  GuestManagerRules,
  GuestManagerSettings,
  GuestProfile,
  GuestText,
  TableSeating,
  ToGoOrder,
} from '@jeiger/contracts';

import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { RESERVATION_PERMISSION } from '../restaurant-capabilities.service.js';
import { answer } from '../restaurant.errors.js';
import { GuestbookService } from './guestbook.service.js';
import { GuestManagerReportsService } from './guest-manager-reports.service.js';
import { GuestManagerSettingsService } from './guest-manager-settings.service.js';
import {
  BookCalendarQueryDto,
  DailyReportQueryDto,
  GuestEmailCaptureDto,
  GuestManagerSettingsDto,
  GuestProfileWriteDto,
  GuestTextThreadQueryDto,
  GuestTextWriteDto,
  GuestbookQueryDto,
  SeatingNoteDto,
  ToGoActionDto,
  ToGoListQueryDto,
  ToGoOrderWriteDto,
  sent,
} from './guest-operations.dto.js';
import { GuestTextsService } from './guest-texts.service.js';
import { ToGoService } from './to-go.service.js';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-guest-manager')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class GuestOperationsController {
  constructor(
    private readonly guestbook: GuestbookService,
    private readonly texts: GuestTextsService,
    private readonly toGo: ToGoService,
    private readonly settings: GuestManagerSettingsService,
    private readonly reports: GuestManagerReportsService,
  ) {}

  /* -------------------------------------------------------------- guestbook */

  @Get('guests')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The guestbook: every guest the book has seen, most recent first.',
    description: 'Each with P81’s record (visits, no-shows, late cancels) and the host’s tags.',
  })
  @ApiOkResponse({ description: '`{ items: GuestbookEntry[], total }`. Never gated by a plan.' })
  async guests(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: GuestbookQueryDto,
  ): Promise<{ items: GuestbookEntry[]; total: number }> {
    return answer(() => this.guestbook.list(businessId, sent(query)));
  }

  @Get('guests/:guestId')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One guest’s profile: record, tags, note, address, recent visits.' })
  @ApiOkResponse({ description: '`GuestProfile`.' })
  async guest(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('guestId') guestId: string,
  ): Promise<GuestProfile> {
    return answer(() => this.guestbook.get(businessId, guestId));
  }

  @Put('guests/:guestId')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Set a guest’s tags and standing note.' })
  @ApiOkResponse({ description: '`GuestProfile`.' })
  async saveGuest(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('guestId') guestId: string,
    @CurrentUser() principal: Principal,
    @Body() body: GuestProfileWriteDto,
  ): Promise<GuestProfile> {
    return answer(() => this.guestbook.saveProfile(businessId, guestId, body, principal.id));
  }

  @Put('guests/:guestId/email')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Email capture: keep an address the guest gave, with their consent.' })
  @ApiOkResponse({ description: '`GuestProfile`.' })
  async captureEmail(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('guestId') guestId: string,
    @CurrentUser() principal: Principal,
    @Body() body: GuestEmailCaptureDto,
  ): Promise<GuestProfile> {
    return answer(() => this.guestbook.captureEmail(businessId, guestId, body, principal.id));
  }

  @Delete('guests/:guestId/email')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Forget a guest’s address (consent withdrawn). Never gated.' })
  @ApiOkResponse({ description: '`GuestProfile`.' })
  async forgetEmail(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('guestId') guestId: string,
    @CurrentUser() principal: Principal,
  ): Promise<GuestProfile> {
    return answer(() => this.guestbook.forgetEmail(businessId, guestId, principal.id));
  }

  @Put('floor/seatings/:seatingId/note')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'A note on this visit, shown beside it in the guest’s profile.' })
  @ApiOkResponse({ description: 'The seating.' })
  async visitNote(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('seatingId', ParseUUIDPipe) seatingId: string,
    @Body() body: SeatingNoteDto,
  ): Promise<TableSeating> {
    return answer(() => this.guestbook.setVisitNote(businessId, seatingId, body));
  }

  /* --------------------------------------------------------------- settings */

  @Get('floor/settings')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Auto-remove of a no-show, and which POS the floor tells.' })
  @ApiOkResponse({ description: '`GuestManagerSettings`.' })
  async getSettings(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<GuestManagerSettings> {
    return this.settings.get(businessId);
  }

  @Get('floor/settings/rules')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'What the settings and the texts are held to: the earliest auto-remove, the POS.',
    description:
      '`reservation.no_show_grace_minutes`, `PosRegistry.available()` and `guest_manager.texting`, read as the writes read them.',
  })
  @ApiOkResponse({ description: '`GuestManagerRules`. Never gated.' })
  async settingsRules(
    // Declared so the path parameter is validated and documented like its siblings';
    // the rules are the platform's, the same for every business (RBAC scopes the read).
    @Param('businessId', ParseUUIDPipe) _businessId: string,
  ): Promise<GuestManagerRules> {
    return this.settings.rules();
  }

  @Put('floor/settings')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Turn auto-remove of a no-show on or off; choose a POS.' })
  @ApiOkResponse({ description: '`GuestManagerSettings`.' })
  async putSettings(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: GuestManagerSettingsDto,
  ): Promise<GuestManagerSettings> {
    return answer(() => this.settings.put(businessId, body, principal.id));
  }

  /* ---------------------------------------------------------------- reports */

  @Get('floor/calendar')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The book by local day: bookings, covers, statuses and venue bookings.',
    description: 'At most 62 days. The list view is `GET …/reservations` with `from`/`to`.',
  })
  @ApiOkResponse({ description: '`BookCalendar`.' })
  async calendar(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: BookCalendarQueryDto,
  ): Promise<BookCalendar> {
    return answer(() => this.reports.calendar(businessId, sent(query)));
  }

  @Get('floor/reports/daily')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One day at a glance: the book, the line, the floor, to-go, texts.' })
  @ApiOkResponse({ description: '`DailyReport`. Recomputed from the rows on every read.' })
  async daily(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: DailyReportQueryDto,
  ): Promise<DailyReport> {
    return answer(() => this.reports.daily(businessId, sent(query)));
  }

  /* ------------------------------------------------------------------ texts */

  @Get('guest-texts')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The texts on one booking, party or to-go order, oldest first.' })
  @ApiOkResponse({ description: '`GuestText[]`. Never gated.' })
  async thread(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: GuestTextThreadQueryDto,
  ): Promise<GuestText[]> {
    return answer(() => this.texts.thread(businessId, sent(query)));
  }

  @Post('guest-texts')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({
    summary: 'Text the number a booking, party or to-go order gave. Replies join the thread.',
    description:
      'Refused with no number, after `guest_manager.texting.windowHours`, or past the cap.',
  })
  @ApiCreatedResponse({ description: 'The text, queued for the provider.' })
  async send(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: GuestTextWriteDto,
  ): Promise<GuestText> {
    return answer(() => this.texts.send(businessId, body, principal.id));
  }

  /* ------------------------------------------------------------------ to-go */

  @Get('to-go')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One local day’s to-go pickups, in pickup order.' })
  @ApiOkResponse({ description: '`ToGoOrder[]`. Never gated.' })
  async toGoOrders(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ToGoListQueryDto,
  ): Promise<ToGoOrder[]> {
    return answer(() => this.toGo.list(businessId, sent(query)));
  }

  @Post('to-go')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('guest_manager')
  @ApiOperation({ summary: 'Take a to-go order: who, what (as typed, no prices), when.' })
  @ApiCreatedResponse({ description: 'The order, `placed`.' })
  async createToGo(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ToGoOrderWriteDto,
  ): Promise<ToGoOrder> {
    return answer(() => this.toGo.create(businessId, body, principal.id));
  }

  @Post('to-go/:orderId/action')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Ready (texts the guest), picked up or cancelled. Never gated.',
  })
  @ApiOkResponse({ description: 'The order.' })
  async actToGo(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: ToGoActionDto,
  ): Promise<ToGoOrder> {
    return answer(() => this.toGo.act(businessId, orderId, body));
  }
}
