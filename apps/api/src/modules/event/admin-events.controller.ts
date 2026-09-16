/**
 * `/api/v1/admin/events` — feature map §40's Events console and §11's Super
 * Admin column (P55 · TASK-055; `EVT-1`, `EVT-2`, `EVT-3`, `EVT-8`).
 *
 * ## Six §40 screens, one route
 *
 * §40 lists *All*, *Meetup Events*, *Date Events*, *Community/Elite*,
 * *Online/Hybrid/Recurring*, *Paid*, *Templates*, *Cost-Share Proposals* and
 * *Venue Bookings* under Events. The last two are other modules' consoles and
 * live with them; *Paid* and *Templates* are P86's and P87's features. The rest
 * are the **same list under different filters** — a kind, a pair of kinds, a
 * format, a series test — so they are one route and one query builder rather
 * than six of each. A second list route is a second place for a column to be
 * forgotten.
 *
 * ## Read-only, deliberately
 *
 * §11's Super Admin column asks for *rules* — "Character limits, editor rules,
 * … max topics, host permissions, … cancellation rules, restore/archive" — and
 * every one of those is a `config` row edited on `/admin/config`, or a feature
 * flag, or an entitlement. None of them is an administrator reaching into one
 * event. So this console lists and reads and decides nothing: PDD names no
 * admin transition on `events`, and inventing one ("cancel this event from the
 * console") would be a state change no state machine knows about.
 *
 * `GET /admin/events/rules` is the *other* half of that column, and the reason
 * it is a route rather than a table the console restates: a kind is creatable
 * when its feature key is entitled **and** its flag is on, and only the server
 * can say what the flag currently resolves to.
 *
 * ## `permission.community.read` on every route
 *
 * Non-mutating, so the Read-only Auditor holds it by derivation (PRD §12 q220).
 * `@AdminOnly()` as well, which `test/admin-routes.e2e.test.ts` sweeps for.
 *
 * ## Route order
 *
 * `GET rules` is declared **before** `GET :eventId`, or Nest matches the
 * literal as a uuid and the console's rules page 400s on a malformed param.
 * `test/modules/event/admin-events.test.ts` asserts the order, the way P54 did
 * for `/routing`.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  EVENT_ATTRIBUTE_FEATURE_KEYS,
  EVENT_TYPE_RULES,
  STANDALONE_ONLY_EVENT_TYPES,
  UNINDEXED_EVENT_TYPES,
  type AdminEventRules,
  type EventTypeRuleState,
  type FlagKey,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { FlagsService } from '../flags/flags.service.js';
import {
  AdminEventListResponse,
  AdminEventResponse,
  AdminEventRulesResponse,
  toAdminEventResponse,
} from './dto/admin-event.dto.js';
import { AdminEventQueryDto } from './dto/admin-event.dto.js';
import { EventParamDto } from './dto/event.dto.js';
import { EventRejectedError, translateEventError } from './event-errors.js';
import { EventStore } from './event.store.js';
import { formRules } from './form-rules.controller.js';

/** P55's non-mutating half of the community console's grant. */
const READ = 'permission.community.read';

/** What a page holds when the caller does not say. */
const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/events', version: '1' })
export class AdminEventsController {
  constructor(
    private readonly store: EventStore,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Declared first. See the header: a literal beside a parameterised route has
   * to win, and the only thing that makes it win is this order.
   */
  @Get('rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: '§11’s event-type rules and flags, and the editor’s character limits.',
    description:
      'The compiled catalogue (`EVENT_TYPE_RULES`) with each kind’s flag resolved, the ' +
      'capabilities an online, hybrid or paid event needs on top of its kind, and the five ' +
      'limits `GET /events/form-rules` states to the consumer form — resolved through the same ' +
      'helper, so the console cannot state a limit the form does not enforce.',
  })
  @ApiOkResponse({ type: AdminEventRulesResponse })
  async rules(): Promise<AdminEventRules> {
    /*
     * Resolved at the **global** scope, with no country and no plan.
     *
     * A flag's targeting is per request, so "is `date_events` on" has no single
     * answer — it has one answer per audience. What an operator needs from this
     * screen is whether the switch is thrown at all, which is the global
     * resolution; the per-audience rules are `/system/feature-flags`, which is
     * the console that owns targeting and the only one that should show it.
     */
    const types = await Promise.all(
      EVENT_TYPE_RULES.map(async (rule): Promise<EventTypeRuleState> => {
        const flagOn =
          rule.flagKey === null ? true : await this.flags.isOn(rule.flagKey as FlagKey, {});
        return {
          type: rule.type,
          featureKey: rule.featureKey,
          flagKey: rule.flagKey,
          flagOn,
          standaloneOnly: STANDALONE_ONLY_EVENT_TYPES.includes(rule.type),
          unindexed: UNINDEXED_EVENT_TYPES.includes(rule.type),
        };
      }),
    );

    return {
      types,
      attributeFeatureKeys: { ...EVENT_ATTRIBUTE_FEATURE_KEYS },
      limits: await formRules(this.config),
    };
  }

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Every event, filtered — §40’s six Events screens are six query strings.',
    description:
      'Newest first. No description, no participants and no online bundle: a list is not where a ' +
      'meeting link belongs (P49), and an operator who needs the detail opens the row.',
  })
  @ApiOkResponse({ type: AdminEventListResponse })
  async list(@Query() query: AdminEventQueryDto): Promise<AdminEventListResponse> {
    const page = await this.store.adminList({
      ...(query.type === undefined ? {} : { types: query.type }),
      ...(query.status === undefined ? {} : { statuses: query.status }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.format === undefined ? {} : { formats: query.format }),
      ...(query.isPaid === undefined ? {} : { isPaid: query.isPaid }),
      ...(query.recurring === undefined ? {} : { recurring: query.recurring }),
      ...(query.groupId === undefined ? {} : { groupId: query.groupId }),
      ...(query.organizerUserId === undefined ? {} : { organizerUserId: query.organizerUserId }),
      ...(query.q === undefined ? {} : { query: query.q }),
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });

    return { items: page.items.map((row) => toAdminEventResponse(row)), total: page.total };
  }

  @Get(':eventId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One event, as the console lists it.' })
  @ApiOkResponse({ type: AdminEventResponse })
  async read(@Param() params: EventParamDto): Promise<AdminEventResponse> {
    return translateEventError(async () => {
      const row = await this.store.findById(params.eventId);
      /*
       * The module's own rejection rather than a bare `NotFoundException`, so
       * this route says "no such event" the same way every other route in the
       * module does and `translateEventError` stays the one place that decides
       * what a reason is worth in HTTP.
       */
      if (row === undefined) {
        throw new EventRejectedError('not_found', 'No such event.');
      }
      return toAdminEventResponse(row);
    });
  }
}
