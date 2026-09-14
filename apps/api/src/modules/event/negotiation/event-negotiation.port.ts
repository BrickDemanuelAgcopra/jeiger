/**
 * `EVENT_NEGOTIATION` — the columns PDD §8.1–8.3 give an event, written on
 * `modules/costshare`'s behalf (`CS-3`, `CS-7`, `EVT-7`; P45, ADR-053).
 *
 * PDD §4 gives cost-share "the event state machine", and PDD §5.2 puts that
 * state on `events` and the shares on `event_participants` — tables this module
 * owns. The split is the one `CONTACT_VAULT` makes for a cipher: **cost-share
 * decides, this module stores.** Nothing here knows what a scheme is or which
 * transition is legal; it hands over a locked snapshot and writes back the
 * patch it is given, inside the caller's transaction.
 *
 * `EVENT_BOOKINGS` stays read-only and narrow; this is its sibling rather than
 * a widening of it, because a venue must never be able to move an event.
 */

import type { EntityManager } from 'typeorm';
import type { EventParticipantStatus, EventState, EventStatus, EventType } from '@jeiger/contracts';

export interface NegotiationParticipant {
  readonly id: string;
  readonly userId: string | null;
  readonly name: string;
  readonly status: EventParticipantStatus;
  readonly sharePct: number | null;
  readonly respondedAt: Date | null;
}

export interface NegotiationSnapshot {
  readonly eventId: string;
  readonly type: EventType;
  readonly status: EventStatus;
  readonly state: EventState;
  readonly organizerUserId: string | null;
  readonly groupId: string | null;
  readonly currency: string;
  readonly venueBusinessId: string | null;
  readonly startsAt: Date | null;
  readonly costSchemeId: string | null;
  readonly estimatedCostMinor: number | null;
  readonly inviteExpiresAt: Date | null;
  readonly maxRounds: number | null;
  /** In the order they were added — the apportionment table's row order. */
  readonly participants: readonly NegotiationParticipant[];
  /** Theme product ids in position order (`EVT-5`). */
  readonly themeProductIds: readonly string[];
}

export interface NegotiationParticipantPatch {
  readonly id: string;
  readonly status?: EventParticipantStatus;
  readonly sharePct?: number | null;
  readonly respondedAt?: Date | null;
}

export interface NegotiationPatch {
  readonly state?: EventState;
  readonly costSchemeId?: string | null;
  readonly estimatedCostMinor?: number | null;
  readonly inviteExpiresAt?: Date | null;
  readonly maxRounds?: number | null;
  readonly participants?: readonly NegotiationParticipantPatch[];
}

export interface EventNegotiationPort {
  /** Unlocked, for reads. `undefined` for an id that names no event. */
  snapshot(eventId: string, manager?: EntityManager): Promise<NegotiationSnapshot | undefined>;
  /** The same under `FOR UPDATE` on the event row. Call inside a transaction. */
  lockForNegotiation(
    eventId: string,
    manager: EntityManager,
  ): Promise<NegotiationSnapshot | undefined>;
  applyNegotiation(eventId: string, patch: NegotiationPatch, manager: EntityManager): Promise<void>;
  /** Which event a participant is on, or `undefined`. */
  eventOfParticipant(participantId: string): Promise<string | undefined>;
  /**
   * Whether this account may change the event: its organizer, or a group
   * organizer holding `permission.event.edit` (`EventAccess.loadEditable`).
   */
  editableBy(userId: string, eventId: string): Promise<boolean>;
}

export const EVENT_NEGOTIATION = Symbol.for('jeiger:event:negotiation');
