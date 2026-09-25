import 'server-only';

/**
 * The reads behind §40's **Groups**, **Events** and **RSVPs & Attendance**
 * consoles (P55 · TASK-055; `GRP-1`..`GRP-4`, `EVT-1`..`EVT-8`, `CS-1`..`CS-7`,
 * `CS-9`, `RST-4`, `RSVP-1`).
 *
 * One module for five APIs, because they are one console's worth of subject —
 * a group, its events, their cost shares, the venue bookings those produce and
 * the RSVPs against them — and because they share one permission
 * (`permission.community.read`) and therefore one failure mode.
 *
 * ## Everything is parsed with the contracts schema
 *
 * P51's lesson, recorded in CLAUDE.md: *a schema nothing parses with drifts
 * silently*. `GroupSchema` described the database row rather than the response
 * for nine prompts and nobody noticed, because nothing ever ran it against a
 * real body. So every read here goes through {@link parsed}, and a body that
 * does not match reads as `unavailable` rather than as a page half-rendered
 * from fields that are not there.
 *
 * ## Six §40 screens, one query string
 *
 * *Meetup Events*, *Date Events*, *Community/Elite* and
 * *Online/Hybrid/Recurring* are the same list under different filters, so they
 * are one function with named presets rather than four. {@link EVENT_SCREENS}
 * is that table, and the pages read their filter out of it — which is what
 * keeps "what does the Date Events screen show" a single fact.
 */

import {
  AdminAttendanceListSchema,
  AdminCostShareSchemeListSchema,
  AdminEventListSchema,
  AdminEventRulesSchema,
  AdminEventSchema,
  AdminEventTemplateSchema,
  AdminEventTemplatesSchema,
  AdminGroupListSchema,
  AdminGroupSchema,
  AdminOfficialEventRulesSchema,
  AdminProposalListSchema,
  AdminRsvpListSchema,
  AdminTicketOrderListSchema,
  AdminVenueBookingListSchema,
  AdminWaitlistListSchema,
  EventResponsesViewSchema,
  LocationSchema,
  OrganizerEventSchema,
  RoleAssignmentSchema,
  type AdminAttendanceList,
  type AdminEvent,
  type AdminEventList,
  type AdminCostShareSchemeList,
  type AdminEventRules,
  type AdminEventTemplate,
  type AdminEventTemplates,
  type AdminGroup,
  type AdminGroupList,
  type AdminOfficialEventRules,
  type AdminProposalList,
  type AdminRsvpList,
  type AdminTicketOrderList,
  type AdminVenueBookingList,
  type AdminWaitlistList,
  type EventResponsesView,
  type AttendanceStatus,
  type EventState,
  type CreatableEventType,
  type EventType,
  type EventWaitlistStatus,
  type OrganizerEvent,
  type GroupStatus,
  type GroupVisibility,
  type RoleAssignment,
  type RsvpStatus,
  type TicketOrderStatus,
  type VenueBookingStatus,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** What a console page holds. One number, so every screen pages the same way. */
export const COMMUNITY_PAGE_SIZE = 25;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

/** A repeated query parameter — `?type=a&type=b`, which the API DTOs take as arrays. */
function repeated(key: string, values: readonly string[] | undefined): string {
  if (values === undefined || values.length === 0) return '';
  return values.map((value) => `${key}=${encodeURIComponent(value)}`).join('&');
}

/** Joins a `queryString(...)` and any repeated parameters into one query. */
function withRepeated(base: string, ...repeats: string[]): string {
  const extra = repeats.filter((part) => part.length > 0);
  if (extra.length === 0) return base;
  return base.length === 0 ? `?${extra.join('&')}` : `${base}&${extra.join('&')}`;
}

/*
 * ---------------------------------------------------------------------- groups
 */

export interface GroupListQuery {
  readonly status?: readonly GroupStatus[] | undefined;
  readonly visibility?: readonly GroupVisibility[] | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listGroups(query: GroupListQuery = {}): Promise<ReadResult<AdminGroupList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/groups${withRepeated(
        queryString({
          q: query.q,
          limit: query.limit ?? COMMUNITY_PAGE_SIZE,
          offset: query.offset ?? 0,
        }),
        repeated('status', query.status),
        repeated('visibility', query.visibility),
      )}`,
    ),
    AdminGroupListSchema,
  );
}

export async function readGroup(groupId: string): Promise<ReadResult<AdminGroup>> {
  return parsed(
    await readApi<unknown>(`/admin/groups/${encodeURIComponent(groupId)}`),
    AdminGroupSchema,
  );
}

/**
 * Who holds an organizer role at this group.
 *
 * Read-only here, and the console says so: granting one is the organizers' own
 * decision at their own scope, and taking the group off somebody is the
 * *transfer*, which moves the role and the column together.
 */
export async function groupRoleHolders(
  groupId: string,
): Promise<ReadResult<readonly RoleAssignment[]>> {
  return parsed(
    await readApi<unknown>(`/admin/groups/${encodeURIComponent(groupId)}/roles`),
    z.array(RoleAssignmentSchema),
  );
}

/*
 * ---------------------------------------------------------------------- events
 */

export interface EventListQuery {
  readonly type?: readonly EventType[] | undefined;
  readonly status?: readonly string[] | undefined;
  readonly state?: EventState | undefined;
  readonly format?: readonly string[] | undefined;
  readonly isPaid?: boolean | undefined;
  readonly recurring?: boolean | undefined;
  readonly groupId?: string | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listEvents(query: EventListQuery = {}): Promise<ReadResult<AdminEventList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/events${withRepeated(
        queryString({
          state: query.state,
          isPaid: query.isPaid === undefined ? undefined : String(query.isPaid),
          recurring: query.recurring === undefined ? undefined : String(query.recurring),
          groupId: query.groupId,
          q: query.q,
          limit: query.limit ?? COMMUNITY_PAGE_SIZE,
          offset: query.offset ?? 0,
        }),
        repeated('type', query.type),
        repeated('status', query.status),
        repeated('format', query.format),
      )}`,
    ),
    AdminEventListSchema,
  );
}

export async function readEvent(eventId: string): Promise<ReadResult<AdminEvent>> {
  return parsed(
    await readApi<unknown>(`/admin/events/${encodeURIComponent(eventId)}`),
    AdminEventSchema,
  );
}

/** §11's event-type rules and flags, and the editor's character limits. */
export async function eventRules(): Promise<ReadResult<AdminEventRules>> {
  return parsed(await readApi<unknown>('/admin/events/rules'), AdminEventRulesSchema);
}

/**
 * The §40 Events screens that are filters of one list.
 *
 * Written once, here, so "what does *Community/Elite* show" has one answer that
 * both the page and its test read. *All* is the absence of a filter, which is
 * why its entry is empty rather than missing.
 */
export const EVENT_SCREENS = {
  all: {},
  'meetup-events': { type: ['meetup'] },
  'date-events': { type: ['date'] },
  'community-elite': { type: ['community', 'elite_only'] },
  /*
   * P86c · a **paid** event is one whose organizer said so: `events.is_paid`,
   * gated on `event.ticketing` at creation. Deliberately not "an event with a
   * ticket tier" — an event with a draft tier is not selling anything, and an
   * event that says it is paid and has no tier yet is exactly the row an
   * operator is looking for (`EventRsvpFacts.isPaid`'s own note).
   */
  paid: { isPaid: true },
} as const satisfies Record<string, EventListQuery>;

/*
 * ------------------------------------------------------------- official events
 *
 * P88f · `SOC-4`, ADR-114. The list is P55's `GET /admin/events?type=community`
 * (the Community/Elite preset above); these three reads are what the console
 * needs to *act*.
 */

/** `GET /admin/community/events/rules` — asked with `permission.community.read`. */
export async function officialEventRules(): Promise<ReadResult<AdminOfficialEventRules>> {
  return parsed(
    await readApi<unknown>('/admin/community/events/rules'),
    AdminOfficialEventRulesSchema,
  );
}

/**
 * One official event as an editor sees it, through the event's own
 * `GET /events/:id`.
 *
 * There is no admin read with the description, address and online fields, and
 * adding one would be a second read path over one row. Every holder of
 * `permission.community.manage` **is** an editor of an official event
 * (`EventAccess.canEdit`, P88c), so the operator's own token gets the organizer
 * view — which is parsed with `OrganizerEventSchema` alone: a public body here
 * means the caller is not an editor, and an edit form built from it would
 * write blanks over fields it was never shown.
 */
export async function readOfficialEvent(eventId: string): Promise<ReadResult<OrganizerEvent>> {
  return parsed(
    await readApi<unknown>(`/events/${encodeURIComponent(eventId)}`),
    OrganizerEventSchema,
  );
}

/** The most cities the form offers — `GET /geo/locations`' page ceiling (PRD §12 q706). */
export const OFFICIAL_EVENT_CITY_MAX = 100;

export interface CityOption {
  readonly id: string;
  readonly name: string;
  readonly timezone: string | null;
}

/**
 * The supported cities an official event may be placed in — the platform's
 * vocabulary (`GET /geo/locations?kind=city&supported=true`), the one the Talk
 * city picker reads, rather than `/admin/locations`, which a Community Manager
 * does not hold the permission for. The city decides the event's country, and
 * the country is what `community_events` is asked for.
 */
export async function officialEventCities(): Promise<
  ReadResult<{ readonly cities: readonly CityOption[]; readonly total: number }>
> {
  const result = parsed(
    await readApi<unknown>(
      `/geo/locations${queryString({ kind: 'city', supported: 'true', limit: OFFICIAL_EVENT_CITY_MAX })}`,
    ),
    z.object({ items: z.array(LocationSchema), total: z.int().min(0) }),
  );
  if (!result.ok) return result;
  return {
    ok: true,
    data: {
      cities: result.data.items.map((city) => ({
        id: city.id,
        name: city.name,
        timezone: city.timezone,
      })),
      total: result.data.total,
    },
  };
}

/*
 * ------------------------------------------------------------------- proposals
 */

export interface ProposalListQuery {
  readonly state?: EventState | undefined;
  readonly type?: 'meetup' | 'date' | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listProposals(
  query: ProposalListQuery = {},
): Promise<ReadResult<AdminProposalList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/cost-share/proposals${queryString({
        state: query.state,
        type: query.type,
        limit: query.limit ?? COMMUNITY_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    AdminProposalListSchema,
  );
}

/** One negotiation's round history — the organizer's own view (`CS-6`). */
export async function readProposal(eventId: string): Promise<ReadResult<EventResponsesView>> {
  return parsed(
    await readApi<unknown>(`/admin/cost-share/proposals/${encodeURIComponent(eventId)}`),
    EventResponsesViewSchema,
  );
}

/*
 * -------------------------------------------------------------- venue bookings
 */

export interface VenueBookingListQuery {
  readonly status?: VenueBookingStatus | undefined;
  readonly businessId?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listVenueBookings(
  query: VenueBookingListQuery = {},
): Promise<ReadResult<AdminVenueBookingList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/venue-bookings${queryString({
        status: query.status,
        businessId: query.businessId,
        limit: query.limit ?? COMMUNITY_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    AdminVenueBookingListSchema,
  );
}

/*
 * ------------------------------------------------------------- scheme catalogue
 */

/**
 * The cost-sharing scheme catalogue, in kind and position order.
 *
 * Read with `permission.config.read` rather than `permission.community.read`: a
 * scheme row is a **product rule**, like a `config` row, which is why P45 put
 * it behind the config permissions and why the editor is a different grant from
 * the console it sits on. A Community Manager reads the proposals and cannot
 * change what schemes exist.
 */
export async function listCostShareSchemes(): Promise<ReadResult<AdminCostShareSchemeList>> {
  return parsed(
    await readApi<unknown>('/admin/cost-share/schemes'),
    AdminCostShareSchemeListSchema,
  );
}

/*
 * ----------------------------------------------------------------------- rsvps
 */

export interface RsvpListQuery {
  readonly eventId?: string | undefined;
  readonly status?: readonly RsvpStatus[] | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listRsvps(query: RsvpListQuery = {}): Promise<ReadResult<AdminRsvpList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/rsvps${withRepeated(
        queryString({
          eventId: query.eventId,
          limit: query.limit ?? COMMUNITY_PAGE_SIZE,
          offset: query.offset ?? 0,
        }),
        repeated('status', query.status),
      )}`,
    ),
    AdminRsvpListSchema,
  );
}

/*
 * ------------------------------------------------- the queue and the door
 *
 * P86c, over the APIs P86a and P86b shipped. All three are
 * `permission.community.read`, the same non-mutating key the rest of this
 * console uses, and **all three are read-only**: §14 gives the Super Admin
 * four *rules* and a workflow and not a verb over one row, and each of those
 * rules has a console that already owns it (ADR-103 §9, ADR-104 §10).
 */

export interface WaitlistListQuery {
  readonly eventId?: string | undefined;
  readonly userId?: string | undefined;
  readonly status?: readonly EventWaitlistStatus[] | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listWaitlists(
  query: WaitlistListQuery = {},
): Promise<ReadResult<AdminWaitlistList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/waitlists${withRepeated(
        queryString({
          eventId: query.eventId,
          userId: query.userId,
          limit: query.limit ?? COMMUNITY_PAGE_SIZE,
          offset: query.offset ?? 0,
        }),
        repeated('status', query.status),
      )}`,
    ),
    AdminWaitlistListSchema,
  );
}

export interface AttendanceListQuery {
  readonly eventId?: string | undefined;
  readonly userId?: string | undefined;
  readonly status?: readonly AttendanceStatus[] | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/**
 * `GET /admin/attendance`, which is **both** §40 screens.
 *
 * *QR Check-ins* is `?status=checked_in` and *No-shows* is `?status=no_show`;
 * unfiltered it is every row somebody has decided. There is no third value:
 * `rsvps.attendance` is `null` until an organizer scans or marks, and `null`
 * is the absence of a row here rather than a status anybody can list (PRD §12
 * q643) — which is why neither screen can be made to show "everybody who did
 * not turn up" and neither pretends to.
 */
export async function listAttendance(
  query: AttendanceListQuery = {},
): Promise<ReadResult<AdminAttendanceList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/attendance${withRepeated(
        queryString({
          eventId: query.eventId,
          userId: query.userId,
          limit: query.limit ?? COMMUNITY_PAGE_SIZE,
          offset: query.offset ?? 0,
        }),
        repeated('status', query.status),
      )}`,
    ),
    AdminAttendanceListSchema,
  );
}

export interface TicketOrderListQuery {
  readonly eventId?: string | undefined;
  readonly buyerUserId?: string | undefined;
  readonly status?: readonly TicketOrderStatus[] | undefined;
  /** This route pages by **page number**, not by offset — its DTO's own shape. */
  readonly page?: number | undefined;
}

export async function listTicketOrders(
  query: TicketOrderListQuery = {},
): Promise<ReadResult<AdminTicketOrderList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ticket-orders${withRepeated(
        queryString({
          eventId: query.eventId,
          buyerUserId: query.buyerUserId,
          page: query.page ?? 1,
        }),
        repeated('status', query.status),
      )}`,
    ),
    AdminTicketOrderListSchema,
  );
}

/* ------------------------------------------------- P87b · Events ▸ Templates */

export interface EventTemplateListQuery {
  readonly ownerUserId?: string | undefined;
  readonly producesType?: CreatableEventType | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/**
 * `EVT-10`'s blueprints, and whether templates are available at all.
 *
 * The response carries `availability` beside the rows because §11 row 13's
 * Super Admin column is "Template versioning, **availability**" — and every
 * part of the second half is edited on the console that owns it, so the API
 * resolves it and this console explains it.
 */
export async function listEventTemplates(
  query: EventTemplateListQuery = {},
): Promise<ReadResult<AdminEventTemplates>> {
  return parsed(
    await readApi<unknown>(
      `/admin/events/templates${queryString({
        ownerUserId: query.ownerUserId,
        producesType: query.producesType,
        limit: query.limit ?? COMMUNITY_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    AdminEventTemplatesSchema,
  );
}

/** One blueprint with every saved body, newest first. */
export async function readEventTemplate(
  templateId: string,
): Promise<ReadResult<AdminEventTemplate>> {
  return parsed(
    await readApi<unknown>(`/admin/events/templates/${encodeURIComponent(templateId)}`),
    AdminEventTemplateSchema,
  );
}
