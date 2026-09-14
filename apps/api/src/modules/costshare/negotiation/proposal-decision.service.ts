/**
 * The organizer's side of the renegotiation loop (`CS-6`; PDD §8.2, §8.4, §21
 * `event.counter_proposal_max_rounds`, `event.counter.auto_reverify_venue`,
 * `event.invite_expiry_hours`; ADR-055).
 *
 * ```
 * CounterProposed ──organizer approve──▶ Accepted (event terms updated)
 *                 └─organizer reject──▶ Invited (new round, round_no++)  until max_rounds → Rejected
 *                 └─window lapses─────▶ Rejected                          (P47, q251)
 * ```
 *
 * ## Every move is the negotiation's one transaction
 *
 * The event row is locked through `EVENT_NEGOTIATION` first, then the round
 * `FOR UPDATE`; the state, the round and the participant are all re-read under
 * both, the move is decided by the pure machines (`nextParticipantState`,
 * `triggerForAnswers`, `reapportionForCounter`), and the round's decision, the
 * terms, the shares, the new links and the log commit together — the ADR-053
 * rule. A decision racing the round's expiry job, or two organizers deciding at
 * once, serialise on the event row, and the loser finds the round no longer
 * `pending` (409).
 *
 * ## What an approval changes (ADR-055 §1–3)
 *
 * - **A percentage** re-apportions the rest over the other parties in
 *   proportion to what they held; the terms become `CUSTOM`. Everybody else
 *   whose share moved and who had accepted, or not yet answered, is
 *   **re-invited** with a freshly minted link — an acceptance of 30% is not an
 *   acceptance of 40% (`terms_changed`, q250).
 * - **A time or a venue** is written to the event through the port, which then
 *   publishes its own `event.updated`; the venue booking withdraws a booking
 *   that no longer matches. With `event.counter.auto_reverify_venue` on, a new
 *   venue is asked at once. Choosing the venue is the organizer's `venue.book`,
 *   asked here through `can()` against the venue's categories.
 * - A **rejection** with rounds left sends the proposer a new link for the next
 *   round; in the last round it is final.
 *
 * Every step that asks somebody to act gives them a whole
 * `event.invite_expiry_hours` window, so the event's `invite_expires_at` moves
 * out to meet it (`extendExpiry`) and a new expiry job is scheduled — the old
 * one finds a different instant and does nothing.
 *
 * ## After commit, best-effort
 *
 * Jobs, `event.confirmed`, `event.updated`, the invitations, the decision
 * notices and the funnel all run after the transaction and never fail the
 * move. `event.participant.responded` is **not** published for an organizer's
 * decision: its consumer tells the organizer what a participant did, and here
 * the organizer is the one who acted.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  isTerminalEventState,
  ORGANIZER_PARTY,
  schemeDefersApportionment,
  schemeHidesCostInputs,
  type CostShareEventType,
  type EventParticipantStatus,
  type EventState,
  type FeatureKey,
  type ProposalDecision,
  type ProposalDecisionKind,
  type ProposalDecisionResult,
} from '@jeiger/contracts';

import { EventFunnelRecorder } from '../../analytics/event-funnel.recorder.js';
import { VenueService } from '../../business/venue/venue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationPatch,
  type NegotiationParticipantPatch,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import { CostShareEvents } from '../cost-share.events.js';
import { CostShareStore, type NewTransition } from '../cost-share.store.js';
import { nextEventState, triggerForAnswers } from '../engine/event-state-machine.js';
import { nextParticipantState } from '../engine/participant-state-machine.js';
import { reapportionForCounter } from '../engine/reapportion.js';
import type { EventCostShareRow, ProposalRoundRow } from '../entities/cost-share.entity.js';
import { EstimateService } from '../estimate/estimate.service.js';
import {
  InvitationDispatcher,
  type IssuedInvitation,
} from '../invitations/invitation-dispatcher.service.js';
import { mintInvitationToken } from '../invitations/invitation-token.js';
import {
  ProposalNotifier,
  type ProposalOutcome,
} from '../invitations/proposal-notifier.service.js';
import {
  assertKind,
  configContext,
  eventTransition,
  extendExpiry,
  illegal,
  invalid,
  invitationExpired,
  isNegotiable,
  NegotiationService,
  notFound,
  partiesOf,
  toNumber,
  type NegotiationActor,
  type RoundExpiryJob,
} from './negotiation.service.js';

const MS_PER_HOUR = 3_600_000;

type Negotiable = NegotiationSnapshot & { readonly type: CostShareEventType };
type MutablePatch = {
  -readonly [K in keyof NegotiationParticipantPatch]: NegotiationParticipantPatch[K];
};

interface DecisionOutcome {
  readonly result: ProposalDecisionResult;
  readonly eventType: CostShareEventType;
  readonly issued: readonly IssuedInvitation[];
  readonly extendedExpiry: Date | null;
  readonly confirmed: boolean;
  readonly cancelled: boolean;
  readonly scheduleChanged: boolean;
  readonly venueChanged: boolean;
  readonly scheduleChangedFor: readonly string[];
  readonly outcome: ProposalOutcome;
  readonly roundNo: number;
}

@Injectable()
export class ProposalDecisionService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly store: CostShareStore,
    private readonly negotiation: NegotiationService,
    private readonly estimates: EstimateService,
    private readonly config: ConfigStore,
    private readonly venues: VenueService,
    private readonly resolver: EntitlementResolver,
    private readonly bus: CostShareEvents,
    private readonly invitations: InvitationDispatcher,
    private readonly notifier: ProposalNotifier,
    private readonly funnel: EventFunnelRecorder,
  ) {}

  /** `POST /events/:eventId/proposals/:roundId/approve|reject`. */
  async decide(
    actor: NegotiationActor,
    eventId: string,
    roundId: string,
    kind: ProposalDecisionKind,
    input: ProposalDecision,
  ): Promise<ProposalDecisionResult> {
    const unlocked = await this.events.snapshot(eventId);
    if (
      unlocked === undefined ||
      !isNegotiable(unlocked) ||
      !(await this.events.editableBy(actor.userId, eventId))
    ) {
      throw notFound();
    }
    assertKind(unlocked, input.eventType);
    const round = await this.store.roundById(roundId);
    if (round === undefined || round.eventId !== eventId) throw notFound('No such proposal.');

    const context = configContext(actor.entitlement);
    const [windowHours, reverifyVenue] = await Promise.all([
      this.config.get('event.invite_expiry_hours', context),
      this.config.get('event.counter.auto_reverify_venue', context),
    ]);
    if (kind === 'approve') await this.checkApproval(actor, unlocked, round);

    const decided = await this.dataSource.transaction(async (manager) =>
      this.decideLocked(manager, actor, eventId, roundId, kind, windowHours),
    );

    await this.afterDecision(actor, eventId, roundId, decided, reverifyVenue);
    return decided.result;
  }

  /**
   * The round's window closed (`round-expiry` job). Answers whether anything
   * moved. A no-op unless the round is still `pending` with the very
   * `expires_at` the job carries, and that instant has passed.
   */
  async expireRound(job: RoundExpiryJob): Promise<boolean> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const event = await this.events.lockForNegotiation(job.eventId, manager);
      if (event === undefined || !isNegotiable(event)) return null;
      const round = await this.store.roundForUpdate(job.eventId, job.roundId, manager);
      if (round?.status !== 'pending') return null;
      if (round.expiresAt.toISOString() !== job.expiresAt) return null;
      if (round.expiresAt.getTime() > Date.now()) return null;

      const now = new Date();
      await this.store.decideRound(
        round.id,
        { status: 'expired', decidedBy: null, decidedAt: now },
        manager,
      );
      const participant = event.participants.find((row) => row.id === round.participantId);
      const move =
        participant === undefined || event.state === 'Draft' || isTerminalEventState(event.state)
          ? null
          : nextParticipantState(participant.status, 'round_expired', roundsOf(event, round));
      if (participant === undefined || move === null) {
        return { event, participantId: round.participantId, moved: false, state: event.state };
      }

      const statuses = event.participants.map((row) =>
        row.id === participant.id ? move.to : row.status,
      );
      const terms = await this.store.termsFor(event.eventId, manager);
      const next = this.nextState(event, statuses, terms);
      await this.events.applyNegotiation(
        event.eventId,
        {
          ...(next === null ? {} : { state: next.state }),
          participants: [{ id: participant.id, status: move.to }],
        },
        manager,
      );
      const log: NewTransition[] = [
        participantTransition(
          event.eventId,
          participant.id,
          participant.status,
          move.to,
          'round_expired',
          'system',
          now,
        ),
      ];
      if (next !== null) {
        log.push(
          eventTransition(event.eventId, event.state, next.state, next.trigger, 'system', now),
        );
      }
      await this.store.appendTransitions(log, manager);
      return {
        event,
        participantId: participant.id,
        moved: true,
        state: next?.state ?? event.state,
      };
    });
    if (outcome === null) return false;

    const fact = { eventId: job.eventId, eventType: outcome.event.type };
    await this.funnel.record('round_expired', fact);
    if (outcome.moved) {
      if (outcome.state === 'Cancelled') await this.funnel.record('cancelled', fact);
      await this.notifier.roundExpired({
        eventId: job.eventId,
        roundId: job.roundId,
        participantId: outcome.participantId,
        state: outcome.state,
      });
    }
    return true;
  }

  /*
   * ----------------------------------------------------------------- internal
   */

  /** What an approval asks of other modules, checked before the lock (each is a read). */
  private async checkApproval(
    actor: NegotiationActor,
    event: NegotiationSnapshot,
    round: ProposalRoundRow,
  ): Promise<void> {
    if (round.proposedStartsAt !== null && round.proposedStartsAt.getTime() <= Date.now()) {
      throw invalid([
        {
          field: 'startsAt',
          code: 'not_in_future',
          message: 'The proposed time has already passed.',
        },
      ]);
    }
    const venueId = round.proposedVenueId;
    if (venueId === null || venueId === event.venueBusinessId) return;
    const profile = await this.venues.bookingProfile(venueId);
    if (profile === undefined || !profile.bookable) {
      throw invalid([
        {
          field: 'venueId',
          code: 'venue_unavailable',
          message: 'That place can no longer host an event.',
        },
      ]);
    }
    // Binding the venue is the organizer's `venue.book` (P44): asked when chosen.
    const featureKey = 'venue.book' satisfies FeatureKey;
    const decision = await this.resolver.can(
      { ...actor.entitlement, categoryIds: await this.venues.categoryIdsOf(venueId) },
      featureKey,
      { consume: false },
    );
    if (!decision.allowed) {
      throw new CostShareRejectedError('capability', 'You do not have access to this capability.', {
        featureKey,
        reason: decision.reason,
        ...(decision.upgradePath === undefined ? {} : { upgradePath: decision.upgradePath }),
        ...(decision.resetsAt === undefined ? {} : { resetsAt: decision.resetsAt }),
      });
    }
  }

  private async decideLocked(
    manager: EntityManager,
    actor: NegotiationActor,
    eventId: string,
    roundId: string,
    kind: ProposalDecisionKind,
    windowHours: number,
  ): Promise<DecisionOutcome> {
    const event = await this.events.lockForNegotiation(eventId, manager);
    if (event === undefined || !isNegotiable(event)) throw notFound();
    const now = new Date();
    if (event.state === 'Draft' || isTerminalEventState(event.state)) {
      throw illegal(`A ${event.state} event takes no decisions.`, { state: event.state });
    }
    if (invitationExpired(event, now)) {
      throw new CostShareRejectedError('invitation_expired', 'The invitations have expired.', {
        expiresAt: event.inviteExpiresAt?.toISOString() ?? null,
      });
    }
    const round = await this.store.roundForUpdate(eventId, roundId, manager);
    if (round === undefined) throw notFound('No such proposal.');
    if (round.status !== 'pending') {
      throw illegal('This proposal has already been decided.', { status: round.status });
    }
    const participant = event.participants.find((row) => row.id === round.participantId);
    if (participant === undefined) throw notFound('No such proposal.');
    const trigger = kind === 'approve' ? 'organizer_approve' : 'organizer_reject';
    const move = nextParticipantState(participant.status, trigger, roundsOf(event, round));
    if (move === null) {
      throw illegal(`A participant who is ${participant.status} has no proposal to decide.`, {
        status: participant.status,
      });
    }

    const terms = await this.store.termsFor(eventId, manager);
    let nextTerms: EventCostShareRow | undefined;
    const patches = new Map<string, MutablePatch>([
      [participant.id, { id: participant.id, status: move.to }],
    ]);
    const patchFor = (id: string): MutablePatch => {
      const existing = patches.get(id);
      if (existing !== undefined) return existing;
      const created: MutablePatch = { id };
      patches.set(id, created);
      return created;
    };
    const log: NewTransition[] = [
      participantTransition(
        eventId,
        participant.id,
        participant.status,
        move.to,
        trigger,
        'organizer',
        now,
      ),
    ];
    const eventPatch: { -readonly [K in keyof NegotiationPatch]: NegotiationPatch[K] } = {};
    const reinvite = new Set<string>();
    let scheduleChanged = false;
    let venueChanged = false;

    if (kind === 'approve') {
      if (round.proposedPct !== null && terms !== undefined) {
        const current = partiesOf(event).map((party) => ({
          party,
          pct:
            party === ORGANIZER_PARTY
              ? terms.organizerSharePct
              : (event.participants.find((row) => row.id === party)?.sharePct ?? null),
        }));
        const result = reapportionForCounter(current, participant.id, round.proposedPct);
        if (!result.ok) throw invalid(result.errors);
        const custom = await this.store.schemeByCode(event.type, 'CUSTOM');
        if (custom === undefined) {
          throw invalid([
            {
              field: 'scheme',
              code: 'scheme_unavailable',
              message: 'A negotiated split needs the Custom % scheme.',
            },
          ]);
        }
        nextTerms = {
          ...terms,
          schemeId: custom.id,
          schemeCode: 'CUSTOM',
          organizerSharePct:
            result.shares.find((share) => share.party === ORGANIZER_PARTY)?.pct ?? 0,
          customShares: result.shares.map((share) => ({ party: share.party, pct: share.pct })),
        };
        eventPatch.costSchemeId = custom.id;
        for (const share of result.shares) {
          if (share.party !== ORGANIZER_PARTY) patchFor(share.party).sharePct = share.pct;
        }
        for (const party of result.changed) {
          const other = event.participants.find((row) => row.id === party);
          if (other !== undefined && (other.status === 'Accepted' || other.status === 'Invited')) {
            reinvite.add(other.id);
          }
        }
      }
      if (
        round.proposedStartsAt !== null &&
        event.startsAt?.getTime() !== round.proposedStartsAt.getTime()
      ) {
        eventPatch.startsAt = round.proposedStartsAt;
        scheduleChanged = true;
      }
      if (round.proposedVenueId !== null && round.proposedVenueId !== event.venueBusinessId) {
        eventPatch.venueBusinessId = round.proposedVenueId;
        scheduleChanged = true;
        venueChanged = true;
        const base = nextTerms ?? terms;
        if (base !== undefined && !schemeHidesCostInputs(base.schemeCode)) {
          // The estimate was frozen at send for the old venue; the new one is priced now.
          const estimate = await this.estimates.estimate(
            { ...event, venueBusinessId: round.proposedVenueId },
            toNumber(base.overrideCostMinor),
          );
          nextTerms = {
            ...base,
            computedCostMinor: String(estimate.computedMinor),
            breakdown: estimate.lines,
            computedAt: now,
          };
          eventPatch.estimatedCostMinor = estimate.effectiveMinor;
        }
      }
    } else if (move.to === 'Invited') {
      reinvite.add(participant.id);
    }

    const issued: IssuedInvitation[] = [...reinvite].map((participantId) => {
      const minted = mintInvitationToken();
      return { participantId, token: minted.token, hash: minted.hash };
    });
    for (const invitation of issued) {
      const patch = patchFor(invitation.participantId);
      patch.inviteTokenHash = invitation.hash;
      patch.inviteTokenUsedAt = null;
      const other = event.participants.find((row) => row.id === invitation.participantId);
      if (other !== undefined && other.id !== participant.id && other.status === 'Accepted') {
        patch.status = 'Invited';
        log.push(
          participantTransition(
            eventId,
            other.id,
            'Accepted',
            'Invited',
            'terms_changed',
            'organizer',
            now,
          ),
        );
      }
    }
    const extendedExpiry = extendExpiry(
      event.inviteExpiresAt,
      issued.length > 0 ? new Date(now.getTime() + windowHours * MS_PER_HOUR) : null,
    );
    if (extendedExpiry !== null) eventPatch.inviteExpiresAt = extendedExpiry;

    const statuses = event.participants.map((row) => patches.get(row.id)?.status ?? row.status);
    const next = this.nextState(event, statuses, nextTerms ?? terms);
    if (next !== null) {
      eventPatch.state = next.state;
      log.push(eventTransition(eventId, event.state, next.state, next.trigger, 'organizer', now));
    }

    if (nextTerms !== undefined) {
      const { createdAt: _createdAt, updatedAt: _updatedAt, ...row } = nextTerms;
      await this.store.saveTerms(row, manager);
    }
    await this.events.applyNegotiation(
      eventId,
      { ...eventPatch, participants: [...patches.values()] },
      manager,
    );
    await this.store.decideRound(
      round.id,
      {
        status: kind === 'approve' ? 'approved' : 'rejected',
        decidedBy: actor.userId,
        decidedAt: now,
      },
      manager,
    );
    await this.store.appendTransitions(log, manager);

    const state = next?.state ?? event.state;
    const outcome: ProposalOutcome =
      kind === 'approve'
        ? 'approved'
        : move.to === 'Invited'
          ? 'rejected_new_round'
          : 'rejected_final';
    return {
      result: {
        eventId,
        roundId: round.id,
        roundStatus: kind === 'approve' ? 'approved' : 'rejected',
        participantId: participant.id,
        participantStatus: move.to,
        state,
        reinvitedParticipantIds: issued
          .map((invitation) => invitation.participantId)
          .filter((id) => id !== participant.id),
        inviteExpiresAt: (extendedExpiry ?? event.inviteExpiresAt)?.toISOString() ?? null,
      },
      eventType: event.type,
      issued,
      extendedExpiry,
      confirmed: state === 'Confirmed' && event.state !== 'Confirmed',
      cancelled: state === 'Cancelled',
      scheduleChanged,
      venueChanged,
      scheduleChangedFor: scheduleChanged
        ? event.participants
            .filter(
              (row) =>
                row.id !== participant.id && !reinvite.has(row.id) && row.status === 'Accepted',
            )
            .map((row) => row.id)
        : [],
      outcome,
      roundNo: round.roundNo,
    };
  }

  private async afterDecision(
    actor: NegotiationActor,
    eventId: string,
    roundId: string,
    decided: DecisionOutcome,
    reverifyVenue: boolean,
  ): Promise<void> {
    if (decided.extendedExpiry !== null) {
      await this.negotiation.scheduleInviteExpiry(eventId, decided.extendedExpiry);
    }
    if (decided.confirmed) {
      await this.bus.confirmed({ eventId, actorId: actor.userId, state: 'Confirmed' });
    }
    if (decided.scheduleChanged) {
      await this.events.announceScheduleChange(eventId, actor.userId, {
        reverifyVenue: decided.venueChanged && reverifyVenue,
      });
    }
    if (decided.issued.length > 0) {
      const [snapshot, view] = await Promise.all([
        this.events.snapshot(eventId),
        this.negotiation.viewForParticipant(eventId).catch(() => undefined),
      ]);
      if (snapshot !== undefined && view !== undefined) {
        await this.invitations.dispatch(snapshot, view, decided.issued);
      }
    }
    await this.notifier.decided({
      eventId,
      roundId,
      participantId: decided.result.participantId,
      outcome: decided.outcome,
      state: decided.result.state,
      scheduleChangedFor: decided.scheduleChangedFor,
    });
    const fact = {
      eventId,
      eventType: decided.eventType,
      properties: { round: String(decided.roundNo) },
    };
    await this.funnel.record(
      decided.outcome === 'approved' ? 'counter_approved' : 'counter_rejected',
      fact,
    );
    if (decided.confirmed)
      await this.funnel.record('confirmed', { eventId, eventType: decided.eventType });
    if (decided.cancelled)
      await this.funnel.record('cancelled', { eventId, eventType: decided.eventType });
  }

  /** What the participants' statuses now mean for the event, or `null`. */
  private nextState(
    event: Negotiable,
    statuses: readonly EventParticipantStatus[],
    terms: EventCostShareRow | undefined,
  ): {
    readonly state: EventState;
    readonly trigger: NonNullable<ReturnType<typeof triggerForAnswers>>;
  } | null {
    const deferred = terms !== undefined && schemeDefersApportionment(terms.schemeCode);
    const trigger = triggerForAnswers(event.state, statuses, deferred);
    const state = trigger === null ? null : nextEventState(event.state, trigger);
    return trigger === null || state === null ? null : { state, trigger };
  }
}

/** The round bound for this round of this event. A round never exceeds the bound it was opened under. */
function roundsOf(
  event: NegotiationSnapshot,
  round: ProposalRoundRow,
): { readonly round: number; readonly maxRounds: number } {
  const maxRounds = Math.max(1, event.maxRounds ?? 1);
  return { round: Math.min(Math.max(1, round.roundNo), maxRounds), maxRounds };
}

function participantTransition(
  eventId: string,
  participantId: string,
  from: EventParticipantStatus,
  to: EventParticipantStatus,
  trigger: NewTransition['trigger'],
  actorKind: NewTransition['actorKind'],
  at: Date,
): NewTransition {
  return {
    eventId,
    subject: 'participant',
    participantId,
    fromState: from,
    toState: to,
    trigger,
    actorKind,
    at,
  };
}
