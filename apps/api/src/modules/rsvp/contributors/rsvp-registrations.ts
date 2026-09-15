/**
 * The RSVP module's registrations into other modules' registries — each a
 * provider that does its work in `onModuleInit` and is injected by nothing.
 *
 * | Registry | Owner | What it answers |
 * |---|---|---|
 * | `DataRightsRegistry` | infra | erase and export an account's RSVPs (`AUTH-6`) |
 * | `ProfileStatRegistry` | profile | `rsvp_count`, the number P16 left to P48 |
 * | `EventAttendanceRegistry` | event | which events an account said Yes or Maybe to, for the calendar |
 * | `GroupSignalRegistry` | group | P50: a group's standing Yes answers, for §10's statistics |
 *
 * **Erasure deletes the person's RSVPs and forgets them as an organizer** who
 * added or removed somebody or set an event's limits; the other attendees' rows
 * stay. `RsvpModule` is in `api-worker.module.ts`, which is what makes the
 * erasure registration reach the sweep.
 *
 * **`rsvp_count` counts standing Yes answers** — events a person said Yes to and
 * was not removed from or cancelled on (q267). "Went" is P86's check-in.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { EventAttendanceRegistry } from '../../event/calendar/event-attendance.registry.js';
import {
  GroupSignalRegistry,
  type GroupSignalContributor,
  type GroupSignals,
} from '../../group/signals/group-signal.registry.js';
import { ProfileStatRegistry } from '../../profile/stats/profile-stat.registry.js';
import { RsvpStore } from '../rsvp.store.js';

export interface RsvpExport {
  readonly eventId: string;
  readonly status: string;
  readonly guests: number;
  readonly answers: readonly { readonly questionId: string; readonly value: string }[];
  readonly respondedAt: string;
}

export interface RsvpExportSection {
  readonly rsvps: RsvpExport[];
}

@Injectable()
export class RsvpDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'rsvp',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const outcome = await this.dataSource.transaction(async (manager) =>
      this.store.erase(userId, manager),
    );
    return { removed: { postgres: outcome.deleted }, retained: { postgres: outcome.forgotten } };
  }

  async exportFor(userId: string): Promise<RsvpExportSection> {
    const rows = await this.store.ofUser(userId);
    return {
      rsvps: rows.map((row) => ({
        eventId: row.eventId,
        status: row.status,
        guests: row.guests,
        answers: row.answers,
        respondedAt: row.respondedAt.toISOString(),
      })),
    };
  }
}

@Injectable()
export class RsvpProfileStatContributor implements OnModuleInit {
  readonly key = 'rsvp_count';

  constructor(
    private readonly registry: ProfileStatRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async valueFor(userId: string): Promise<string | null> {
    return String(await this.store.goingCountOf(userId));
  }
}

@Injectable()
export class RsvpAttendanceContributor implements OnModuleInit {
  readonly name = 'rsvp';

  constructor(
    private readonly registry: EventAttendanceRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async eventIdsFor(userId: string): Promise<readonly string[]> {
    return this.store.attendingEventIds(userId);
  }
}

/** P50 · `GRP-4`. A group's attendance: standing Yes answers across its events. */
@Injectable()
export class RsvpGroupSignalContributor implements GroupSignalContributor, OnModuleInit {
  readonly name = 'rsvp';

  constructor(
    private readonly registry: GroupSignalRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async groupSignals(groupId: string): Promise<Partial<GroupSignals>> {
    return { attendance: await this.store.goingCountForGroup(groupId) };
  }
}
