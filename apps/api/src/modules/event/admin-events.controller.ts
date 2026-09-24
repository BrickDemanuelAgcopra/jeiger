/**
 * `/api/v1/admin/events` — feature map §40's Events console and §11's Super
 * Admin column (P55 · TASK-055; `EVT-1`, `EVT-2`, `EVT-3`, `EVT-8`).
 *
 * ## Six §40 screens, one route
 *
 * §40 lists *All*, *Meetup Events*, *Date Events*, *Community/Elite*,
 * *Online/Hybrid/Recurring*, *Paid*, *Templates*, *Cost-Share Proposals* and
 * *Venue Bookings* under Events. The last two are other modules' consoles and
 * live with them; *Paid* is P86's. *Templates* is P87b's and is a different
 * subject — a blueprint is not an event — so it is two routes of its own below,
 * declared before `GET :eventId`. The rest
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
 * `GET rules` and `GET templates` are declared **before** `GET :eventId`, or
 * Nest matches the literal as a uuid and the console's page 400s on a
 * malformed param.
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
  type CreatableEventType,
  type EventTemplateAvailability,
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
import {
  AdminEventTemplateQueryDto,
  AdminEventTemplateResponse,
  AdminEventTemplatesResponse,
  EventTemplateParamDto,
} from './dto/event-template.dto.js';
import { EventParamDto } from './dto/event.dto.js';
import { EventTemplateStore } from './templates/event-template.store.js';
import { EventTemplateService } from './templates/event-template.service.js';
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
    private readonly templates: EventTemplateStore,
    private readonly templateRules: EventTemplateService,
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

  /**
   * §40's Events ▸ Templates (P87b · `EVT-10`; feature map §11 row 13's Super
   * Admin column, "Template versioning, availability").
   *
   * Declared before `GET :eventId` — see the header.
   *
   * **Read-only, and every part of "availability" is somebody else's to edit.**
   * Whether templates are available at all is the `event_templates` flag
   * (System ▸ Feature Flags) and the `event.create.template` entitlement
   * (Subscriptions ▸ Entitlements); how many one account may keep is
   * `event.max_templates` (Central Settings). So the response *resolves* all
   * three and this console changes none of them (P54): a second editor is a
   * second answer to one question.
   */
  @Get('templates')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: '§40’s Events ▸ Templates: every blueprint, and whether templates are available.',
    description:
      'Newest first. The bodies are not here — a list is not where a blueprint belongs — but ' +
      'each row carries its current version and how many events made from it still exist. ' +
      '`availability` is resolved from the flag, the feature key and `event.max_templates`, ' +
      'each of which is edited on the console that owns it.',
  })
  @ApiOkResponse({ type: AdminEventTemplatesResponse })
  async templateList(
    @Query() query: AdminEventTemplateQueryDto,
  ): Promise<AdminEventTemplatesResponse> {
    const { rows, total } = await this.templates.listForAdmin({
      ...(query.ownerUserId === undefined ? {} : { ownerUserId: query.ownerUserId }),
      ...(query.producesType === undefined ? {} : { producesType: query.producesType }),
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
    const [counts, availability] = await Promise.all([
      this.templates.appliedCounts(rows.map((row) => row.id)),
      this.availability(),
    ]);

    return {
      items: rows.map((row) => toAdminTemplate(row, counts.get(row.id) ?? 0)),
      total,
      availability,
    };
  }

  @Get('templates/:templateId')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'One template and every version of it — feature map §11’s “Template versioning”.',
    description:
      'The bodies, newest first. A version an older build wrote that no longer parses is left ' +
      'out rather than shown half-read.',
  })
  @ApiOkResponse({ type: AdminEventTemplateResponse })
  async templateRead(@Param() params: EventTemplateParamDto): Promise<AdminEventTemplateResponse> {
    return translateEventError(async () => {
      const row = await this.templates.findById(params.templateId);
      if (row === undefined) {
        throw new EventRejectedError('not_found', 'No such event template.');
      }
      const [versions, counts] = await Promise.all([
        this.templates.versionsOf(row.id),
        this.templates.appliedCounts([row.id]),
      ]);
      return {
        ...toAdminTemplate(row, counts.get(row.id) ?? 0),
        versions: versions.map((version) => ({
          version: version.version,
          content: version.content,
          createdAt: version.createdAt.toISOString(),
        })),
      };
    });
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

  /**
   * "Availability", resolved and not editable here.
   *
   * The flag at the **global** scope with no country and no plan, for the reason
   * `rules` above gives: a flag's targeting is per request, and what an operator
   * needs from this screen is whether the switch is thrown at all.
   */
  private async availability(): Promise<EventTemplateAvailability> {
    return {
      featureKey: 'event.create.template',
      flagKey: 'event_templates',
      flagOn: await this.flags.isOn('event_templates', {}),
      maxPerOwner: await this.templateRules.maxTemplates(),
    };
  }
}

/** A template row as §40 lists it. The body is not on a list. */
function toAdminTemplate(
  row: {
    id: string;
    name: string;
    producesType: CreatableEventType;
    version: number;
    ownerUserId: string | null;
    createdAt: Date;
    updatedAt: Date;
  },
  appliedCount: number,
): AdminEventTemplateResponse {
  return {
    id: row.id,
    name: row.name,
    producesType: row.producesType,
    version: row.version,
    ownerUserId: row.ownerUserId,
    appliedCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
