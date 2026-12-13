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
 *
 * **P46 adds the invitation half** (`CS-4`, `CS-5`, ADR-054). PDD §4 gives
 * cost-share "invitation forms", so the same module that decides a move now
 * mints the tokens and answers the forms — and still stores through here: a
 * token *hash* and its spent-at go in by `applyNegotiation`, a hash comes back
 * as a participant id by `participantByInviteToken`, and the contacts an
 * invitation is sent to are opened from `CONTACT_VAULT` by this module and
 * handed over for that one send. The plaintext token never reaches this module.
 *
 * **P47 adds the terms a counter-proposal can change** (`CS-6`, ADR-055): an
 * organizer's approval writes `starts_at` / `venue_business_id` through the same
 * patch, and `announceScheduleChange` publishes this module's own
 * `event.updated` — so the indexer and the venue booking hear about a
 * negotiated change exactly as they hear about an edit. Whether the venue must
 * be asked again at once is cost-share's config question; this module only
 * carries the answer (`reverifyVenue`).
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
  /** Whether a link was issued (P46). The hash itself never leaves the event module. */
  readonly hasInviteToken: boolean;
  /** When the link was spent, or `null` (P46). */
  readonly inviteTokenUsedAt: Date | null;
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
  /** TASK-230: each Theme product's quantity, by product id (absent counts once). */
  readonly themeQuantities: ReadonlyMap<string, number>;
  /**
   * TASK-294: the combination a Theme product names, by product id; the
   * estimate prices it rather than the product's "from" price. Optional so a
   * hand-built snapshot keeps compiling.
   */
  readonly themeVariants?: ReadonlyMap<string, string>;
}

/**
 * Which negotiations §40's Cost-Share Proposals console is asking for (P55).
 *
 * The filters are columns of `events`, so the module that owns the table does
 * the filtering and the paging. Cost-share then decorates each row with the
 * scheme and the rounds, which are *its* tables — the same division of labour
 * `EVENT_BOOKINGS.titlesFor` makes in the other direction.
 */
export interface NegotiationListFilter {
  /** PDD §8.1's states. Empty or absent means every state. */
  readonly states?: readonly EventState[];
  /** Restricts to the kinds a cost share can exist on. */
  readonly types?: readonly EventType[];
  readonly organizerUserId?: string;
  readonly limit: number;
  readonly offset: number;
}

/**
 * One negotiation as the console lists it.
 *
 * Deliberately not a {@link NegotiationSnapshot}: a snapshot carries every
 * participant with their share and their invitation state, and a page of
 * twenty-five would be twenty-five extra queries for a table that shows four
 * numbers. The counts are what the list needs, and they come back grouped in
 * one query.
 */
export interface NegotiationListRow {
  readonly eventId: string;
  readonly title: string | null;
  readonly type: EventType;
  readonly state: EventState;
  readonly organizerUserId: string | null;
  readonly startsAt: Date | null;
  readonly inviteExpiresAt: Date | null;
  readonly maxRounds: number | null;
  readonly counts: Readonly<Record<EventParticipantStatus, number>>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NegotiationParticipantPatch {
  readonly id: string;
  readonly status?: EventParticipantStatus;
  readonly sharePct?: number | null;
  readonly respondedAt?: Date | null;
  /** SHA-256 hex of a freshly minted invitation token (P46). */
  readonly inviteTokenHash?: string | null;
  readonly inviteTokenUsedAt?: Date | null;
}

/** The facts an invitation shows about its event (P46). */
export interface InvitationFacts {
  readonly title: string | null;
  readonly description: string | null;
  readonly startsAt: Date | null;
  readonly durationMin: number | null;
  readonly timezone: string | null;
}

/**
 * Where one invitation goes (P46). Opened for the send it is asked for and never
 * stored or logged by the caller: an address typed in by an organizer for
 * somebody who may never have agreed to be on JEIGER.
 */
export interface InvitationContact {
  readonly participantId: string;
  readonly userId: string | null;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface NegotiationPatch {
  readonly state?: EventState;
  /** P47: an approved counter-proposal's time. */
  readonly startsAt?: Date;
  /** P47: an approved counter-proposal's venue. */
  readonly venueBusinessId?: string;
  readonly costSchemeId?: string | null;
  readonly estimatedCostMinor?: number | null;
  readonly inviteExpiresAt?: Date | null;
  readonly maxRounds?: number | null;
  readonly participants?: readonly NegotiationParticipantPatch[];
}

export interface EventNegotiationPort {
  /**
   * Publish `event.updated` (`change: 'schedule'`) after a negotiated change to
   * the time or venue has committed (P47). Never throws. `reverifyVenue` asks
   * the venue booking to request the (new) venue now rather than at its usual
   * trigger point (`event.counter.auto_reverify_venue`).
   */
  announceScheduleChange(
    eventId: string,
    actorId: string | null,
    options: { readonly reverifyVenue: boolean },
  ): Promise<void>;
  /** Unlocked, for reads. `undefined` for an id that names no event. */
  snapshot(eventId: string, manager?: EntityManager): Promise<NegotiationSnapshot | undefined>;
  /**
   * A page of negotiations for §40's Cost-Share Proposals console (P55).
   *
   * Filtering and paging happen here because the columns are here; the caller
   * adds the scheme and the round history from its own tables.
   */
  listNegotiations(
    filter: NegotiationListFilter,
  ): Promise<{ items: NegotiationListRow[]; total: number }>;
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
  /** The participant on *this* event a token hash was issued to, or `undefined` (P46). */
  participantByInviteToken(eventId: string, tokenHash: string): Promise<string | undefined>;
  /** This account's participant on this event, or `undefined` (P46, the in-app form). */
  participantOfUser(eventId: string, userId: string): Promise<string | undefined>;
  /** Title, description and when (P46). `undefined` for an id that names no event. */
  invitationFacts(eventId: string): Promise<InvitationFacts | undefined>;
  /** These participants' contacts, opened (P46). Unknown ids are absent. */
  invitationContacts(
    eventId: string,
    participantIds: readonly string[],
  ): Promise<InvitationContact[]>;
}

export const EVENT_NEGOTIATION = Symbol.for('jeiger:event:negotiation');
