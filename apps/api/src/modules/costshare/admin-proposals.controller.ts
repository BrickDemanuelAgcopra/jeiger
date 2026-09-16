/**
 * `/api/v1/admin/cost-share/proposals` — feature map §40's *Events ▸ Cost-Share
 * Proposals*, and the tables `CS-9` asks to visualize (P55 · TASK-055).
 *
 * > `CS-9` — "Admin visualization: events by type, acceptance rate,
 * > counter-proposal rate, revenue, RPS outcomes"
 *
 * **This task ships the rows; P89 ships the charts.** An acceptance rate is
 * `Accepted / participants` and a counter-proposal rate is
 * `CounterProposed / participants`, and both are countable from the four
 * numbers on every row here — so a console that lists negotiations with their
 * counts is the whole of `CS-9`'s data and none of its analytics. `TASK-089`
 * owns the aggregation; inventing a rollup here would be a second one.
 *
 * ## The list is the event module's query and this module's decoration
 *
 * A negotiation spans two modules' tables: `events` carries the state, the
 * deadline and the round ceiling; `event_cost_shares` and `proposal_rounds` are
 * this module's. CLAUDE.md's rule is that neither reads the other's tables, so
 * the split is the one P54 made in the other direction — the **owner filters
 * and pages its own table** (`EVENT_NEGOTIATION.listNegotiations`), and the
 * caller decorates the page with what it owns (the scheme, the rounds used).
 * One batch per page, never one query per row.
 *
 * ## The detail is the organizer's own view, without the organizer check
 *
 * `EventResponsesService.adminView` is `view` with the `editableBy` test
 * removed and nothing else changed — same rounds, same order, same omissions.
 * `decided_by` still never leaves and an invitation is still `linkOpen` rather
 * than its hash: an administrator has more reason to read the history and no
 * more reason to hold a live credential.
 *
 * ## `permission.community.read`, and nothing that decides
 *
 * Non-mutating, so the Read-only Auditor holds it by derivation (PRD §12 q220).
 * There is no admin decision on a round: PDD §8.2 gives approve and reject to
 * the organizer, and a console that could approve on their behalf would be a
 * transition with no actor the audit trail could name.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Inject } from '@nestjs/common';
import { COST_SHARE_EVENT_TYPES, type EventResponsesView } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
} from '../event/negotiation/event-negotiation.port.js';
import { CostShareStore } from './cost-share.store.js';
import { translateCostShareError } from './costshare-errors.js';
import {
  AdminProposalListResponse,
  AdminProposalQueryDto,
  AdminProposalResponse,
} from './dto/admin-proposal.dto.js';
import { CostShareEventParamDto } from './dto/cost-share.dto.js';
import { EventResponsesViewResponse } from './dto/proposal.dto.js';
import { EventResponsesService } from './responses/event-responses.service.js';

/** P55's non-mutating half of the community console's grant. */
const READ = 'permission.community.read';

const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/cost-share/proposals', version: '1' })
export class AdminProposalsController {
  constructor(
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly store: CostShareStore,
    private readonly responses: EventResponsesService,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Every negotiation, newest movement first (CS-1..CS-7; CS-9’s table).',
    description:
      'Filtered by PDD §8.1 state and by kind. Each row carries the four participant counts an ' +
      'acceptance or counter-proposal rate is computed from, the scheme chosen, and how many ' +
      'rounds have been used against the event’s ceiling.',
  })
  @ApiOkResponse({ type: AdminProposalListResponse })
  async list(@Query() query: AdminProposalQueryDto): Promise<AdminProposalListResponse> {
    const page = await this.events.listNegotiations({
      ...(query.state === undefined ? {} : { states: [query.state] }),
      // Only the kinds a cost share can exist on. A `standard` event has no
      // negotiation and would be an empty row in a console about negotiations.
      types: query.type === undefined ? COST_SHARE_EVENT_TYPES : [query.type],
      ...(query.organizerUserId === undefined ? {} : { organizerUserId: query.organizerUserId }),
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });

    const eventIds = page.items.map((row) => row.eventId);
    // One batch each, for the page. Decorating row by row is the N+1 this
    // module's own README warns about.
    const [terms, rounds] = await Promise.all([
      this.store.termsForEvents(eventIds),
      this.store.roundCountsForEvents(eventIds),
    ]);

    return {
      items: page.items.map((row) => ({
        eventId: row.eventId,
        eventTitle: row.title,
        // Narrowed by the `types` filter above; the port answers the wider enum.
        eventType: row.type as AdminProposalResponse['eventType'],
        organizerUserId: row.organizerUserId,
        state: row.state,
        scheme: terms.get(row.eventId)?.schemeCode ?? null,
        startsAt: row.startsAt?.toISOString() ?? null,
        inviteExpiresAt: row.inviteExpiresAt?.toISOString() ?? null,
        maxRounds: row.maxRounds,
        roundsUsed: rounds.get(row.eventId) ?? 0,
        counts: row.counts,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
      total: page.total,
    };
  }

  @Get(':eventId')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'One negotiation’s round history (CS-6’s loop, as it actually ran).',
    description:
      'The organizer’s own response view without the organizer check — same participants, same ' +
      'rounds, same omissions. A 404 for an event that has no negotiation, which is the same ' +
      'answer an event that does not exist gets.',
  })
  @ApiOkResponse({ type: EventResponsesViewResponse })
  async read(@Param() params: CostShareEventParamDto): Promise<EventResponsesView> {
    return translateCostShareError(async () => this.responses.adminView(params.eventId));
  }
}
