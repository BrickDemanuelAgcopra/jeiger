/**
 * §40's Restaurants section, read-only (P81 · `RST-1`): the rules as they
 * resolve, and reservations, waitlist parties and kiosks platform-wide.
 *
 * `@AdminOnly()` and **`permission.restaurant.read`** — the non-mutating key
 * the P55 split needs so the derived Read-only Auditor can see the section.
 * Nothing here decides anything: a reservation's and a party's owner is the
 * restaurant, with a lock and a notice to the guest, and a console that acted
 * for it would be a transition with no honest actor (the P55 rule). The rules
 * are explained, not edited: each is a config row in Central Settings, the
 * flag is in Flags, and `reservations`/`kiosk` are granted by plans. The lists
 * carry no guest contact.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  MENU_MAX_ITEMS,
  MENU_MAX_MENUS,
  MENU_MAX_SECTIONS,
  type Kiosk,
  type Reservation,
  type RestaurantRulesView,
  type WaitlistParty,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import {
  AdminReservationListQueryDto,
  AdminWaitlistListQueryDto,
  RestaurantPageQueryDto,
} from './restaurant.dto.js';
import { OrderingRegistry } from './ordering/ordering.port.js';
import { RestaurantStore } from './restaurant.store.js';
import { toKiosk } from './restaurant.views.js';
import { ReservationService } from './reservations/reservation.service.js';
import { WaitlistService } from './waitlist/waitlist.service.js';

const READ = 'permission.restaurant.read';

function pageOf(query: { limit?: number; offset?: number }) {
  return { limit: query.limit ?? 50, offset: query.offset ?? 0 };
}

@ApiTags('admin-restaurant')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/restaurant', version: '1' })
export class AdminRestaurantController {
  constructor(
    private readonly reservations: ReservationService,
    private readonly waitlist: WaitlistService,
    private readonly store: RestaurantStore,
    private readonly config: ConfigStore,
    private readonly ordering: OrderingRegistry,
  ) {}

  @Get('rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'The booking, reminder, waitlist, estimate, menu and ordering rules, as resolved.',
    description:
      'Explained, not edited here: each is a config row in Central Settings; `reservations` and ' +
      '`kiosk` are granted by plans, behind the `restaurant` flag. The guest experience survey ' +
      'has its own flag (`guest_survey`) and no plan sells a tier of it.',
  })
  @ApiOkResponse({ description: 'Every figure through the config ladder.' })
  async rules(): Promise<RestaurantRulesView> {
    const [
      bookingRules,
      holdMinutes,
      intervalMinutes,
      maxPartySize,
      reminderOffsetsMinutes,
      noShowGraceMinutes,
      partnerProviders,
      maxParties,
      claimWindowMinutes,
      statusLinkHours,
      estimateRules,
      estimatePromptKey,
      estimateTimeoutMs,
      surveyTemplate,
      surveyDelayMinutes,
      surveyExpiryHours,
      sentimentPromptKey,
      summaryPromptKey,
      surveyAiTimeoutMs,
      summaryWindowDays,
      summaryMinResponses,
      summaryMinIntervalMinutes,
      courseStatuses,
      texting,
      posProviders,
      requestOptions,
      freeTableHorizonMinutes,
      visionPromptKey,
      visionTimeoutMs,
      visionImage,
      configuredProviders,
      attributionWindowHours,
      availableProviders,
    ] = await Promise.all([
      this.config.get('reservation.booking_rules'),
      this.config.get('reservation.hold_minutes'),
      this.config.get('reservation.interval_minutes'),
      this.config.get('reservation.max_party_size'),
      this.config.get('reservation.reminder_offsets_minutes'),
      this.config.get('reservation.no_show_grace_minutes'),
      this.config.get('reservation.partner_providers'),
      this.config.get('waitlist.max_parties'),
      this.config.get('waitlist.claim_window_minutes'),
      this.config.get('waitlist.status_link_hours'),
      this.config.get('waitlist.estimate_rules'),
      this.config.get('waitlist.estimate_prompt_key'),
      this.config.get('waitlist.estimate_timeout_ms'),
      // P85d · `REV-3`: the survey is explained here and edited in Central
      // Settings, as everything else on this screen is.
      this.config.get('survey.template'),
      this.config.get('survey.delay_minutes'),
      this.config.get('survey.expiry_hours'),
      this.config.get('survey.sentiment_prompt_key'),
      this.config.get('survey.summary_prompt_key'),
      this.config.get('survey.ai_timeout_ms'),
      this.config.get('survey.summary_window_days'),
      this.config.get('survey.summary_min_responses'),
      this.config.get('survey.summary_min_interval_minutes'),
      // P97a/P97b · `RST-2`: the Guest Manager's rules and the full kiosk's.
      this.config.get('guest_manager.course_statuses'),
      this.config.get('guest_manager.texting'),
      this.config.get('guest_manager.pos_providers'),
      this.config.get('kiosk.request_options'),
      this.config.get('kiosk.free_table_horizon_minutes'),
      // P98c · `RST-3`: Menu Vision's rows and the ordering registry, the
      // providers resolved exactly as a restaurant's link form resolves them.
      this.config.get('menu.vision_prompt_key'),
      this.config.get('menu.vision_timeout_ms'),
      this.config.get('menu.vision_image'),
      this.config.get('ordering.providers'),
      this.config.get('ordering.attribution_window_hours'),
      this.ordering.catalogue(),
    ]);
    return {
      bookingRules,
      holdMinutes,
      intervalMinutes,
      maxPartySize,
      reminderOffsetsMinutes,
      noShowGraceMinutes,
      partnerProviders,
      waitlist: {
        maxParties,
        claimWindowMinutes,
        statusLinkHours,
        estimateRules,
        estimatePromptKey,
        estimateTimeoutMs,
      },
      survey: {
        template: surveyTemplate,
        delayMinutes: surveyDelayMinutes,
        expiryHours: surveyExpiryHours,
        sentimentPromptKey,
        summaryPromptKey,
        aiTimeoutMs: surveyAiTimeoutMs,
        summaryWindowDays,
        summaryMinResponses,
        summaryMinIntervalMinutes,
        flagKey: 'guest_survey',
      },
      guestManager: { courseStatuses, texting, posProviders },
      kiosk: { requestOptions, freeTableHorizonMinutes },
      menus: {
        visionPromptKey,
        visionTimeoutMs,
        visionImage,
        configuredProviders,
        availableProviders,
        attributionWindowHours,
        limits: { menus: MENU_MAX_MENUS, sections: MENU_MAX_SECTIONS, items: MENU_MAX_ITEMS },
        featureKey: 'menu_vision',
        permission: 'permission.menu.manage',
        feeStream: 'commission_ordering',
      },
      flagKey: 'restaurant',
      featureKeys: ['reservations', 'kiosk', 'guest_manager'],
      permission: 'permission.reservation.manage',
    };
  }

  @Get('reservations')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Reservations platform-wide, by business, status and slot range.' })
  @ApiOkResponse({ description: '`{ items, total }` — no guest contact.' })
  async listReservations(
    @Query() query: AdminReservationListQueryDto,
  ): Promise<{ items: Reservation[]; total: number }> {
    return this.reservations.listAll(
      {
        businessId: query.businessId,
        status: query.status,
        from: query.from === undefined ? undefined : new Date(query.from),
        to: query.to === undefined ? undefined : new Date(query.to),
      },
      pageOf(query),
    );
  }

  @Get('waitlists')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Waitlist parties platform-wide, by business and status.' })
  @ApiOkResponse({ description: '`{ items, total }` — no guest contact.' })
  async listWaitlists(
    @Query() query: AdminWaitlistListQueryDto,
  ): Promise<{ items: WaitlistParty[]; total: number }> {
    return this.waitlist.listAll(
      { businessId: query.businessId, status: query.status },
      pageOf(query),
    );
  }

  @Get('kiosks')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Kiosks platform-wide.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async listKiosks(
    @Query() query: RestaurantPageQueryDto,
  ): Promise<{ items: Kiosk[]; total: number }> {
    const result = await this.store.listKiosks(pageOf(query));
    return { items: result.items.map(toKiosk), total: result.total };
  }
}
