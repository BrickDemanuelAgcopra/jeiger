/**
 * The event aggregate: create, edit, publish, cancel, archive, restore, delete
 * and copy (`EVT-1`, `EVT-2`, `EVT-3`, `EVT-5`; PDD §7 step 5).
 *
 * ## Seven rules, each here because more than one route depends on it
 *
 * **1. The kind is gated at the route, everything else here.** `POST /events`
 * carries `@Requires({ anyOf, select })` on `event.create.<type>`. The format and
 * the price are asked of `EventCapabilities` in the service, because a route
 * gates on one key (ADR-051). An **official community event** also needs
 * `permission.community.manage`: §11 calls it official, and `rbac.ts` forbids
 * role-gating a key a non-business plan can carry, so the rule lives here as an
 * ordinary permission check rather than as a `gates` entry. P88c moved that
 * check, and the rest of what makes an event official, to
 * `OfficialEventRules`: an official event is created and published only from
 * the staff console (`actor.staff`), is free, standalone and venue-less, and
 * asks its capabilities of the flags rather than of a staff member's plan.
 *
 * **2. A kind never changes.** It is what the event was created under, and an
 * edit that turned a `standard` event into a `fundraising` one would be a
 * capability acquired without the gate that sells it. Copy an event to change it.
 *
 * **3. A draft may be incomplete; a published event may not.** Title, start,
 * duration and time zone are required at publish — here, and by
 * `events_published_complete_check` in the database. Scheduling limits
 * (`event.min_lead_minutes`, `event.max_advance_days`,
 * `event.max_duration_minutes`) are checked wherever a start is written, and the
 * lead time again at publish, because a draft saved last week for tomorrow may
 * be for yesterday by the time it is published.
 *
 * **4. The monthly quota is spent on publish, not create.** The publish route
 * carries `@Requires('events.per_month')`, so the guard consumes it and
 * `EntitlementInterceptor` hands it back if anything here throws. A draft is
 * somebody's unfinished form; a plan selling ten events a month is selling ten
 * events people can see (PRD §12 q224).
 *
 * **5. A draft is deleted; everything else is cancelled.** PDD §8.1 writes
 * "delete ▶ (removed)" from `Draft` only. A published event was announced to
 * people, so it is cancelled with a reason, and cancelling is refused once the
 * event is within `event.cancel_cutoff_minutes` of its start — or has started,
 * which is not configurable.
 *
 * **6. Converting a draft is one transaction.** The event, its themes and the
 * draft's `converted_event_id` commit together, and the draft stamp is
 * conditional on the draft still being open, so a double submit makes one
 * event (P23's handover).
 *
 * **7. Every live change publishes.** `event.published` on publish,
 * `event.cancelled` on cancel, `event.updated` for everything after — including
 * archive and restore, which the indexer has to see.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  DATE_EVENT_INVITEE_REFUSAL_MESSAGES,
  canTransitionEventStatus,
  isCostShareEventType,
  STANDALONE_ONLY_EVENT_TYPES,
  type ConfigContext,
  type EventFormat,
  type EventHostWrite,
  type EventStatus,
  type EventType,
  type FlagContext,
  type ThemeQuantity,
} from '@jeiger/contracts';

import { EventPublishGuardRegistry } from './event-publish-guard.registry.js';
import { EventFunnelRecorder } from '../../analytics/event-funnel.recorder.js';
import { ProductRejectedError, ProductService } from '../../business/products/product.service.js';
import { VenueService } from '../../business/venue/venue.service.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventDraftService } from '../drafts/event-draft.service.js';
import { EventDraftStore } from '../drafts/event-draft.store.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EVENT_AUDIT_ACTIONS, EVENT_ENTITY_TYPES } from '../event.constants.js';
import { EventEvents, type EventChangeKind } from '../event.events.js';
import { EventStore } from '../event.store.js';
import { EventCapabilities } from '../gating/event-capabilities.service.js';
import { EventOnlineRules } from '../online/event-online-rules.js';
import { EventSeriesStore } from '../recurrence/event-series.store.js';
import { OFFICIAL_EVENT_TYPE, OfficialEventRules } from '../official/official-event-rules.js';
import {
  isNetworkEvent,
  NetworkEventRules,
  type NetworkEventPlacement,
} from '../network/network-event-rules.js';
import { DateEventMatchRegistry } from '../participants/date-event-match.registry.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';

/** What the create form sends. Everything but the kind may be filled in later. */
export interface CreateEventInput {
  readonly type: EventType;
  readonly draftId?: string | undefined;
  readonly groupId?: string | undefined;
  /** P100b. A `network` event's network (ADR-136); refused on any other kind. */
  readonly networkId?: string | undefined;
  /** P100b. The network's groups it runs in, the home group first; `groupId` is then omitted. */
  readonly networkGroupIds?: readonly string[] | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly startsAt?: string | undefined;
  readonly durationMin?: number | undefined;
  readonly timezone?: string | undefined;
  readonly format?: EventFormat | undefined;
  readonly isPaid?: boolean | undefined;
  readonly onlineUrl?: string | undefined;
  /** P49. The rest of the online bundle; refused on an in-person event (`EventOnlineRules`). */
  readonly onlinePassword?: string | undefined;
  readonly onlineInstructions?: string | undefined;
  /** P49. "Hide link until RSVP"; defaults to hidden. */
  readonly onlineLinkHidden?: boolean | undefined;
  readonly venueBusinessId?: string | undefined;
  readonly locationId?: string | undefined;
  readonly address?: string | undefined;
  readonly directions?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly coverMediaId?: string | undefined;
  readonly currency?: string | undefined;
  readonly themeProductIds?: readonly string[] | undefined;
  /**
   * TASK-230 (PRD §12 q1343): how many of each Theme product the estimate
   * counts. Every product named must be in the Theme being written.
   */
  readonly themeQuantities?: readonly ThemeQuantity[] | undefined;
  readonly topicIds?: readonly string[] | undefined;
  readonly hosts?: readonly EventHostWrite[] | undefined;
}

/** What an edit may change. Not the kind (rule 2), not the group, not the status. */
export type UpdateEventInput = Partial<
  Omit<
    CreateEventInput,
    | 'type'
    | 'draftId'
    | 'groupId'
    | 'networkId'
    | 'networkGroupIds'
    | 'description'
    | 'onlineUrl'
    | 'onlinePassword'
    | 'onlineInstructions'
    | 'address'
    | 'directions'
    | 'venueBusinessId'
    | 'locationId'
    | 'categoryId'
    | 'coverMediaId'
  >
> & {
  readonly description?: string | null | undefined;
  readonly onlineUrl?: string | null | undefined;
  readonly onlinePassword?: string | null | undefined;
  readonly onlineInstructions?: string | null | undefined;
  readonly address?: string | null | undefined;
  readonly directions?: string | null | undefined;
  readonly venueBusinessId?: string | null | undefined;
  readonly locationId?: string | null | undefined;
  readonly categoryId?: string | null | undefined;
  readonly coverMediaId?: string | null | undefined;
};

/** P49. How an edit reached this event. */
export interface UpdateOptions {
  /**
   * Set by `EventSeriesService` when a series-wide edit applies the same patch to
   * each occurrence; an edit without it detaches a published occurrence from the
   * series, so the next series-wide edit leaves it alone.
   */
  readonly fromSeries?: boolean;
}

/** The acting account, as the service needs it. */
export interface EventActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
  /**
   * P88c. Set only by the staff console (`/admin/community/events`), whose
   * routes carry `@RequiresPermission('permission.community.manage')`. It is
   * what lets a create or a publish be an official event's — and nothing else
   * (`OfficialEventRules`, rule 2).
   */
  readonly staff?: true;
}

/**
 * P69. `event_participants.name` is NOT NULL, and a match whose profile has no
 * display name still needs a label on the organizer's list.
 */
const MATCH_PARTICIPANT_FALLBACK_NAME = 'Your match';

/** The platform default when neither a draft, the form nor a location names a currency. */
const FALLBACK_CURRENCY = 'USD';

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

/** How many recipients one announcement trigger carries. The engine enqueues per trigger. */
const ANNOUNCE_BATCH = 500;

/** The group permission to publish an event in a group (`EVT-2`). */
const GROUP_CREATE_PERMISSION = 'permission.event.create';

/** The group permission a host must hold at a group event. */
const GROUP_HOST_PERMISSION = 'permission.event.host';

/** Where `assertHosts` asks: one group, or a network event's placement (P100b). */
interface HostScope {
  readonly groupId: string | null;
  readonly placement: NetworkEventPlacement | null;
}

@Injectable()
export class EventService {
  private readonly logger = new Logger(EventService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: EventStore,
    private readonly access: EventAccess,
    private readonly capabilities: EventCapabilities,
    private readonly config: ConfigStore,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
    private readonly events: EventEvents,
    private readonly drafts: EventDraftService,
    private readonly draftStore: EventDraftStore,
    private readonly products: ProductService,
    private readonly venues: VenueService,
    private readonly topics: TopicService,
    private readonly locations: LocationService,
    private readonly notifications: NotificationsService,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
    private readonly funnel: EventFunnelRecorder,
    private readonly onlineRules: EventOnlineRules,
    private readonly seriesStore: EventSeriesStore,
    private readonly matches: DateEventMatchRegistry,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly official: OfficialEventRules,
    private readonly networkRules: NetworkEventRules,
    /** TASK-241d: what other modules refuse a publish for (a court still unpaid). */
    @Optional() private readonly publishGuards?: EventPublishGuardRegistry,
  ) {}

  /*
   * ------------------------------------------------------------------- create
   */

  async create(actor: EventActor, input: CreateEventInput): Promise<EventRow> {
    const official = await this.assertOfficialCreate(actor, input);

    const draft =
      input.draftId === undefined
        ? undefined
        : await this.drafts.openForConversion(actor.userId, input.draftId);

    if (draft !== undefined) {
      if (draft.type !== input.type) {
        throw new EventRejectedError(
          'invalid',
          `This draft is for a ${draft.type} event, not a ${input.type} one.`,
        );
      }
      // `EVT-2`: "standalone (required for Date Events and product-card events)".
      if (input.groupId !== undefined) {
        throw new EventRejectedError('invalid', 'An event made from a product card is standalone.');
      }
    }

    if (STANDALONE_ONLY_EVENT_TYPES.includes(input.type) && input.groupId !== undefined) {
      throw new EventRejectedError('invalid', `A ${input.type} event cannot belong to a group.`);
    }

    // P100b: a network event is placed by its network's rules; every other kind names no network.
    const placement = await this.networkRules.placementFor(actor.userId, input);
    const groupId = placement?.groupIds[0] ?? input.groupId;
    if (placement === null && groupId !== undefined) {
      await this.assertGroupPublishable(actor.userId, groupId);
    }

    const format = input.format ?? 'in_person';
    const isPaid = input.isPaid ?? false;
    const context = await this.configContext(input.locationId ?? null);
    if (official) {
      const flagContext = officialFlagContext(actor.userId, context);
      await this.official.assertOpen(flagContext);
      await this.official.assertAttributes(flagContext, { format, isPaid });
    } else {
      await this.capabilities.assertAttributes(actor.entitlement, { format, isPaid });
    }

    await this.assertText({ title: input.title, description: input.description }, context);
    const startsAt = parseStart(input.startsAt);
    await this.assertSchedule(startsAt, input.durationMin ?? null, input.timezone ?? null, context);
    const { onlineProvider } = await this.onlineRules.check(
      {
        format,
        onlineUrl: input.onlineUrl ?? null,
        onlinePassword: input.onlinePassword ?? null,
        onlineInstructions: input.onlineInstructions ?? null,
      },
      context,
    );

    const venueBusinessId = input.venueBusinessId ?? draft?.venueBusinessId ?? null;
    if (input.venueBusinessId !== undefined) await this.assertVenue(input.venueBusinessId);
    // A draft's preselected venue is booked as surely as a chosen one (P44).
    if (venueBusinessId !== null) await this.assertMayBookVenue(actor, venueBusinessId);

    const themeProductIds = input.themeProductIds ?? draft?.themeProductIds ?? [];
    await this.assertThemes(themeProductIds, context);

    const hosts = input.hosts ?? [];
    await this.assertHosts(hosts, { groupId: groupId ?? null, placement }, context);

    const currency =
      input.currency ?? draft?.currency ?? (await this.currencyFor(input.locationId ?? null));

    const seeded = draft === undefined ? null : await this.matchParticipant(actor, draft);

    const created = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.insert(
        {
          type: input.type,
          status: 'draft',
          state: 'Draft',
          groupId: groupId ?? null,
          networkId: placement?.networkId ?? null,
          networkGroupIds: placement === null ? null : [...placement.groupIds],
          organizerUserId: actor.userId,
          title: input.title ?? null,
          description: input.description ?? null,
          startsAt,
          durationMin: input.durationMin ?? null,
          timezone: input.timezone ?? null,
          format,
          isPaid,
          onlineUrl: input.onlineUrl ?? null,
          onlinePassword: input.onlinePassword ?? null,
          onlineInstructions: input.onlineInstructions ?? null,
          onlineProvider,
          onlineLinkHidden: input.onlineLinkHidden ?? true,
          venueBusinessId,
          locationId: input.locationId ?? null,
          address: input.address ?? null,
          directions: input.directions ?? null,
          categoryId: input.categoryId ?? draft?.categoryId ?? null,
          coverMediaId: input.coverMediaId ?? null,
          currency,
          createdFromProductId: draft?.fromProductId ?? null,
          createdFromDraftId: draft?.id ?? null,
          createdBy: actor.userId,
        },
        manager,
      );

      await this.store.replaceThemes(
        row.id,
        themeProductIds,
        manager,
        quantitiesOf(themeProductIds, input.themeQuantities),
      );
      // TASK-294: the combination the Create Event press named rides onto its Theme row.
      if (draft?.fromProductId != null && themeProductIds.includes(draft.fromProductId)) {
        const variant = await this.draftStore.fromVariantOf(draft.id, manager);
        if (variant !== null) {
          await this.store.setThemeVariant(row.id, draft.fromProductId, variant, manager);
        }
      }
      await this.store.replaceHosts(row.id, hosts.map(toNewHost), manager);

      if (seeded !== null) {
        // P69 · Suggest a Date: the match's other person is the Date Event's participant.
        const participant = await this.store.insertParticipant(
          {
            eventId: row.id,
            userId: seeded.userId,
            name: seeded.name,
            emailEncrypted: null,
            emailIndex: null,
            phoneEncrypted: null,
            phoneIndex: null,
            createdBy: actor.userId,
          },
          manager,
        );
        await this.audit.record(
          {
            actorId: actor.userId,
            action: EVENT_AUDIT_ACTIONS.participantAdd,
            entityType: EVENT_ENTITY_TYPES.participant,
            entityId: participant.id,
            before: null,
            after: {
              eventId: row.id,
              name: participant.name,
              hasAccount: true,
              hasEmail: false,
              hasPhone: false,
              fromMatch: true,
            },
          },
          manager,
        );
      }

      if (
        draft !== undefined &&
        !(await this.draftStore.markConverted(draft.id, row.id, manager))
      ) {
        // A second submit of the same form lost the race; its transaction rolls
        // back, so the first submit's event is the only one.
        throw new EventRejectedError('draft_converted', 'This draft has already become an event.');
      }

      await this.record(manager, actor.userId, EVENT_AUDIT_ACTIONS.create, row, null);
      return row;
    });

    if (input.topicIds !== undefined && input.topicIds.length > 0) {
      // Outside the transaction: `TopicService.assign` opens its own and enforces
      // `taxonomy.max_topics_per_event`. A failure leaves an event with no topics.
      await this.topics.assign('event', created.id, input.topicIds);
    }
    // PDD §17's first funnel step (P47). Only the kinds that negotiate a cost
    // have a funnel; the recorder never throws.
    if (isCostShareEventType(created.type)) {
      await this.funnel.record('created', { eventId: created.id, eventType: created.type });
    }
    return created;
  }

  /*
   * ------------------------------------------------------------------- update
   */

  async update(
    actor: EventActor,
    eventId: string,
    patch: UpdateEventInput,
    options: UpdateOptions = {},
  ): Promise<EventRow> {
    const existing = await this.access.loadEditable(actor.userId, eventId);
    if (existing.status !== 'draft' && existing.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${existing.status} event cannot be edited. Restore it first.`,
      );
    }

    const format = patch.format ?? existing.format;
    const isPaid = patch.isPaid ?? existing.isPaid;
    const locationId = patch.locationId === undefined ? existing.locationId : patch.locationId;
    const context = await this.configContext(locationId);
    if (existing.type === OFFICIAL_EVENT_TYPE) {
      // Whichever door the edit came through: the kind decides, not the route.
      this.official.assertShape({ venueBusinessId: patch.venueBusinessId, isPaid: patch.isPaid });
      if (format !== existing.format) {
        await this.official.assertAttributes(officialFlagContext(actor.userId, context), {
          format,
          isPaid,
        });
      }
    } else if (format !== existing.format || isPaid !== existing.isPaid) {
      await this.capabilities.assertAttributes(actor.entitlement, { format, isPaid });
    }

    await this.assertText(
      { title: patch.title, description: patch.description ?? undefined },
      context,
    );

    const startsAt = patch.startsAt === undefined ? existing.startsAt : parseStart(patch.startsAt);
    const durationMin = patch.durationMin ?? existing.durationMin;
    const timezone = patch.timezone ?? existing.timezone;
    if (
      patch.startsAt !== undefined ||
      patch.durationMin !== undefined ||
      patch.timezone !== undefined
    ) {
      await this.assertSchedule(startsAt, durationMin, timezone, context);
    }
    if (patch.venueBusinessId != null && patch.venueBusinessId !== existing.venueBusinessId) {
      await this.assertVenue(patch.venueBusinessId);
      await this.assertMayBookVenue(actor, patch.venueBusinessId);
    }
    if (patch.themeProductIds !== undefined)
      await this.assertThemes(patch.themeProductIds, context);
    if (patch.hosts !== undefined) {
      await this.assertHosts(patch.hosts, this.hostScopeOf(existing), context);
    }

    const onlineUrl = patch.onlineUrl === undefined ? existing.onlineUrl : patch.onlineUrl;
    const onlineTouched =
      patch.format !== undefined ||
      patch.onlineUrl !== undefined ||
      patch.onlinePassword !== undefined ||
      patch.onlineInstructions !== undefined;
    const online = onlineTouched
      ? await this.onlineRules.check(
          {
            format,
            onlineUrl,
            onlinePassword:
              patch.onlinePassword === undefined ? existing.onlinePassword : patch.onlinePassword,
            onlineInstructions:
              patch.onlineInstructions === undefined
                ? existing.onlineInstructions
                : patch.onlineInstructions,
          },
          context,
        )
      : undefined;

    const row: Partial<EventRow> = {};
    if (patch.title !== undefined) row.title = patch.title;
    if (patch.description !== undefined) row.description = patch.description;
    if (patch.startsAt !== undefined) row.startsAt = startsAt;
    if (patch.durationMin !== undefined) row.durationMin = patch.durationMin;
    if (patch.timezone !== undefined) row.timezone = patch.timezone;
    if (patch.format !== undefined) row.format = patch.format;
    if (patch.isPaid !== undefined) row.isPaid = patch.isPaid;
    if (patch.onlineUrl !== undefined) row.onlineUrl = patch.onlineUrl;
    if (patch.onlinePassword !== undefined) row.onlinePassword = patch.onlinePassword;
    if (patch.onlineInstructions !== undefined) row.onlineInstructions = patch.onlineInstructions;
    if (patch.onlineLinkHidden !== undefined) row.onlineLinkHidden = patch.onlineLinkHidden;
    if (online !== undefined) row.onlineProvider = online.onlineProvider;
    // A link typed over a meeting JEIGER created leaves that meeting to its owner (q276).
    if (existing.onlineMeetingId !== null && onlineUrl !== existing.onlineUrl) {
      row.onlineMeetingId = null;
      row.onlineMeetingOwnerId = null;
    }
    if (patch.venueBusinessId !== undefined) row.venueBusinessId = patch.venueBusinessId;
    if (patch.locationId !== undefined) row.locationId = patch.locationId;
    if (patch.address !== undefined) row.address = patch.address;
    if (patch.directions !== undefined) row.directions = patch.directions;
    if (patch.categoryId !== undefined) row.categoryId = patch.categoryId;
    if (patch.coverMediaId !== undefined) row.coverMediaId = patch.coverMediaId;
    if (patch.currency !== undefined) row.currency = patch.currency;

    // A published event may not be edited back into incompleteness.
    if (existing.status === 'published') {
      assertComplete({ ...existing, ...row } as EventRow);
      this.onlineRules.assertPublishable({ ...existing, ...row } as EventRow);
    }

    // P49: an occurrence edited on its own leaves the series' later edits alone.
    if (
      existing.seriesId !== null &&
      existing.status === 'published' &&
      options.fromSeries !== true
    ) {
      row.seriesDetached = true;
    }
    // A draft series moves with its first occurrence: the rule's DTSTART is that start.
    const reanchor =
      existing.seriesId !== null &&
      existing.status === 'draft' &&
      startsAt !== null &&
      timezone !== null &&
      (patch.startsAt !== undefined || patch.timezone !== undefined);
    if (reanchor) row.occurrenceStartsAt = startsAt;

    const updated = await this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(eventId, row, manager);
      if (saved === undefined) throw new EventRejectedError('not_found', 'No such event.');
      if (reanchor && existing.seriesId !== null && startsAt !== null && timezone !== null) {
        await this.seriesStore.reanchor(existing.seriesId, startsAt, timezone, manager);
      }
      if (patch.themeProductIds !== undefined || patch.themeQuantities !== undefined) {
        const themeIds = patch.themeProductIds ?? (await this.store.themesFor(eventId, manager));
        await this.store.replaceThemes(
          eventId,
          themeIds,
          manager,
          quantitiesOf(themeIds, patch.themeQuantities),
        );
      }
      if (patch.hosts !== undefined) {
        await this.store.replaceHosts(eventId, patch.hosts.map(toNewHost), manager);
      }
      await this.record(manager, actor.userId, EVENT_AUDIT_ACTIONS.update, saved, existing);
      return saved;
    });

    if (patch.topicIds !== undefined) await this.topics.assign('event', eventId, patch.topicIds);

    if (updated.status === 'published') {
      await this.events.updated({
        eventId,
        actorId: actor.userId,
        groupId: updated.groupId,
        change: changeKindOf(patch),
      });
    }
    return updated;
  }

  /*
   * ------------------------------------------------------------------ publish
   */

  /**
   * Publish a draft (`EVT-3`, feature map §11 "publish announcement").
   *
   * @param announce tell the group's active members, through `events.new_event`.
   * Ignored for a standalone event, which has nobody to tell.
   */
  async publish(actor: EventActor, eventId: string, announce: boolean): Promise<EventRow> {
    const published = await this.publishHeld(actor, eventId);
    await this.events.published({ eventId, actorId: actor.userId, groupId: published.groupId });
    if (announce && published.groupId !== null) await this.announce(published);
    return published;
  }

  /**
   * TASK-170 · `EVT-12` (PRD §12 q1263): publish for a send that may still be
   * refused. Every check `publish` makes, the same row and audit — and **no
   * `event.published` yet**, so nothing downstream (search, the feed, a group's
   * members) hears of an event whose invitations may never go out. The caller
   * ends it with `announceHeldPublish` or `revertHeldPublish`.
   */
  async publishForSend(actor: EventActor, eventId: string): Promise<EventRow> {
    return this.publishHeld(actor, eventId);
  }

  /** The held publish's `event.published`, once the send it waited for succeeded. */
  async announceHeldPublish(actorId: string, event: EventRow): Promise<void> {
    await this.events.published({ eventId: event.id, actorId, groupId: event.groupId });
  }

  /**
   * Undo `publishForSend` after the send was refused: back to `draft` under the
   * row lock, but **only** if the row is still exactly what that publish wrote
   * — published at that instant, the negotiation still `Draft` — so a revert
   * that arrives late can never take down an event something else has since
   * moved. Audited like the publish it undoes. Answers whether it reverted.
   */
  async revertHeldPublish(actorId: string, eventId: string, publishedAt: Date): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const current = await this.store.findForUpdate(eventId, manager);
      if (
        current === undefined ||
        current.status !== 'published' ||
        current.publishedAt?.getTime() !== publishedAt.getTime() ||
        current.state !== 'Draft'
      ) {
        return false;
      }
      const saved = await this.store.update(
        eventId,
        { status: 'draft', publishedAt: null },
        manager,
      );
      if (saved === undefined) return false;
      await this.record(manager, actorId, EVENT_AUDIT_ACTIONS.publishRevert, saved, current);
      return true;
    });
  }

  /** `publish` up to its commit: the checks, the row and its audit, no announcement. */
  private async publishHeld(actor: EventActor, eventId: string): Promise<EventRow> {
    const existing = await this.access.loadEditable(actor.userId, eventId);
    const official = existing.type === OFFICIAL_EVENT_TYPE;
    if (official !== (actor.staff === true)) throw wrongDoor(official);
    assertTransition(existing.status, 'published');
    assertComplete(existing);
    this.onlineRules.assertPublishable(existing);

    const context = await this.configContext(existing.locationId);
    // P88c: the switch stops new official events, and publishing is one.
    if (official) await this.official.assertOpen(officialFlagContext(actor.userId, context));
    await this.assertSchedule(existing.startsAt, existing.durationMin, existing.timezone, context);
    await this.assertLeadTime(existing.startsAt, context);
    await this.assertMinimumThemes(existing, context);
    // TASK-241d (`EVT-22`): another module's precondition, e.g. the court paid for.
    const refusal = (await this.publishGuards?.refusalFor(existing.id)) ?? null;
    if (refusal !== null) {
      throw new EventRejectedError('invalid', refusal.message, {
        field: refusal.field,
        reason: refusal.reason,
      });
    }
    if (isNetworkEvent(existing)) {
      // P100b: the network approved, the caller its admin, every group still in it.
      await this.networkRules.assertRunnable(actor.userId, this.networkRules.placementOf(existing));
    } else if (existing.groupId !== null) {
      await this.assertGroupPublishable(actor.userId, existing.groupId);
    }

    return this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(
        eventId,
        { status: 'published', publishedAt: new Date() },
        manager,
      );
      if (saved === undefined) throw new EventRejectedError('not_found', 'No such event.');
      await this.record(manager, actor.userId, EVENT_AUDIT_ACTIONS.publish, saved, existing);
      return saved;
    });
  }

  /*
   * ------------------------------------------------------- cancel / archive
   */

  async cancel(userId: string, eventId: string, reason: string): Promise<EventRow> {
    const existing = await this.access.loadEditable(userId, eventId);
    return this.cancelLoaded(userId, existing, reason);
  }

  /**
   * TASK-211 · `RPS-5`: "Cancel the date" from the loser's pop-up, organizer or
   * invitee. No edit check — `EVENT_NEGOTIATION.cancelAsGameLoser`'s caller has
   * proved the account is the one the game's result asked. Every other rule of
   * a cancel holds, and the audit row names the loser.
   *
   * The caller's check ran under its own, already released lock, so the loser's
   * Yes may have confirmed the date since. The state is read again under this
   * transaction's row lock — the lock every negotiation move takes — and a
   * date that is no longer waiting on the result is not cancelled here.
   */
  async cancelAsGameLoser(userId: string, eventId: string, reason: string): Promise<EventRow> {
    const existing = await this.store.findById(eventId);
    if (existing === undefined) throw new EventRejectedError('not_found', 'No such event.');
    return this.cancelLoaded(userId, existing, reason, 'PartiallyAccepted');
  }

  /**
   * TASK-251b (q1479): a friendly game the organizer set to call itself off
   * when too few players are in. No edit check — nobody is signed in; the
   * platform applies the organizer's own rule, so the audit row and
   * `cancelled_by` name the organizer, and the reason says it was automatic.
   * Every other rule of a cancel holds. `undefined` when the event has no
   * organizer or is no longer there.
   */
  async cancelOnOrganizersRule(eventId: string, reason: string): Promise<EventRow | undefined> {
    const existing = await this.store.findById(eventId);
    if (existing?.organizerUserId == null) return undefined;
    return this.cancelLoaded(existing.organizerUserId, existing, reason);
  }

  private async cancelLoaded(
    userId: string,
    existing: EventRow,
    reason: string,
    whileState?: EventRow['state'],
  ): Promise<EventRow> {
    const eventId = existing.id;
    assertTransition(existing.status, 'cancelled');

    if (reason.trim().length === 0) {
      throw new EventRejectedError('invalid', 'A cancellation needs a reason attendees can read.');
    }

    const context = await this.configContext(existing.locationId);
    const cutoff = await this.config.get('event.cancel_cutoff_minutes', context);
    if (
      existing.startsAt !== null &&
      Date.now() > existing.startsAt.getTime() - cutoff * MS_PER_MINUTE
    ) {
      throw new EventRejectedError(
        'not_cancellable',
        cutoff === 0
          ? 'This event has already started.'
          : `An event cannot be cancelled within ${cutoff} minutes of its start.`,
        { cutoffMinutes: cutoff },
      );
    }

    const cancelled = await this.dataSource.transaction(async (manager) => {
      if (whileState !== undefined) {
        const locked = await this.store.findForUpdate(eventId, manager);
        if (locked === undefined) throw new EventRejectedError('not_found', 'No such event.');
        if (locked.state !== whileState || locked.status !== existing.status) {
          throw new EventRejectedError(
            'not_cancellable',
            'This date is no longer waiting on the match result.',
          );
        }
      }
      const saved = await this.store.update(
        eventId,
        {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledBy: userId,
          cancelReason: reason.trim(),
        },
        manager,
      );
      if (saved === undefined) throw new EventRejectedError('not_found', 'No such event.');
      await this.record(manager, userId, EVENT_AUDIT_ACTIONS.cancel, saved, existing);
      return saved;
    });

    await this.events.cancelled({ eventId, actorId: userId, groupId: cancelled.groupId });
    return cancelled;
  }

  /**
   * Archive a cancelled event, or a published one that has ended.
   *
   * Archiving an upcoming published event is refused: it would take an event
   * off everybody's calendar without telling anybody, which is what cancel is.
   */
  async archive(userId: string, eventId: string): Promise<EventRow> {
    const existing = await this.access.loadEditable(userId, eventId);
    assertTransition(existing.status, 'archived');

    if (existing.status === 'published' && !hasEnded(existing, new Date())) {
      throw new EventRejectedError(
        'illegal_transition',
        'An upcoming event is cancelled, not archived.',
      );
    }

    const from = existing.status as 'published' | 'cancelled';
    return this.moveStatus(
      userId,
      existing,
      { status: 'archived', archivedFromStatus: from },
      EVENT_AUDIT_ACTIONS.archive,
    );
  }

  /** Return an archived event to the status it was archived from. */
  async restore(userId: string, eventId: string): Promise<EventRow> {
    const existing = await this.access.loadEditable(userId, eventId);
    const to = existing.archivedFromStatus;
    if (existing.status !== 'archived' || to === null) {
      throw new EventRejectedError('illegal_transition', 'Only an archived event can be restored.');
    }
    assertTransition(existing.status, to);
    return this.moveStatus(
      userId,
      existing,
      { status: to, archivedFromStatus: null },
      EVENT_AUDIT_ACTIONS.restore,
    );
  }

  /** Remove a draft for real (PDD §8.1, "delete ▶ removed"). A published event is cancelled instead. */
  async delete(userId: string, eventId: string): Promise<void> {
    const existing = await this.access.loadEditable(userId, eventId);
    // TASK-171 · `EVT-14`: a co-host edits, but a draft is the creator's to throw away.
    if (await this.access.editsOnlyAsCohost(userId, existing)) {
      throw new EventRejectedError('not_permitted', 'Only the creator can delete this draft.');
    }
    if (existing.status !== 'draft') {
      throw new EventRejectedError(
        'illegal_transition',
        'Only a draft can be deleted. Cancel a published event instead.',
      );
    }
    await this.dataSource.transaction(async (manager) => {
      await this.record(manager, userId, EVENT_AUDIT_ACTIONS.delete, null, existing);
      await this.store.delete(eventId, manager);
      // P49: a draft's series holds nothing else — it is published with its first occurrence.
      if (existing.seriesId !== null) await this.seriesStore.delete(existing.seriesId, manager);
    });
  }

  /*
   * --------------------------------------------------------------------- copy
   */

  /**
   * A new draft from an existing event (feature map §11, "copy").
   *
   * Kind, format, price, venue, place, category, currency, themes and hosts are
   * copied. **Participants and the date are not**: a copy is a new occasion, and
   * inviting last month's list to it again is a decision the organizer makes by
   * adding them. The source must be visible to the copier; the kind's capability
   * is the route's `@Requires`, and the format and price are re-checked here,
   * because the copier's plan is not the source organizer's.
   */
  async copy(actor: EventActor, eventId: string, type: EventType): Promise<EventRow> {
    const source = await this.access.loadVisible(actor.userId, eventId);
    if (source.type !== type) {
      throw new EventRejectedError('invalid', `This is a ${source.type} event, not a ${type} one.`);
    }
    const [themes, quantities, hosts, topics] = await Promise.all([
      this.store.themesFor(eventId),
      this.store.themeQuantitiesFor(eventId),
      this.store.hostsFor(eventId),
      this.topics.assignedTo('event', eventId),
    ]);

    const copied = await this.create(actor, {
      type: source.type,
      // P100b: a network event copies into the same network and groups, re-checked as a create.
      ...(isNetworkEvent(source)
        ? { networkId: source.networkId, networkGroupIds: source.networkGroupIds }
        : source.groupId === null
          ? {}
          : { groupId: source.groupId }),
      ...(source.title === null ? {} : { title: source.title }),
      ...(source.description === null ? {} : { description: source.description }),
      ...(source.durationMin === null ? {} : { durationMin: source.durationMin }),
      ...(source.timezone === null ? {} : { timezone: source.timezone }),
      format: source.format,
      onlineLinkHidden: source.onlineLinkHidden,
      isPaid: source.isPaid,
      ...(source.venueBusinessId === null ? {} : { venueBusinessId: source.venueBusinessId }),
      ...(source.locationId === null ? {} : { locationId: source.locationId }),
      ...(source.address === null ? {} : { address: source.address }),
      ...(source.directions === null ? {} : { directions: source.directions }),
      ...(source.categoryId === null ? {} : { categoryId: source.categoryId }),
      currency: source.currency,
      themeProductIds: themes,
      themeQuantities: themes.map((productId) => ({
        productId,
        quantity: quantities.get(productId) ?? 1,
      })),
      topicIds: topics.map((topic) => topic.id),
      hosts: hosts.map((host) =>
        host.userId === null
          ? { name: host.name, role: host.role }
          : { userId: host.userId, name: host.name, role: host.role },
      ),
    });

    await this.audit.record({
      actorId: actor.userId,
      action: EVENT_AUDIT_ACTIONS.copy,
      entityType: EVENT_ENTITY_TYPES.event,
      entityId: copied.id,
      before: { copiedFrom: eventId },
      after: { eventId: copied.id },
    });
    return copied;
  }

  /*
   * -------------------------------------------------------------------- reads
   */

  async themesOf(eventId: string): Promise<string[]> {
    return this.store.themesFor(eventId);
  }

  async hostsOf(eventId: string): Promise<Awaited<ReturnType<EventStore['hostsFor']>>> {
    return this.store.hostsFor(eventId);
  }

  async topicIdsOf(eventId: string): Promise<string[]> {
    return (await this.topics.assignedTo('event', eventId)).map((topic) => topic.id);
  }

  /*
   * ----------------------------------------------------------------- internal
   */

  private async moveStatus(
    userId: string,
    existing: EventRow,
    patch: Partial<EventRow>,
    action: string,
  ): Promise<EventRow> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.update(existing.id, patch, manager);
      if (row === undefined) throw new EventRejectedError('not_found', 'No such event.');
      await this.record(manager, userId, action, row, existing);
      return row;
    });
    await this.events.updated({
      eventId: existing.id,
      actorId: userId,
      groupId: saved.groupId,
      change: 'status',
    });
    return saved;
  }

  /** `EVT-2`: the group must be live, and the caller must be allowed to publish in it. */
  private async assertGroupPublishable(userId: string, groupId: string): Promise<void> {
    const group = await this.groups.contextFor(groupId);
    if (group === undefined || group.status !== 'approved') {
      throw new EventRejectedError('group_unavailable', 'That group is not accepting events.');
    }
    if (!(await this.rbac.can(userId, GROUP_CREATE_PERMISSION, groupId))) {
      throw new EventRejectedError(
        'not_permitted',
        'Publishing an event in this group needs an organizer role there.',
      );
    }
  }

  private async assertText(
    text: { readonly title?: string | undefined; readonly description?: string | undefined },
    context: ConfigContext,
  ): Promise<void> {
    const [maxTitle, maxDescription] = await Promise.all([
      this.config.get('event.title_max_length', context),
      this.config.get('event.description_max_length', context),
    ]);
    if (
      text.title !== undefined &&
      (text.title.trim().length === 0 || text.title.length > maxTitle)
    ) {
      throw new EventRejectedError(
        'invalid',
        `A title must be between 1 and ${maxTitle} characters.`,
        {
          field: 'title',
        },
      );
    }
    if (text.description !== undefined && text.description.length > maxDescription) {
      throw new EventRejectedError(
        'invalid',
        `A description may be at most ${maxDescription} characters.`,
        { field: 'description' },
      );
    }
  }

  private async assertSchedule(
    startsAt: Date | null,
    durationMin: number | null,
    timezone: string | null,
    context: ConfigContext,
  ): Promise<void> {
    if (timezone !== null && !isTimeZone(timezone)) {
      throw new EventRejectedError('invalid', `${timezone} is not a time zone.`, {
        field: 'timezone',
      });
    }
    const [maxDuration, maxAdvanceDays] = await Promise.all([
      this.config.get('event.max_duration_minutes', context),
      this.config.get('event.max_advance_days', context),
    ]);
    if (durationMin !== null && (durationMin <= 0 || durationMin > maxDuration)) {
      throw new EventRejectedError(
        'invalid',
        `A duration must be between 1 and ${maxDuration} minutes.`,
        { field: 'durationMin' },
      );
    }
    if (startsAt !== null && startsAt.getTime() > Date.now() + maxAdvanceDays * MS_PER_DAY) {
      throw new EventRejectedError(
        'invalid',
        `An event may be scheduled at most ${maxAdvanceDays} days ahead.`,
        { field: 'startsAt' },
      );
    }
  }

  private async assertLeadTime(startsAt: Date | null, context: ConfigContext): Promise<void> {
    if (startsAt === null) return;
    const lead = await this.config.get('event.min_lead_minutes', context);
    if (startsAt.getTime() < Date.now() + lead * MS_PER_MINUTE) {
      throw new EventRejectedError(
        'invalid',
        lead === 0
          ? 'An event cannot be published to start in the past.'
          : `An event must start at least ${lead} minutes after it is published.`,
        { field: 'startsAt' },
      );
    }
  }

  /**
   * P44 · `EVT-4`. Choosing a venue is what later books it, so the organizer's
   * `venue.book` is asked here, against the venue's own categories.
   */
  private async assertMayBookVenue(actor: EventActor, businessId: string): Promise<void> {
    await this.capabilities.assertVenueBooking(
      actor.entitlement,
      await this.venues.categoryIdsOf(businessId),
    );
  }

  private async assertVenue(businessId: string): Promise<void> {
    if (!(await this.venues.isEligibleVenue(businessId))) {
      throw new EventRejectedError('invalid', 'That business is not a bookable venue.', {
        field: 'venueBusinessId',
      });
    }
  }

  /**
   * `EVT-5`: each theme is a live product, and there are at most
   * `event.max_theme_products` of them.
   *
   * A product that is not public is refused rather than dropped: an organizer
   * who picked it needs to know it is gone, and a Theme silently one shorter
   * would be an invitation that omits the thing it was about.
   */
  private async assertThemes(productIds: readonly string[], context: ConfigContext): Promise<void> {
    const max = await this.config.get('event.max_theme_products', context);
    const distinct = new Set(productIds);
    if (distinct.size !== productIds.length) {
      throw new EventRejectedError('invalid', 'A product is in the Theme twice.', {
        field: 'themeProductIds',
      });
    }
    if (productIds.length > max) {
      throw new EventRejectedError(
        'too_many',
        `An event may carry at most ${max} Theme products.`,
        {
          field: 'themeProductIds',
          max,
        },
      );
    }
    await Promise.all(
      productIds.map(async (productId) => {
        try {
          await this.products.getPublic(productId);
        } catch (error) {
          if (error instanceof ProductRejectedError) {
            throw new EventRejectedError('invalid', 'A Theme product is no longer available.', {
              field: 'themeProductIds',
              productId,
            });
          }
          throw error;
        }
      }),
    );
  }

  /**
   * TASK-240 (PRD §12 q1347, owner 2026-11-21): a Meetup or Date Event is about
   * its products, so it is not published (Send) with fewer than
   * `event.min_theme_products` of them. Saving a draft never asks.
   */
  private async assertMinimumThemes(event: EventRow, context: ConfigContext): Promise<void> {
    if (!isCostShareEventType(event.type)) return;
    const min = await this.config.get('event.min_theme_products', context);
    if (min === 0) return;
    const themes = await this.themesOf(event.id);
    if (themes.length < min) {
      throw new EventRejectedError(
        'invalid',
        min === 1
          ? 'Add at least one Theme product before sending.'
          : `Add at least ${min} Theme products before sending.`,
        { field: 'themeProductIds', min },
      );
    }
  }

  /** Where a host's permission is asked: the event's group, or its network and groups (P100b). */
  private hostScopeOf(event: EventRow): HostScope {
    return isNetworkEvent(event)
      ? { groupId: event.groupId, placement: this.networkRules.placementOf(event) }
      : { groupId: event.groupId, placement: null };
  }

  /**
   * Feature map §11: hosts and speakers within their limits, hosts with
   * permission at a group — or, for a network event, at the network or one of
   * its groups (P100b, PRD §12 q915).
   */
  private async assertHosts(
    hosts: readonly EventHostWrite[],
    scope: HostScope,
    context: ConfigContext,
  ): Promise<void> {
    const { groupId, placement } = scope;
    const [maxHosts, maxSpeakers] = await Promise.all([
      this.config.get('event.max_hosts', context),
      this.config.get('event.max_speakers', context),
    ]);
    const hostRows = hosts.filter((host) => host.role === 'host');
    const speakerRows = hosts.filter((host) => host.role === 'speaker');
    if (hostRows.length > maxHosts) {
      throw new EventRejectedError('too_many', `An event may name at most ${maxHosts} hosts.`, {
        field: 'hosts',
      });
    }
    if (speakerRows.length > maxSpeakers) {
      throw new EventRejectedError(
        'too_many',
        `An event may name at most ${maxSpeakers} speakers.`,
        {
          field: 'hosts',
        },
      );
    }
    if (groupId === null && placement === null) return;

    for (const host of hostRows) {
      // At most `event.max_hosts`, and the first refusal is the one reported.
      // oxlint-disable-next-line no-await-in-loop
      const held = host.userId === undefined || (await this.mayHost(host.userId, scope));
      if (!held) {
        throw new EventRejectedError(
          'not_permitted',
          placement === null
            ? `${host.name} does not hold the Event Host role in this group.`
            : `${host.name} does not hold the Event Host role in this network or its groups.`,
          { field: 'hosts', userId: host.userId },
        );
      }
    }
  }

  /** One host's permission, at the group or across the network event's placement. */
  private async mayHost(userId: string, scope: HostScope): Promise<boolean> {
    if (scope.placement !== null) return this.networkRules.mayHost(userId, scope.placement);
    return scope.groupId !== null && this.rbac.can(userId, GROUP_HOST_PERMISSION, scope.groupId);
  }

  /**
   * `events.new_event` to the group's active members, in batches — or, for a
   * network event, to the active members of its groups, each once, under the
   * network's name (P100b). Never fails a publish.
   */
  private async announce(event: EventRow): Promise<void> {
    if (event.groupId === null) return;
    try {
      const audience = await this.announcementAudience(event, event.groupId);
      if (audience === null) return;
      const recipients = audience.memberIds.filter((id) => id !== event.organizerUserId);
      for (let start = 0; start < recipients.length; start += ANNOUNCE_BATCH) {
        const batch = recipients.slice(start, start + ANNOUNCE_BATCH);
        // oxlint-disable-next-line no-await-in-loop -- each call only enqueues; ordered batches keep the key stable
        await this.notifications.trigger({
          templateKey: 'events.new_event',
          recipients: batch.map((userId) => ({ userId })),
          variables: {
            groupName: audience.name,
            eventTitle: event.title ?? '',
            startsAt: event.startsAt?.toISOString() ?? '',
            eventUrl: `/events/${event.id}`,
          },
          idempotencyKey: `event:${event.id}:announce:${start}`,
        });
      }
    } catch (error) {
      // The event is published; a lost announcement is found on the group page.
      this.logger.warn(
        `could not announce event ${event.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** The name an announcement goes out under and who hears it; `null` when the owner is gone. */
  private async announcementAudience(
    event: EventRow,
    groupId: string,
  ): Promise<{ readonly name: string; readonly memberIds: readonly string[] } | null> {
    if (isNetworkEvent(event)) return this.networkRules.announcementFor(event);
    const [group, memberIds] = await Promise.all([
      this.groups.contextFor(groupId),
      this.groups.activeMemberIds(groupId),
    ]);
    return group === undefined ? null : { name: group.name, memberIds };
  }

  private async record(
    manager: EntityManager,
    actorId: string,
    action: string,
    after: EventRow | null,
    before: EventRow | null,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: EVENT_ENTITY_TYPES.event,
        entityId: (after ?? before)?.id ?? '',
        before: before === null ? null : projectForAudit(before),
        after: after === null ? null : projectForAudit(after),
      },
      manager,
    );
  }

  /** The event's country, so a rule can differ by region. Fails soft to the global scope. */
  /**
   * P88c. Whether this create is an official event's — refusing the wrong door
   * either way: an official event from anywhere but the staff console (a
   * consumer create, a copy, a template), or the console creating anything
   * else. The console's route already asked the permission; this asks again,
   * because the service is the last place an `actor.staff` can be checked.
   */
  private async assertOfficialCreate(actor: EventActor, input: CreateEventInput): Promise<boolean> {
    const official = input.type === OFFICIAL_EVENT_TYPE;
    if (official !== (actor.staff === true)) throw wrongDoor(official);
    if (!official) return false;
    await this.official.assertStaff(actor.userId);
    this.official.assertShape(input);
    return true;
  }

  private async configContext(locationId: string | null): Promise<ConfigContext> {
    if (locationId === null) return {};
    try {
      const ancestors = await this.locations.ancestors(locationId);
      const country = ancestors.find((node) => node.kind === 'country');
      return country?.code == null ? {} : { region: country.code };
    } catch {
      return {};
    }
  }

  /** The nearest place's currency, falling back to the platform default rather than failing. */
  /**
   * P69 · *Suggest a Date*. The participant a match draft seeds, or `null` for
   * any other draft.
   *
   * `date_event.require_match` is asked again here, before the transaction:
   * the draft named an active match when it was made, and a match can expire
   * or be unmatched before the form is submitted. A refusal is the add path's
   * own 403 (`invitee_not_eligible`), so the client handles one shape. The
   * daily invite throttle is not consumed — a match is not a cold invitation
   * (PRD §12 q402).
   */
  private async matchParticipant(
    actor: EventActor,
    draft: {
      readonly matchId?: string | null | undefined;
      readonly inviteeUserId?: string | null | undefined;
    },
  ): Promise<{ userId: string; name: string } | null> {
    const inviteeUserId = draft.inviteeUserId ?? null;
    if ((draft.matchId ?? null) === null || inviteeUserId === null) return null;

    const eligibility = await this.matches.decide({
      organizerUserId: actor.userId,
      inviteeUserId,
    });
    if (!eligibility.allowed) {
      throw new EventRejectedError(
        'invitee_not_eligible',
        DATE_EVENT_INVITEE_REFUSAL_MESSAGES[eligibility.reason],
        { refusal: eligibility.reason },
      );
    }

    let name: string | undefined;
    try {
      name = (await this.names.displayNamesOf([inviteeUserId])).get(inviteeUserId);
    } catch (error) {
      this.logger.warn(
        `could not name a suggested date's invitee: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    return { userId: inviteeUserId, name: name ?? MATCH_PARTICIPANT_FALLBACK_NAME };
  }

  private async currencyFor(locationId: string | null): Promise<string> {
    if (locationId === null) return FALLBACK_CURRENCY;
    try {
      const ancestors = await this.locations.ancestors(locationId);
      const places = await Promise.all(
        ancestors.toReversed().map(async (node) => this.locations.get(node.id)),
      );
      return places.find((place) => place.currency != null)?.currency ?? FALLBACK_CURRENCY;
    } catch {
      return FALLBACK_CURRENCY;
    }
  }
}

/*
 * ---------------------------------------------------------------- pure helpers
 */

function parseStart(value: string | undefined): Date | null {
  if (value === undefined) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new EventRejectedError('invalid', 'The start is not a date.', { field: 'startsAt' });
  }
  return parsed;
}

/** Whether `Intl` knows this zone. Parsed rather than matched, so an alias is accepted. */
export function isTimeZone(value: string): boolean {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

function assertTransition(from: EventStatus, to: EventStatus): void {
  if (!canTransitionEventStatus(from, to)) {
    throw new EventRejectedError('illegal_transition', `A ${from} event cannot become ${to}.`, {
      from,
      to,
    });
  }
}

/** Rule 3: what a published event must have. The database checks the same four. */
export function assertComplete(
  event: Pick<EventRow, 'title' | 'startsAt' | 'durationMin' | 'timezone'>,
): void {
  const missing = [
    event.title === null || event.title.trim().length === 0 ? 'title' : null,
    event.startsAt === null ? 'startsAt' : null,
    event.durationMin === null ? 'durationMin' : null,
    event.timezone === null ? 'timezone' : null,
  ].filter((field): field is string => field !== null);

  if (missing.length > 0) {
    throw new EventRejectedError(
      'incomplete',
      'An event needs a title, a start, a duration and a time zone.',
      {
        missing,
      },
    );
  }
}

/** Whether an event has ended at `now`. An event with no start has not. */
export function hasEnded(event: Pick<EventRow, 'startsAt' | 'durationMin'>, now: Date): boolean {
  if (event.startsAt === null) return false;
  return event.startsAt.getTime() + (event.durationMin ?? 0) * MS_PER_MINUTE < now.getTime();
}

function toNewHost(host: EventHostWrite): {
  userId: string | null;
  name: string;
  role: EventHostWrite['role'];
} {
  return { userId: host.userId ?? null, name: host.name, role: host.role };
}

/**
 * TASK-230: the quantities a write names, refused when one names a product
 * that is not in the Theme being written. `undefined` when none were sent.
 */
function quantitiesOf(
  themeIds: readonly string[],
  quantities: readonly ThemeQuantity[] | undefined,
): ReadonlyMap<string, number> | undefined {
  if (quantities === undefined) return undefined;
  const inTheme = new Set(themeIds);
  for (const item of quantities) {
    if (!inTheme.has(item.productId)) {
      throw new EventRejectedError('invalid', 'That product is not in this event’s Theme.');
    }
  }
  return new Map(quantities.map((item) => [item.productId, item.quantity]));
}

function changeKindOf(patch: UpdateEventInput): EventChangeKind {
  if (
    patch.startsAt !== undefined ||
    patch.durationMin !== undefined ||
    patch.timezone !== undefined
  ) {
    return 'schedule';
  }
  if (patch.themeProductIds !== undefined || patch.themeQuantities !== undefined) return 'themes';
  if (patch.hosts !== undefined) return 'hosts';
  return 'details';
}

/** What an edit records: the fields an attendee would notice, not every column. */
function projectForAudit(row: EventRow): Record<string, unknown> {
  return {
    type: row.type,
    status: row.status,
    groupId: row.groupId,
    title: row.title,
    startsAt: row.startsAt?.toISOString() ?? null,
    durationMin: row.durationMin,
    timezone: row.timezone,
    format: row.format,
    onlineProvider: row.onlineProvider,
    onlineLinkHidden: row.onlineLinkHidden,
    isPaid: row.isPaid,
    venueBusinessId: row.venueBusinessId,
    locationId: row.locationId,
    seriesId: row.seriesId,
    cancelReason: row.cancelReason,
  };
}

/**
 * P88c. What an official event's flags are asked for: the event's own country
 * (its location's), never the staff member's — a Community Manager in one
 * market may run an event in another.
 */
function officialFlagContext(userId: string, context: ConfigContext): FlagContext {
  return context.region === undefined ? { userId } : { userId, country: context.region };
}

/** P88c. The refusal for an official event through a member's door, or the reverse. */
function wrongDoor(official: boolean): EventRejectedError {
  return official
    ? new EventRejectedError(
        'not_permitted',
        'An official community event is created and published from the community console.',
      )
    : new EventRejectedError('invalid', 'The community console runs official events only.');
}
