/**
 * How an event uses its venue — TASK-240 (`EVT-21`, PRD §12 q1347, ADR-179).
 *
 * The organizer picks the venue type the event is held as — one the chosen
 * venue offers, or, with no venue (an address), any active type — and answers
 * that type's event fields: two pickleball courts, doubles, round robin; a
 * banquet layout for eighty. The fields are the registry's data, checked by
 * the same pure function the forms use (`venueDetailsProblems`).
 *
 * **A set-up the venue no longer fits is read as none.** Changing the venue
 * must not need a hook in every path that can change it: the read asks whether
 * the stored type is still among the venue's choices, and a stale one is
 * reported as unanswered (and replaced by the next write). The venue booking
 * request and the event page read through here, so neither shows a stale one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  compactVenueDetails,
  venueDetailsProblems,
  type EventVenueSetup,
  type EventVenueSetupWrite,
  type FieldError,
} from '@jeiger/contracts';

import { VenueOffersService } from '../../business/venue/venue-offers.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { VenueTypeService } from '../../taxonomy/venue-types/venue-type.service.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EventVenueSetupRow } from './event-venue-setup.entity.js';

export class VenueSetupProblemsError extends Error {
  constructor(readonly fieldErrors: FieldError[]) {
    super('The venue details are not valid.');
    this.name = 'VenueSetupProblemsError';
  }
}

@Injectable()
export class EventVenueSetupService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
    private readonly types: VenueTypeService,
    private readonly offers: VenueOffersService,
    private readonly flags: FlagsService,
  ) {}

  /** For anybody who may see the event. */
  async read(viewerId: string | null, eventId: string): Promise<EventVenueSetup> {
    const event = await this.access.loadVisible(viewerId, eventId);
    return this.setupOf(event);
  }

  async setupOf(event: Pick<EventRow, 'id' | 'venueBusinessId'>): Promise<EventVenueSetup> {
    const [row, choices] = await Promise.all([
      this.dataSource.getRepository(EventVenueSetupRow).findOne({ where: { eventId: event.id } }),
      this.choicesFor(event.venueBusinessId),
    ]);
    if (row === null || !choices.some((choice) => choice.id === row.venueTypeId)) {
      return { venueTypeId: null, details: {}, type: null, choices };
    }
    const type = (await this.types.get(row.venueTypeId)) ?? null;
    return { venueTypeId: row.venueTypeId, details: row.details, type, choices };
  }

  /** Set or clear the event's venue type and its answers. */
  async write(
    userId: string,
    eventId: string,
    input: EventVenueSetupWrite,
  ): Promise<EventVenueSetup> {
    if (!(await this.flags.isOn('venue_types'))) {
      throw new EventRejectedError('invalid', 'Venue details are not available yet.');
    }
    const event = await this.access.loadEditable(userId, eventId);
    if (event.status !== 'draft' && event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event cannot be edited. Restore it first.`,
      );
    }
    const repository = this.dataSource.getRepository(EventVenueSetupRow);

    if (input.venueTypeId === null) {
      await repository.delete({ eventId });
      return this.setupOf(event);
    }

    const choices = await this.choicesFor(event.venueBusinessId);
    const type = choices.some((choice) => choice.id === input.venueTypeId)
      ? await this.types.get(input.venueTypeId)
      : undefined;
    if (type === undefined) {
      throw new VenueSetupProblemsError([
        {
          path: 'venueTypeId',
          code: 'not_offered',
          message:
            event.venueBusinessId === null
              ? 'That venue type is not available.'
              : 'The venue does not offer that venue type.',
        },
      ]);
    }
    const problems = venueDetailsProblems(type.eventFields, input.details);
    if (problems.length > 0) {
      throw new VenueSetupProblemsError(
        problems.map((problem) => ({
          path: problem.path,
          code: problem.code,
          message: problem.message,
        })),
      );
    }

    await repository.upsert(
      {
        eventId,
        venueTypeId: type.id,
        details: compactVenueDetails(input.details),
        updatedBy: userId,
      },
      ['eventId'],
    );
    return this.setupOf(event);
  }

  /**
   * TASK-243m: give each of `targetIds` the set-up `sourceId` has (a series'
   * new dates take the date they are copied from). A target that already has
   * one keeps it; a source with none copies nothing.
   */
  async copy(sourceId: string, targetIds: readonly string[]): Promise<void> {
    if (targetIds.length === 0) return;
    await this.dataSource.query(
      `INSERT INTO event_venue_setups (event_id, venue_type_id, details, updated_by)
       SELECT target.id, s.venue_type_id, s.details, s.updated_by
         FROM event_venue_setups s, unnest($2::uuid[]) AS target(id)
        WHERE s.event_id = $1
       ON CONFLICT (event_id) DO NOTHING`,
      [sourceId, [...targetIds]],
    );
  }

  /** The venue's offered types, or every active type when the event has no venue. */
  private async choicesFor(venueBusinessId: string | null): Promise<EventVenueSetup['choices']> {
    if (venueBusinessId !== null) {
      return (await this.offers.summariesFor([venueBusinessId])).get(venueBusinessId) ?? [];
    }
    return (await this.types.listActive()).map((type) => ({
      id: type.id,
      key: type.key,
      kind: type.kind,
      name: type.name,
      unitNoun: type.unitNoun,
      units: 0,
    }));
  }
}
