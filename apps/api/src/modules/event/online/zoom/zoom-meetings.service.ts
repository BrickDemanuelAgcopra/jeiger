/**
 * Zoom meetings for online and hybrid events (`EVT-8`; feature map §11 "Zoom
 * integration"; Super Admin "Zoom OAuth").
 *
 * ## Created in the organizer's own Zoom account
 *
 * `POST /events/:id/online/zoom` creates a scheduled meeting through the
 * organizer's connected Zoom account (`IntegrationConnections`, user-level OAuth),
 * so the organizer is the meeting's host and its settings are theirs (q276).
 * The meeting's join link and passcode become the event's `online_url` and
 * `online_password`, through the same whitelist every link passes, and the
 * meeting id is kept with its owner so it can be moved and removed later.
 *
 * Zoom's "Create a meeting" (`POST /users/me/meetings`) takes `type: 2`
 * (scheduled), a local `start_time` with a `timezone`, and `duration` in minutes,
 * and answers `id`, `join_url` and `password`; "Update a meeting"
 * (`PATCH /meetings/{meetingId}`) and "Delete a meeting" answer 204.
 *
 * ## Kept in step, best effort
 *
 * `ZoomMeetingListener` moves the meeting when the event's schedule or title
 * changes and deletes it when the event is cancelled. A failure there is logged
 * and never fails the edit that caused it: the event is JEIGER's truth, the
 * meeting a convenience in somebody else's system.
 *
 * ## Gated like an edit
 *
 * The route carries no `@Requires()` and is waived `universal`, as `PATCH
 * /events/:id` is: adding a link to an event you run is editing it. The event's
 * own format capability (`event.online` / `event.hybrid`) is asked again here,
 * because a lapsed plan must not keep creating meetings.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Temporal } from 'temporal-polyfill';
import { DataSource } from 'typeorm';

import { AuditService } from '../../../config/audit.service.js';
import { EventAccess } from '../../access/event-access.service.js';
import type { EventRow } from '../../entities/event.entity.js';
import { EventRejectedError } from '../../event-errors.js';
import { EVENT_AUDIT_ACTIONS, EVENT_ENTITY_TYPES } from '../../event.constants.js';
import { EventEvents } from '../../event.events.js';
import { EventStore } from '../../event.store.js';
import { EventCapabilities } from '../../gating/event-capabilities.service.js';
import {
  IntegrationConnections,
  IntegrationUnavailableError,
} from '../../integrations/integration-connections.service.js';
import { IntegrationHttp, IntegrationHttpError } from '../../integrations/integration-http.js';
import { EventConfigContext } from '../../lifecycle/event-config-context.js';
import type { EventActor } from '../../lifecycle/event.service.js';
import { EventOnlineRules } from '../event-online-rules.js';

/** Zoom's `type` for a meeting with a fixed time. */
const ZOOM_SCHEDULED_MEETING = 2;
/** Zoom's own limit on a meeting topic. */
const ZOOM_TOPIC_MAX = 200;

interface ZoomMeeting {
  readonly id: number | string;
  readonly join_url: string;
  readonly password?: string;
}

/** `2026-10-31T19:00:00` — the wall-clock start Zoom reads together with `timezone`. */
export function zoomLocalStart(startsAt: Date, timezone: string): string {
  return Temporal.Instant.fromEpochMilliseconds(startsAt.getTime())
    .toZonedDateTimeISO(timezone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'second' });
}

/** What Zoom is told about an event: its topic and schedule. */
export function zoomMeetingBody(event: EventRow): Record<string, unknown> {
  return {
    topic: (event.title ?? 'JEIGER event').slice(0, ZOOM_TOPIC_MAX),
    type: ZOOM_SCHEDULED_MEETING,
    ...(event.startsAt === null || event.timezone === null
      ? {}
      : { start_time: zoomLocalStart(event.startsAt, event.timezone), timezone: event.timezone }),
    ...(event.durationMin === null ? {} : { duration: event.durationMin }),
  };
}

@Injectable()
export class ZoomMeetings {
  private readonly logger = new Logger(ZoomMeetings.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
    private readonly store: EventStore,
    private readonly capabilities: EventCapabilities,
    private readonly connections: IntegrationConnections,
    private readonly http: IntegrationHttp,
    private readonly rules: EventOnlineRules,
    private readonly contexts: EventConfigContext,
    private readonly audit: AuditService,
    private readonly events: EventEvents,
  ) {}

  /** Create the meeting and put its link on the event. */
  async create(actor: EventActor, eventId: string): Promise<EventRow> {
    const event = await this.access.loadEditable(actor.userId, eventId);
    if (event.format === 'in_person') {
      throw new EventRejectedError('invalid', 'An in-person event has no meeting.', {
        field: 'format',
      });
    }
    if (event.status !== 'draft' && event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event gets no meeting.`,
      );
    }
    if (event.onlineMeetingId !== null) {
      throw new EventRejectedError('illegal_transition', 'This event already has a Zoom meeting.');
    }
    if (event.startsAt === null || event.durationMin === null || event.timezone === null) {
      throw new EventRejectedError(
        'incomplete',
        'A meeting needs the start, duration and time zone.',
        {
          missing: ['startsAt', 'durationMin', 'timezone'].filter(
            (field) => event[field as 'startsAt' | 'durationMin' | 'timezone'] === null,
          ),
        },
      );
    }
    await this.capabilities.assertAttributes(actor.entitlement, {
      format: event.format,
      isPaid: event.isPaid,
    });

    const { token, provider } = await this.tokenFor(actor.userId);
    let meeting: ZoomMeeting;
    try {
      meeting = (await this.http.api(
        provider,
        token,
        'POST',
        '/users/me/meetings',
        'zoom create meeting',
        zoomMeetingBody(event),
      )) as ZoomMeeting;
    } catch (error) {
      throw await this.providerFailure(actor.userId, error);
    }
    if (typeof meeting?.join_url !== 'string' || meeting.id === undefined) {
      throw new EventRejectedError('provider_failed', 'Zoom did not return a meeting.');
    }

    const password =
      typeof meeting.password === 'string' && meeting.password.length > 0 ? meeting.password : null;
    const { onlineProvider } = await this.rules.check(
      {
        format: event.format,
        onlineUrl: meeting.join_url,
        onlinePassword: password,
        onlineInstructions: event.onlineInstructions,
      },
      await this.contexts.forLocation(event.locationId),
    );

    const saved = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.update(
        eventId,
        {
          onlineUrl: meeting.join_url,
          onlinePassword: password,
          onlineProvider,
          onlineMeetingId: String(meeting.id),
          onlineMeetingOwnerId: actor.userId,
        },
        manager,
      );
      if (row === undefined) throw new EventRejectedError('not_found', 'No such event.');
      await this.audit.record(
        {
          actorId: actor.userId,
          action: EVENT_AUDIT_ACTIONS.meetingCreate,
          entityType: EVENT_ENTITY_TYPES.event,
          entityId: eventId,
          before: null,
          // Never the link or the passcode: an audit row is kept for ever.
          after: { provider: onlineProvider, meeting: 'zoom' },
        },
        manager,
      );
      return row;
    });

    if (saved.status === 'published') {
      await this.events.updated({
        eventId,
        actorId: actor.userId,
        groupId: saved.groupId,
        change: 'details',
      });
    }
    return saved;
  }

  /** Move the meeting to the event's current topic and schedule. Never throws. */
  async syncSchedule(eventId: string): Promise<boolean> {
    const event = await this.store.findById(eventId);
    if (event?.onlineMeetingId == null || event.onlineMeetingOwnerId === null) return false;
    if (event.status !== 'published' && event.status !== 'draft') return false;
    try {
      const { token, provider } = await this.connections.accessToken(
        event.onlineMeetingOwnerId,
        'zoom',
      );
      await this.http.api(
        provider,
        token,
        'PATCH',
        `/meetings/${encodeURIComponent(event.onlineMeetingId)}`,
        'zoom update meeting',
        zoomMeetingBody(event),
      );
      return true;
    } catch (error) {
      await this.noteBackgroundFailure(event, 'update', error);
      return false;
    }
  }

  /** Delete the meeting of a cancelled event, and forget it. Never throws. */
  async removeFor(eventId: string): Promise<boolean> {
    const event = await this.store.findById(eventId);
    if (event?.onlineMeetingId == null || event.onlineMeetingOwnerId === null) return false;
    if (event.status !== 'cancelled') return false;
    try {
      const { token, provider } = await this.connections.accessToken(
        event.onlineMeetingOwnerId,
        'zoom',
      );
      await this.http.api(
        provider,
        token,
        'DELETE',
        `/meetings/${encodeURIComponent(event.onlineMeetingId)}`,
        'zoom delete meeting',
      );
    } catch (error) {
      // A meeting Zoom no longer has is a meeting that is gone.
      if (!(error instanceof IntegrationHttpError && error.status === 404)) {
        await this.noteBackgroundFailure(event, 'delete', error);
        return false;
      }
    }
    await this.store.update(eventId, { onlineMeetingId: null, onlineMeetingOwnerId: null });
    return true;
  }

  private async tokenFor(userId: string) {
    try {
      return await this.connections.accessToken(userId, 'zoom');
    } catch (error) {
      if (error instanceof IntegrationUnavailableError) {
        throw new EventRejectedError(
          error.why === 'not_available' ? 'integration_unavailable' : 'integration_required',
          error.why === 'not_available'
            ? 'Zoom meetings are not available.'
            : 'Connect your Zoom account first.',
          { provider: 'zoom', action: error.why },
        );
      }
      throw error;
    }
  }

  private async providerFailure(userId: string, error: unknown): Promise<EventRejectedError> {
    if (error instanceof IntegrationHttpError) {
      if (error.status === 401) {
        await this.connections.markRefused(userId, 'zoom', error.status);
        return new EventRejectedError('integration_required', 'Reconnect your Zoom account.', {
          provider: 'zoom',
          action: 'reconnect',
        });
      }
      return new EventRejectedError('provider_failed', 'Zoom could not create the meeting.', {
        provider: 'zoom',
        status: error.status,
      });
    }
    throw error;
  }

  private async noteBackgroundFailure(
    event: EventRow,
    operation: string,
    error: unknown,
  ): Promise<void> {
    if (
      error instanceof IntegrationHttpError &&
      error.status === 401 &&
      event.onlineMeetingOwnerId !== null
    ) {
      await this.connections.markRefused(event.onlineMeetingOwnerId, 'zoom', error.status);
    }
    this.logger.warn(
      `could not ${operation} the Zoom meeting of event ${event.id}: ` +
        (error instanceof Error ? error.message : 'unknown error'),
    );
  }
}
