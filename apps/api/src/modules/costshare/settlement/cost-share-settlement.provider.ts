/**
 * `COST_SHARE_SETTLEMENT`'s implementation (P77, ADR-085): the stored terms
 * (`event_cost_shares`), the participants and the event's facts (through the
 * event module's own ports), and the transition log that says when the event
 * was confirmed and whether a game decided it.
 */

import { Inject, Injectable } from '@nestjs/common';
import { estimateTotalMinor, isCostShareEventType, ORGANIZER_PARTY } from '@jeiger/contracts';

import {
  EVENT_BOOKINGS,
  type EventBookingsPort,
} from '../../event/bookings/event-bookings.port.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
} from '../../event/negotiation/event-negotiation.port.js';
import { CostShareStore } from '../cost-share.store.js';
import type {
  CostShareSettlementPort,
  SettlementContact,
  SettlementParty,
  SettlementTerms,
} from './cost-share-settlement.port.js';

@Injectable()
export class CostShareSettlementProvider implements CostShareSettlementPort {
  constructor(
    private readonly store: CostShareStore,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    @Inject(EVENT_BOOKINGS) private readonly bookings: EventBookingsPort,
  ) {}

  async termsFor(eventId: string): Promise<SettlementTerms | undefined> {
    const [snapshot, terms, facts, transitions] = await Promise.all([
      this.events.snapshot(eventId),
      this.store.termsFor(eventId),
      this.bookings.factsFor(eventId),
      this.store.transitionsFor(eventId),
    ]);
    if (snapshot === undefined || terms === undefined || facts === undefined) return undefined;
    if (!isCostShareEventType(snapshot.type) || snapshot.state !== 'Confirmed') return undefined;
    // Confirmed with the shares still deferred cannot happen (the database refuses
    // `RPS_CHALLENGE` with a concrete share); a row that says so is not a debt.
    if (terms.organizerSharePct === null) return undefined;

    const confirmed = transitions.filter(
      (row) => row.subject === 'event' && row.toState === 'Confirmed',
    );
    const confirmedAt = confirmed.at(-1)?.at ?? new Date();
    const decidedByRps =
      terms.schemeCode === 'CUSTOM' && confirmed.some((row) => row.trigger === 'rps_resolved');

    const parties: SettlementParty[] = [
      {
        party: ORGANIZER_PARTY,
        participantId: null,
        userId: snapshot.organizerUserId,
        name: 'Organizer',
        pct: terms.organizerSharePct,
      },
      ...snapshot.participants.map((participant) => ({
        party: 'participant' as const,
        participantId: participant.id,
        userId: participant.userId,
        name: participant.name,
        pct: participant.sharePct ?? 0,
      })),
    ];

    const override = terms.overrideCostMinor === null ? null : Number(terms.overrideCostMinor);
    // TASK-230: the organizer's other costs are part of the bill they agreed to.
    const other = terms.otherCostMinor === null ? null : Number(terms.otherCostMinor);
    return {
      eventId,
      type: snapshot.type,
      title: facts.title,
      currency: terms.currency,
      finalCostMinor: estimateTotalMinor(Number(terms.computedCostMinor), other, override),
      scheme: terms.schemeCode,
      organizerUserId: snapshot.organizerUserId,
      venueBusinessId: snapshot.venueBusinessId,
      startsAt: snapshot.startsAt,
      durationMin: facts.durationMin,
      confirmedAt,
      decidedByRps,
      parties,
    };
  }

  async contactsFor(
    eventId: string,
    participantIds: readonly string[],
  ): Promise<SettlementContact[]> {
    if (participantIds.length === 0) return [];
    const contacts = await this.events.invitationContacts(eventId, participantIds);
    return contacts.map((contact) => ({
      participantId: contact.participantId,
      email: contact.email,
      phone: contact.phone,
    }));
  }

  organizes(userId: string, eventId: string): Promise<boolean> {
    return this.events.editableBy(userId, eventId);
  }
}
