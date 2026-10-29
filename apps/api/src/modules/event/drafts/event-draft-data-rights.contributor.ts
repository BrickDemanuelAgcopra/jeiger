/**
 * What `modules/event` erases and exports for one person (`AUTH-6`).
 *
 * Opened by P23 for `event_drafts` and widened by P43 to the whole aggregate. It
 * keeps its file and class name because `api-worker.module.ts` and the tests
 * reach it by them; it registers once, under `event`.
 *
 * ## Five tables, four honest answers
 *
 * - **`event_drafts` are deleted.** A draft is intent, recorded: which product a
 *   named person was thinking of running an event from. Converted drafts too —
 *   the provenance they carry is duplicated on `events.created_from_product_id`.
 * - **`event_participants` and `event_hosts` naming the person are deleted.** A
 *   participant row is somebody's name and contact on somebody else's list; a
 *   host row is a person's name on a page. Neither is the event's to keep.
 * - **Events the person organized are released, not deleted** — the P42 posture
 *   for groups, for the same reason: other people are on the list. Each one's
 *   `organizer_user_id` and `created_by` are nulled; a **draft** is deleted (it
 *   was only ever the organizer's); a **published event that has not ended** is
 *   cancelled with a fixed reason, because an event with no organizer nobody can
 *   run is an event people would turn up to. Ended, cancelled and archived events
 *   stay as the record they are. Released rows are reported under `retained`.
 * - **`event_templates` are deleted** (P87b). A blueprint is wholly one
 *   person's — unlike an event, nobody else is on it — so there is nothing to
 *   release and nobody to leave stranded. Its versions and its record of which
 *   events it produced go with it by `ON DELETE CASCADE`; the **events** it
 *   produced do not, because they are ordinary events and are handled above.
 *
 * ## Why this module has to be in `api-worker.module.ts`
 *
 * CLAUDE.md: "a module absent from `api-worker.module.ts` is a module whose rows
 * survive an erasure, silently".
 */

/* oxlint-disable no-await-in-loop -- the erasure loops run inside one transaction
   manager, which is one connection; issuing its statements concurrently would
   interleave them on it. They are also small: one person's own events. */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { EventCohostStore } from '../cohosts/event-cohost.store.js';
import { EventStore } from '../event.store.js';
import { EventTemplateStore } from '../templates/event-template.store.js';
import { EventDraftStore } from './event-draft.store.js';

/** One pre-filled draft, as an export renders it. */
export interface EventDraftExport {
  readonly id: string;
  readonly type: string;
  /** Null on a Suggest a Date draft (P69). */
  readonly fromProductId: string | null;
  /** P69. The match a Suggest a Date draft was for. */
  readonly matchId: string | null;
  readonly themeProductIds: string[];
  readonly venueBusinessId: string | null;
  readonly createdAt: string;
  readonly convertedEventId: string | null;
}

/** One event the person organized, as an export renders it. */
export interface OrganizedEventExport {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly title: string | null;
  readonly startsAt: string | null;
  readonly createdAt: string;
}

/** One place the person is on somebody's participant list. */
export interface ParticipationExport {
  readonly eventId: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt: string;
}

/** One blueprint the person keeps, as an export renders it (P87b). */
export interface EventTemplateExport {
  readonly id: string;
  readonly name: string;
  readonly producesType: string;
  readonly version: number;
  readonly createdAt: string;
}

/** TASK-171 · `EVT-14`: an event this account co-hosts, or was asked to. */
export interface CohostingExport {
  readonly eventId: string;
  readonly status: string;
  readonly invitedAt: string;
  readonly answeredAt: string | null;
}

export interface EventExportSection {
  readonly cohostings: CohostingExport[];
  readonly eventDrafts: EventDraftExport[];
  readonly eventTemplates: EventTemplateExport[];
  readonly organizedEvents: OrganizedEventExport[];
  readonly participations: ParticipationExport[];
}

/** What an erased organizer's upcoming event is cancelled with. Shown to attendees. */
export const ERASURE_CANCEL_REASON = 'The organizer’s account was closed.';

const MS_PER_MINUTE = 60_000;

/** P87b. Comfortably above `event.max_templates`' ceiling, so an export is whole. */
const EXPORT_TEMPLATE_LIMIT = 1_000;

@Injectable()
export class EventDraftDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly store: EventDraftStore,
    private readonly registry: DataRightsRegistry,
    private readonly events: EventStore,
    private readonly templates: EventTemplateStore,
    private readonly cohosts: EventCohostStore,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'event',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  /** Idempotent by construction: a second run finds nothing left and reports zero. */
  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const drafts = await this.store.deleteForUser(userId, manager);
      const participations = await this.events.deleteParticipationsFor(userId, manager);
      const hostings = await this.events.deleteHostingsFor(userId, manager);
      // TASK-171: their co-host rows go; the rows they invited stop naming them.
      const cohostings = await this.cohosts.eraseUser(userId, manager);
      // P87b. Cascades to `event_template_versions` and `_applications`.
      const templates = await this.templates.deleteForOwner(userId, manager);

      const organized = await this.events.organizedBy(userId, manager);
      const now = Date.now();
      let deletedDrafts = 0;
      let released = 0;

      for (const event of organized) {
        if (event.status === 'draft') {
          await this.events.delete(event.id, manager);
          deletedDrafts += 1;
          continue;
        }

        const upcoming =
          event.status === 'published' &&
          event.startsAt !== null &&
          event.startsAt.getTime() + (event.durationMin ?? 0) * MS_PER_MINUTE >= now;

        await this.events.update(
          event.id,
          {
            organizerUserId: null,
            createdBy: null,
            ...(upcoming
              ? {
                  status: 'cancelled',
                  cancelledAt: new Date(now),
                  cancelledBy: null,
                  cancelReason: ERASURE_CANCEL_REASON,
                }
              : {}),
          },
          manager,
        );
        released += 1;
      }

      return {
        removed: {
          event_drafts: drafts,
          event_participants: participations,
          event_hosts: hostings,
          event_cohosts: cohostings,
          event_templates: templates,
          events: deletedDrafts,
        },
        retained: { events: released },
      };
    });
  }

  private async exportFor(userId: string): Promise<EventExportSection> {
    const [drafts, organized, participations, templates, cohostings] = await Promise.all([
      this.store.allForUser(userId),
      this.events.organizedBy(userId),
      this.events.participationsOf(userId),
      this.templates.listFor(userId, { limit: EXPORT_TEMPLATE_LIMIT, offset: 0 }),
      this.cohosts.forUser(userId),
    ]);

    return {
      cohostings: cohostings.map((row) => ({
        eventId: row.eventId,
        status: row.status,
        invitedAt: row.invitedAt.toISOString(),
        answeredAt: row.answeredAt?.toISOString() ?? null,
      })),
      eventTemplates: templates.rows.map((row) => ({
        id: row.id,
        name: row.name,
        producesType: row.producesType,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
      })),
      eventDrafts: drafts.map((row) => ({
        id: row.id,
        type: row.type,
        fromProductId: row.fromProductId,
        matchId: row.matchId,
        themeProductIds: row.themeProductIds,
        venueBusinessId: row.venueBusinessId,
        createdAt: row.createdAt.toISOString(),
        convertedEventId: row.convertedEventId,
      })),
      organizedEvents: organized.map((row) => ({
        id: row.id,
        type: row.type,
        status: row.status,
        title: row.title,
        startsAt: row.startsAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      // Name and status only. The person's own contact is not exported back from
      // somebody else's list: they already have it, and the organizer's copy is
      // the organizer's record.
      participations: participations.map((row) => ({
        eventId: row.eventId,
        name: row.name,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
