/**
 * `EVENT_NEGOTIATION`, answered from `EventStore`. See the port for why the
 * module that owns the rows is not the module that decides what goes in them.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { EVENT_PARTICIPANT_STATUSES, type EventParticipantStatus } from '@jeiger/contracts';

import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EventEvents } from '../event.events.js';
import { EventStore } from '../event.store.js';
import type {
  EventNegotiationPort,
  InvitationContact,
  InvitationFacts,
  NegotiationListFilter,
  NegotiationListRow,
  NegotiationPatch,
  NegotiationSnapshot,
} from './event-negotiation.port.js';

@Injectable()
export class EventNegotiationProvider implements EventNegotiationPort {
  constructor(
    private readonly store: EventStore,
    private readonly access: EventAccess,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    private readonly eventEvents: EventEvents,
  ) {}

  async announceScheduleChange(
    eventId: string,
    actorId: string | null,
    options: { readonly reverifyVenue: boolean },
  ): Promise<void> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return;
    await this.eventEvents.updated({
      eventId,
      actorId,
      groupId: row.groupId,
      change: 'schedule',
      ...(options.reverifyVenue ? { reverifyVenue: true } : {}),
    });
  }

  async snapshot(
    eventId: string,
    manager?: EntityManager,
  ): Promise<NegotiationSnapshot | undefined> {
    const row = await this.store.findById(eventId, manager);
    return row === undefined ? undefined : this.build(row, manager);
  }

  async listNegotiations(
    filter: NegotiationListFilter,
  ): Promise<{ items: NegotiationListRow[]; total: number }> {
    const page = await this.store.negotiationPage(filter);
    return {
      items: page.items.map((row) => {
        const counted = page.counts.get(row.id);
        const counts = Object.fromEntries(
          EVENT_PARTICIPANT_STATUSES.map((status) => [status, counted?.get(status) ?? 0]),
        ) as Record<EventParticipantStatus, number>;
        return {
          eventId: row.id,
          title: row.title,
          type: row.type,
          state: row.state,
          organizerUserId: row.organizerUserId,
          startsAt: row.startsAt,
          inviteExpiresAt: row.inviteExpiresAt,
          maxRounds: row.maxRounds,
          counts,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      }),
      total: page.total,
    };
  }

  async lockForNegotiation(
    eventId: string,
    manager: EntityManager,
  ): Promise<NegotiationSnapshot | undefined> {
    const row = await this.store.findForUpdate(eventId, manager);
    return row === undefined ? undefined : this.build(row, manager);
  }

  async applyNegotiation(
    eventId: string,
    patch: NegotiationPatch,
    manager: EntityManager,
  ): Promise<void> {
    const row: Partial<EventRow> = {};
    if (patch.state !== undefined) row.state = patch.state;
    if (patch.startsAt !== undefined) row.startsAt = patch.startsAt;
    if (patch.venueBusinessId !== undefined) row.venueBusinessId = patch.venueBusinessId;
    if (patch.costSchemeId !== undefined) row.costSchemeId = patch.costSchemeId;
    if (patch.estimatedCostMinor !== undefined) {
      // `bigint` comes back from `pg` as a string; it goes in as one too.
      row.estimatedCostMinor =
        patch.estimatedCostMinor === null ? null : String(patch.estimatedCostMinor);
    }
    if (patch.inviteExpiresAt !== undefined) row.inviteExpiresAt = patch.inviteExpiresAt;
    if (patch.maxRounds !== undefined) row.maxRounds = patch.maxRounds;
    if (Object.keys(row).length > 0) await this.store.update(eventId, row, manager);

    for (const participant of patch.participants ?? []) {
      const { id, ...changes } = participant;
      if (Object.keys(changes).length === 0) continue;
      // Sequential in one transaction: the connection serialises them anyway.
      // oxlint-disable-next-line no-await-in-loop
      await this.store.updateParticipant(eventId, id, changes, manager);
    }
  }

  async eventOfParticipant(participantId: string): Promise<string | undefined> {
    return (await this.store.findParticipant(participantId))?.eventId;
  }

  async editableBy(userId: string, eventId: string): Promise<boolean> {
    try {
      await this.access.loadEditable(userId, eventId);
      return true;
    } catch (error) {
      if (error instanceof EventRejectedError) return false;
      throw error;
    }
  }

  async participantByInviteToken(eventId: string, tokenHash: string): Promise<string | undefined> {
    return (await this.store.findParticipantByTokenHash(eventId, tokenHash))?.id;
  }

  async participantOfUser(eventId: string, userId: string): Promise<string | undefined> {
    return (await this.store.findParticipantByUser(eventId, userId))?.id;
  }

  async invitationFacts(eventId: string): Promise<InvitationFacts | undefined> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return undefined;
    return {
      title: row.title,
      description: row.description,
      startsAt: row.startsAt,
      durationMin: row.durationMin,
      timezone: row.timezone,
    };
  }

  async invitationContacts(
    eventId: string,
    participantIds: readonly string[],
  ): Promise<InvitationContact[]> {
    const wanted = new Set(participantIds);
    const rows = await this.store.participantsFor(eventId);
    return rows
      .filter((row) => wanted.has(row.id))
      .map((row) => ({
        participantId: row.id,
        userId: row.userId,
        name: row.name,
        email:
          row.emailEncrypted === null
            ? null
            : this.vault.open('event_participants.email', row.emailEncrypted),
        phone:
          row.phoneEncrypted === null
            ? null
            : this.vault.open('event_participants.phone', row.phoneEncrypted),
      }));
  }

  private async build(row: EventRow, manager?: EntityManager): Promise<NegotiationSnapshot> {
    const [participants, themeProductIds, themeQuantities, themeVariants] = await Promise.all([
      this.store.participantsFor(row.id, manager),
      this.store.themesFor(row.id, manager),
      this.store.themeQuantitiesFor(row.id, manager),
      this.store.themeVariantsFor(row.id, manager),
    ]);
    return {
      eventId: row.id,
      type: row.type,
      status: row.status,
      state: row.state,
      organizerUserId: row.organizerUserId,
      groupId: row.groupId,
      currency: row.currency,
      venueBusinessId: row.venueBusinessId,
      startsAt: row.startsAt,
      costSchemeId: row.costSchemeId,
      estimatedCostMinor: row.estimatedCostMinor === null ? null : Number(row.estimatedCostMinor),
      inviteExpiresAt: row.inviteExpiresAt,
      maxRounds: row.maxRounds,
      participants: participants.map((participant) => ({
        id: participant.id,
        userId: participant.userId,
        name: participant.name,
        status: participant.status,
        sharePct: participant.sharePct,
        respondedAt: participant.respondedAt,
        hasInviteToken: participant.inviteTokenHash !== null,
        inviteTokenUsedAt: participant.inviteTokenUsedAt,
      })),
      themeProductIds,
      themeQuantities,
      themeVariants: new Map(
        [...themeVariants].map(([productId, variant]) => [productId, variant.id]),
      ),
    };
  }
}
