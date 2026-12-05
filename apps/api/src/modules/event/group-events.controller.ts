/**
 * `GET /api/v1/groups/:groupId/events` — a group page's events (P51 · `GRP-1`,
 * feature map §10 "group page with events").
 *
 * ## Here, not in `modules/group`
 *
 * The path is under `groups/` because that is where a reader looks for it; the
 * route is served by the module that owns `events`, and asks the group module
 * only what `GROUP_EVENTS` already answers — the group's status, visibility and
 * whether this viewer is an active member. The group module reads no event
 * table and this one reads no group table.
 *
 * ## Who sees the list is `EventAccess.canView`'s rule, applied to the group
 *
 * | the group | who sees its events |
 * |---|---|
 * | `approved`, `public` | everybody |
 * | `approved`, `private` | active members, and anybody holding `permission.event.edit` there |
 * | anything else | only those editors |
 *
 * Everybody else gets a 404 — never an empty page, which would confirm the
 * group exists and has nothing on — and never a 403.
 *
 * ## A network event is on each of its groups' lists (P100b)
 *
 * An event a Pro Network runs across several of its groups (ADR-136) is listed
 * by every group in `network_group_ids`, not only its home group — each list's
 * reader is somebody who may see that group, whom the event's per-group rule
 * (`networkEventAudience`) already admits. One the network's state hides (the
 * network suspended or closed) is dropped from the page; `total` still counts
 * it, the price of deciding a network's state outside the SQL (PRD §12 q914).
 *
 * ## A summary, never `EventResponse`
 *
 * The online link is a per-viewer value (`EventOnlineAccess`), and CLAUDE.md's
 * P49 rule is that lists never carry it. `GroupEventSummary` has nothing a page
 * has to decide per viewer; the event page answers the rest.
 */

import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  EVENT_FORMATS,
  EVENT_STATUSES,
  EVENT_TYPES,
  GROUP_EVENT_WINDOWS,
  UNINDEXED_EVENT_TYPES,
  type GroupEventPage,
  type GroupEventSummary,
  type GroupEventWindow,
} from '@jeiger/contracts';

import { RbacService } from '../config/rbac/rbac.service.js';
import { Public } from '../../common/decorators/public.decorator.js';
import type { RequestWithPrincipal } from '../identity/current-user.decorator.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../group/group-events.port.js';
import { EVENT_EDIT_PERMISSION } from './access/event-access.service.js';
import type { EventRow } from './entities/event.entity.js';
import { CALENDAR_DEFAULT_LIMIT } from './event.constants.js';
import { EventStore } from './event.store.js';
import { NetworkEventRules } from './network/network-event-rules.js';
import { EventVisibilityStore } from './visibility/event-visibility.store.js';

export class GroupEventsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;
}

export class GroupEventsQueryDto {
  @ApiPropertyOptional({ enum: GROUP_EVENT_WINDOWS, default: 'upcoming' })
  @IsOptional()
  @IsIn(GROUP_EVENT_WINDOWS)
  when?: GroupEventWindow;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: CALENDAR_DEFAULT_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class GroupEventSummaryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: EVENT_TYPES }) type!: GroupEventSummary['type'];
  @ApiProperty({ enum: EVENT_STATUSES }) status!: GroupEventSummary['status'];
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) startsAt!: string | null;
  @ApiProperty({ nullable: true }) durationMin!: number | null;
  @ApiProperty({ nullable: true }) timezone!: string | null;
  @ApiProperty({ enum: EVENT_FORMATS }) format!: GroupEventSummary['format'];
  @ApiProperty() isPaid!: boolean;
}

export class GroupEventPageResponse {
  @ApiProperty({ type: [GroupEventSummaryResponse] }) items!: GroupEventSummaryResponse[];
  @ApiProperty() total!: number;
}

@ApiTags('events')
@Controller({ path: 'groups/:groupId/events', version: '1' })
export class GroupEventsController {
  constructor(
    private readonly store: EventStore,
    private readonly rbac: RbacService,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
    private readonly networks: NetworkEventRules,
    // TASK-258b: unlisted and private events stay off a group's list.
    @Optional() private readonly visibility?: EventVisibilityStore,
  ) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'A group’s upcoming or past events, as this viewer may see them.' })
  @ApiOkResponse({ type: GroupEventPageResponse })
  @ApiNotFoundResponse({
    description: 'No such group, or not one whose events this viewer may see.',
  })
  async list(
    @Req() request: RequestWithPrincipal,
    @Param() params: GroupEventsParamDto,
    @Query() query: GroupEventsQueryDto,
  ): Promise<GroupEventPage> {
    const viewerId = request.user?.id ?? null;
    if (!(await this.mayList(viewerId, params.groupId))) {
      throw new NotFoundException('No such group.');
    }

    const page = await this.store.forGroup({
      groupId: params.groupId,
      window: query.when ?? 'upcoming',
      now: new Date(),
      excludedTypes: UNINDEXED_EVENT_TYPES,
      limit: query.limit ?? CALENDAR_DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
    const audiences = await this.networks.audiencesOf(page.items);
    // TASK-258b · q1486: an unlisted or private event is the group's editors' to see listed.
    const editor =
      viewerId !== null && (await this.rbac.can(viewerId, EVENT_EDIT_PERMISSION, params.groupId));
    const unlisted = editor
      ? new Set<string>()
      : ((await this.visibility?.unlistedAmong(page.items.map((row) => row.id))) ?? new Set());
    const items = page.items.filter(
      (row) => audiences.get(row.id) !== 'nobody' && !unlisted.has(row.id),
    );
    return { items: items.map(toGroupEventSummary), total: page.total };
  }

  private async mayList(viewerId: string | null, groupId: string): Promise<boolean> {
    const group = await this.groups.contextFor(groupId);
    if (group === undefined) return false;

    if (group.status === 'approved' && group.visibility === 'public') return true;
    if (viewerId === null) return false;
    if (await this.rbac.can(viewerId, EVENT_EDIT_PERMISSION, groupId)) return true;
    if (group.status !== 'approved') return false;
    return this.groups.isActiveMember(groupId, viewerId);
  }
}

export function toGroupEventSummary(row: EventRow): GroupEventSummary {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    title: row.title,
    startsAt: row.startsAt?.toISOString() ?? null,
    durationMin: row.durationMin,
    timezone: row.timezone,
    format: row.format,
    isPaid: row.isPaid,
  };
}
