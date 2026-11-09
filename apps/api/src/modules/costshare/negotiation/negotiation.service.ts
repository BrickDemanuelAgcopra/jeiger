/**
 * The negotiation: terms, send, answers, cancellation and expiry (`CS-1`,
 * `CS-2`, `CS-3`, `CS-7`, `EVT-7`; PDD §8.1–8.3, ADR-053).
 *
 * ## Six rules, each here because more than one path depends on it
 *
 * **1. Every move is one transaction under the event's row lock.** The event
 * row is taken `FOR UPDATE` through `EVENT_NEGOTIATION`, the state is read
 * *under* the lock, the move is decided by the pure machines in `engine/`, and
 * the state, the shares, the terms and the transition log commit together. Two
 * answers arriving at once, an answer racing the expiry job, a participant add
 * racing a send: each serialises on that one row.
 *
 * **2. Terms are set only in `Draft`, and sending needs a published event.**
 * Publication is P43's `status` and spends the monthly quota; negotiation is
 * PDD §8.1's `state`. An event nobody can see is not one to invite people to.
 *
 * **3. The shares are recomputed at send**, against the list as it is then —
 * the saved terms say which scheme and, for `CUSTOM`, which percentages; the
 * engine decides whether they still add up. So is the estimate: a product whose
 * price changed since the organizer chose the scheme is sent at today's price.
 * After send the estimate is frozen in `event_cost_shares`.
 *
 * **4. Domain events publish after commit, and never fail the move** (see
 * `CostShareEvents`). The expiry job is enqueued after commit too, keyed on the
 * event and its expiry, so a retried send cannot schedule two.
 *
 * **5. The processor re-checks before acting.** A delayed job can outlive what
 * it was scheduled for — the event was cancelled, or confirmed. `expire` is a
 * no-op unless the event is still in a state `invite_expired` leaves and its
 * `invite_expires_at` is the one the job carries and has passed.
 *
 * **6. Send mints the invitation links in the same transaction (P46).** One
 * 256-bit token per participant, only its SHA-256 stored; the plaintext goes
 * to `InvitationDispatcher` after commit and nowhere else. An answer through a
 * link re-checks that the link is unspent under the lock, and every answer
 * spends it (ADR-054).
 *
 * **7. A challenge is between two accounts, and a Date Event invitee must be a
 * match (P61).** Under the RPS Challenge an invitee with no account is a field
 * error at `setTerms`, in the draft view and at send — the game's seats are
 * accounts, so a name with an address could accept a challenge nobody can
 * play. `date_event.require_match` is asked at send through
 * `DateEventMatchRegistry` (the event module's), **before** the row lock,
 * because a match check reads another store and nothing that needs a
 * connection runs while `FOR UPDATE` is held (P60's pool deadlock).
 *
 * **8. An accepted challenge is not expired by its invitations (P61).** Once
 * every remaining invitee has accepted under a deferred scheme, the event waits
 * on the game — its windows, forfeits and outage fallback — and `expire` leaves
 * it alone; otherwise a match still being played could end in `Expired` and
 * the result would bind to nothing.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  DATE_EVENT_INVITEE_REFUSAL_MESSAGES,
  estimateTotalMinor,
  isCostShareEventType,
  isTerminalEventState,
  ORGANIZER_PARTY,
  schemeDefersApportionment,
  schemeHidesCostInputs,
  type ApportionmentRow,
  type ConfigContext,
  type CostEstimate,
  type CostShareEventType,
  type CostShareFieldError,
  type CostShareParty,
  type CostShareScheme,
  type CostShareSchemeOption,
  type CostShareSend,
  type CostShareView,
  type CostShareWrite,
  type EventParticipantStatus,
  type EventState,
  type EventStateTrigger,
  type TransitionActorKind,
} from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { EventFunnelRecorder } from '../../analytics/event-funnel.recorder.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { DateEventMatchRegistry } from '../../event/participants/date-event-match.registry.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import { CostShareEvents } from '../cost-share.events.js';
import { CostShareStore, type NewTransition } from '../cost-share.store.js';
import { allocateMinor, apportion, type ApportionResult } from '../engine/apportion.js';
import { nextEventState, triggerForAnswers } from '../engine/event-state-machine.js';
import { nextParticipantState } from '../engine/participant-state-machine.js';
import type { EventCostShareRow, ProposalRoundRow } from '../entities/cost-share.entity.js';
import { EstimateService } from '../estimate/estimate.service.js';
import {
  InvitationDispatcher,
  type IssuedInvitation,
} from '../invitations/invitation-dispatcher.service.js';
import { mintInvitationToken } from '../invitations/invitation-token.js';
import { ProposalNotifier } from '../invitations/proposal-notifier.service.js';
import { SchemeCatalogService, toSchemeOption } from '../schemes/scheme-catalog.service.js';

export const COSTSHARE_QUEUE = 'costshare' as const;
export const INVITE_EXPIRY_JOB = 'invite-expiry';
/** P47: an undecided counter-proposal's window closed. */
export const ROUND_EXPIRY_JOB = 'round-expiry';

export interface InviteExpiryJob {
  readonly eventId: string;
  /** ISO. The expiry the job was scheduled for; a different one on the row makes it stale. */
  readonly expiresAt: string;
}

/** What lapsing a round did (P47). */
export interface LapsedRound {
  readonly roundId: string;
  readonly participantId: string;
  /** Whether the participant moved (not when the event had already ended). */
  readonly moved: boolean;
  readonly state: EventState;
}

export interface RoundExpiryJob {
  readonly eventId: string;
  readonly roundId: string;
  /** ISO. The round's `expires_at` when scheduled; a decided or moved round makes it stale. */
  readonly expiresAt: string;
}

/** The acting organizer, as the service needs them. */
export interface NegotiationActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

/**
 * A participant's own answer (`CS-5`). A counter carries what it proposes,
 * already checked against the scheme, the steps and the venue by
 * `InvitationService` — this service decides only whether the move is legal.
 */
export type ParticipantAnswer =
  | { readonly action: 'approve' | 'reject' }
  | {
      readonly action: 'counter';
      readonly pct: number | null;
      readonly startsAt: Date | null;
      readonly venueId: string | null;
    };

export interface RespondOptions {
  /**
   * SHA-256 of the link token the answer came through. Absent for the in-app
   * form, where the session said who is answering. When present the link must
   * still be unspent **under the lock** — which is what makes a second use a 409.
   */
  readonly tokenHash?: string;
}

export interface RespondOutcome {
  readonly eventId: string;
  readonly participantId: string;
  readonly state: EventState;
  readonly status: EventParticipantStatus;
  /** The round a counter-proposal opened, else `null`. */
  readonly roundId: string | null;
}

const MS_PER_HOUR = 3_600_000;

@Injectable()
export class NegotiationService {
  private readonly logger = new Logger(NegotiationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly store: CostShareStore,
    private readonly schemes: SchemeCatalogService,
    private readonly estimates: EstimateService,
    private readonly config: ConfigStore,
    private readonly queues: QueueService,
    private readonly bus: CostShareEvents,
    private readonly invitations: InvitationDispatcher,
    private readonly funnel: EventFunnelRecorder,
    private readonly notifier: ProposalNotifier,
    private readonly matches: DateEventMatchRegistry,
    /** TASK-222: `meetup_organizer_payee` and the organizer's payout account. */
    @Optional() private readonly flags?: FlagsService,
    @Optional() @Inject(PAYOUT_ACCOUNTS) private readonly payouts?: PayoutAccountsPort,
  ) {}

  /*
   * -------------------------------------------------------------------- reads
   */

  /** The apportionment table (CS-3), for the organizer or somebody on the event. */
  async view(userId: string, eventId: string): Promise<CostShareView> {
    const event = await this.loadNegotiable(eventId);
    const mayEdit = await this.events.editableBy(userId, eventId);
    if (!mayEdit && !event.participants.some((participant) => participant.userId === userId)) {
      throw notFound();
    }
    return this.present(event, await this.store.termsFor(eventId));
  }

  /** The schemes this organizer may choose for this event. */
  async offered(actor: NegotiationActor, eventId: string): Promise<CostShareSchemeOption[]> {
    const event = await this.loadEditable(actor.userId, eventId);
    const rows = await this.schemes.offered(event.type, actor.entitlement);
    return rows.map(toSchemeOption);
  }

  /*
   * -------------------------------------------------------------------- terms
   */

  /** Choose the scheme, the custom percentages and the cost override (EVT-7, CS-1..CS-3). */
  async setTerms(
    actor: NegotiationActor,
    eventId: string,
    input: CostShareWrite,
  ): Promise<CostShareView> {
    const unlocked = await this.loadEditable(actor.userId, eventId);
    assertKind(unlocked, input.eventType);
    assertDraft(unlocked.state);

    const scheme = await this.schemes.resolve(unlocked.type, input.scheme, actor.entitlement);
    const context = configContext(actor.entitlement);
    const steps = await this.config.get('costshare.pct_steps', context);

    const previous = await this.store.termsFor(eventId);
    // TASK-143: absent keeps what was saved; `null` clears it.
    const plannedHeadcount =
      input.plannedHeadcount === undefined
        ? (previous?.plannedHeadcount ?? null)
        : input.plannedHeadcount;
    if (plannedHeadcount !== null) {
      const maxParticipants = await this.config.get('event.max_participants', context);
      if (plannedHeadcount > maxParticipants) {
        throw invalid([
          {
            field: 'plannedHeadcount',
            code: 'headcount_too_large',
            message: `Plan for at most ${maxParticipants} people.`,
          },
        ]);
      }
    }
    const overrideMinor = schemeHidesCostInputs(input.scheme)
      ? null
      : input.estimatedCostOverrideMinor === undefined
        ? toNumber(previous?.overrideCostMinor ?? null)
        : input.estimatedCostOverrideMinor;
    // TASK-230 (PRD §12 q1343): absent keeps what was saved; `null` clears it.
    const otherCostMinor = schemeHidesCostInputs(input.scheme)
      ? null
      : input.otherCostMinor === undefined
        ? toNumber(previous?.otherCostMinor ?? null)
        : input.otherCostMinor;

    const saved = await this.dataSource.transaction(async (manager) => {
      const event = await this.lock(eventId, manager);
      assertDraft(event.state);

      const result = apportion({
        eventType: unlocked.type,
        scheme: input.scheme,
        parties: partiesOf(event),
        shares: input.shares,
        overrideProvided: input.estimatedCostOverrideMinor != null || input.otherCostMinor != null,
        steps,
        // TASK-143: Organizer covers all and Equal save before anybody is
        // invited; Send still requires two people.
        requireParties: false,
      });
      if (!result.ok) throw invalid(result.errors);
      const accountErrors = challengeAccountErrors(input.scheme, event);
      if (accountErrors.length > 0) throw invalid(accountErrors);

      const estimate = await this.estimates.estimate(event, overrideMinor, otherCostMinor);
      const terms = await this.writeTerms(
        manager,
        event,
        { id: scheme.id, code: scheme.code },
        input.scheme === 'CUSTOM' ? [...(input.shares ?? [])] : null,
        result,
        estimate,
        { plannedHeadcount },
      );
      return { event: await this.lock(eventId, manager), terms };
    });

    return this.present(saved.event, saved.terms);
  }

  /*
   * --------------------------------------------------------------------- send
   */

  /** `Draft → Sent` (PDD §8.1 "submit"). */
  async send(
    actor: NegotiationActor,
    eventId: string,
    input: CostShareSend,
  ): Promise<CostShareView> {
    const unlocked = await this.loadEditable(actor.userId, eventId);
    assertKind(unlocked, input.eventType);
    assertMove(unlocked.state, 'send');
    assertPublished(unlocked);

    const previous = await this.store.termsFor(eventId);
    if (previous === undefined) {
      throw invalid([
        { field: 'scheme', code: 'scheme_unavailable', message: 'Choose how the cost is shared.' },
      ]);
    }
    // Asked again: the capability or the row may have changed since the choice.
    const scheme = await this.schemes.resolve(
      unlocked.type,
      previous.schemeCode,
      actor.entitlement,
    );
    const context = configContext(actor.entitlement);
    const [steps, expiryHours, maxRounds] = await Promise.all([
      this.config.get('costshare.pct_steps', context),
      this.config.get('event.invite_expiry_hours', context),
      this.config.get('event.counter_proposal_max_rounds', context),
    ]);
    // Rule 7: before the lock — a match check reads another module's store.
    const matchErrors = await this.inviteeMatchErrors(unlocked);
    if (matchErrors.length > 0) throw invalid(matchErrors);
    // TASK-222: so is the organizer's payout account (commerce).
    const payoutErrors = await organizerPayoutErrors(
      unlocked,
      previous.schemeCode,
      this.flags,
      this.payouts,
    );
    if (payoutErrors.length > 0) throw invalid(payoutErrors);

    const outcome = await this.dataSource.transaction(async (manager) => {
      const event = await this.lock(eventId, manager);
      assertMove(event.state, 'send');
      assertPublished(event);

      const result = apportion({
        eventType: unlocked.type,
        scheme: previous.schemeCode,
        parties: partiesOf(event),
        shares: previous.customShares ?? undefined,
        overrideProvided: false,
        steps,
      });
      const estimate = await this.estimates.estimate(
        event,
        toNumber(previous.overrideCostMinor),
        toNumber(previous.otherCostMinor),
      );
      const errors = [
        ...(result.ok ? [] : result.errors),
        ...sendableCost(previous, estimate),
        ...challengeAccountErrors(previous.schemeCode, event),
      ];
      if (!result.ok || errors.length > 0) throw invalid(errors);

      const now = new Date();
      const expiresAt = new Date(now.getTime() + expiryHours * MS_PER_HOUR);
      const terms = await this.writeTerms(
        manager,
        event,
        { id: scheme.id, code: scheme.code },
        previous.customShares,
        result,
        estimate,
        {
          plannedHeadcount: previous.plannedHeadcount,
          state: 'Sent',
          inviteExpiresAt: expiresAt,
          maxRounds,
        },
      );
      // CS-5: one single-use link per person on the list, hashed in this
      // transaction so a link can never exist for an event that did not send.
      const issued: IssuedInvitation[] = partiesOf(event)
        .filter((party) => party !== ORGANIZER_PARTY)
        .map((participantId) => {
          const minted = mintInvitationToken();
          return { participantId, token: minted.token, hash: minted.hash };
        });
      await this.events.applyNegotiation(
        eventId,
        {
          participants: issued.map((invitation) => ({
            id: invitation.participantId,
            inviteTokenHash: invitation.hash,
            inviteTokenUsedAt: null,
          })),
        },
        manager,
      );
      await this.store.appendTransitions(
        [eventTransition(eventId, event.state, 'Sent', 'send', 'organizer', now)],
        manager,
      );
      return { event: await this.lock(eventId, manager), terms, expiresAt, issued };
    });

    await this.bus.sent({ eventId, actorId: actor.userId, state: 'Sent' });
    await this.scheduleInviteExpiry(eventId, outcome.expiresAt);
    const view = await this.present(outcome.event, outcome.terms);
    await this.invitations.dispatch(outcome.event, view, outcome.issued);
    await this.funnel.record('sent', {
      eventId,
      eventType: unlocked.type,
      properties: { participants: String(outcome.issued.length), scheme: previous.schemeCode },
    });
    return view;
  }

  /**
   * The apportionment table for a participant who has already been identified
   * — by a link token or by the session — so no second access check applies
   * (`CS-5`: the form shows the table).
   */
  async viewForParticipant(eventId: string): Promise<CostShareView> {
    const event = await this.loadNegotiable(eventId);
    return this.present(event, await this.store.termsFor(eventId));
  }

  /*
   * ------------------------------------------------------------------ answers
   */

  /**
   * A participant approves, rejects or counter-proposes (PDD §8.2), and the
   * event moves with the answers (§8.1): first accept → `PartiallyAccepted`,
   * all accepted → `Confirmed`, all rejected → `Cancelled`.
   *
   * Reached by P46's two forms — the link (`tokenHash`) and the app (session).
   * Everything that decides whether the answer counts is read **under the
   * event row lock**, in the order the link's refusals are specified: a spent
   * link (409 `invitation_used`), then an expired invitation (410), then an
   * event or invitation that takes no answer (409 `illegal_transition`). Any
   * answer spends the link, whichever way it arrived.
   */
  async respond(
    participantId: string,
    answer: ParticipantAnswer,
    options: RespondOptions = {},
  ): Promise<RespondOutcome> {
    const eventId = await this.events.eventOfParticipant(participantId);
    if (eventId === undefined) throw notFound('No such invitation.');
    // P47: a counter-proposal opens a window for the organizer's decision.
    const windowHours =
      answer.action === 'counter' ? await this.config.get('event.invite_expiry_hours', {}) : 0;

    const outcome = await this.dataSource.transaction(async (manager) => {
      const event = await this.lock(eventId, manager);
      const participant = event.participants.find((candidate) => candidate.id === participantId);
      if (participant === undefined) throw notFound('No such invitation.');
      const now = new Date();

      if (options.tokenHash !== undefined) {
        if (!participant.hasInviteToken) throw notFound('No such invitation.');
        if (participant.inviteTokenUsedAt !== null) {
          throw new CostShareRejectedError(
            'invitation_used',
            'This invitation link has already been used.',
            { status: participant.status },
          );
        }
      }
      if (invitationExpired(event, now)) {
        throw new CostShareRejectedError('invitation_expired', 'This invitation has expired.', {
          expiresAt: event.inviteExpiresAt?.toISOString() ?? null,
        });
      }
      if (event.state === 'Draft' || isTerminalEventState(event.state)) {
        throw illegal(`A ${event.state} event takes no answers.`, { state: event.state });
      }

      const maxRounds = Math.max(1, event.maxRounds ?? 1);
      const round =
        answer.action === 'counter' ? (await this.store.roundCount(participantId, manager)) + 1 : 1;
      if (round > maxRounds) {
        throw illegal('No counter-proposal rounds remain for this invitation.', {
          round,
          maxRounds,
        });
      }
      const move = nextParticipantState(participant.status, answer.action, { round, maxRounds });
      if (move === null) {
        throw illegal(`An invitation that is ${participant.status} cannot be answered again.`, {
          status: participant.status,
        });
      }

      const statuses = event.participants.map((candidate) =>
        candidate.id === participantId ? move.to : candidate.status,
      );
      const terms = await this.store.termsFor(eventId, manager);
      const deferred = terms !== undefined && schemeDefersApportionment(terms.schemeCode);
      const trigger = triggerForAnswers(event.state, statuses, deferred);
      const next = trigger === null ? null : nextEventState(event.state, trigger);
      const roundExpiresAt =
        answer.action === 'counter' ? new Date(now.getTime() + windowHours * MS_PER_HOUR) : null;
      const extendedExpiry = extendExpiry(event.inviteExpiresAt, roundExpiresAt);

      await this.events.applyNegotiation(
        eventId,
        {
          ...(next === null ? {} : { state: next }),
          ...(extendedExpiry === null ? {} : { inviteExpiresAt: extendedExpiry }),
          participants: [
            {
              id: participantId,
              status: move.to,
              respondedAt: now,
              ...(participant.hasInviteToken ? { inviteTokenUsedAt: now } : {}),
            },
          ],
        },
        manager,
      );
      const roundId =
        answer.action === 'counter'
          ? await this.store.openRound(
              {
                eventId,
                participantId,
                roundNo: round,
                proposedPct: answer.pct,
                proposedStartsAt: answer.startsAt,
                proposedVenueId: answer.venueId,
                expiresAt: roundExpiresAt ?? now,
              },
              manager,
            )
          : null;
      const log: NewTransition[] = [
        {
          eventId,
          subject: 'participant',
          participantId,
          fromState: participant.status,
          toState: move.to,
          trigger: answer.action,
          actorKind: 'participant',
          at: now,
        },
      ];
      if (next !== null && trigger !== null) {
        log.push(eventTransition(eventId, event.state, next, trigger, 'participant', now));
      }
      await this.store.appendTransitions(log, manager);
      return {
        state: next ?? event.state,
        status: move.to,
        confirmed: next === 'Confirmed',
        cancelled: next === 'Cancelled',
        actorId: participant.userId,
        roundId,
        roundExpiresAt,
        extendedExpiry,
        eventType: event.type,
      };
    });

    const { actorId } = outcome;
    if (outcome.extendedExpiry !== null) {
      await this.scheduleInviteExpiry(eventId, outcome.extendedExpiry);
    }
    if (outcome.roundId !== null && outcome.roundExpiresAt !== null) {
      await this.scheduleRoundExpiry({
        eventId,
        roundId: outcome.roundId,
        expiresAt: outcome.roundExpiresAt.toISOString(),
      });
    }
    await this.bus.responded({
      eventId,
      actorId,
      state: outcome.state,
      participantId,
      status: outcome.status,
    });
    if (outcome.confirmed) await this.bus.confirmed({ eventId, actorId, state: 'Confirmed' });
    const fact = { eventId, eventType: outcome.eventType };
    if (outcome.status === 'Accepted') await this.funnel.record('accepted', fact);
    if (outcome.status === 'CounterProposed') await this.funnel.record('counter_proposed', fact);
    if (outcome.confirmed) await this.funnel.record('confirmed', fact);
    if (outcome.cancelled) await this.funnel.record('cancelled', fact);
    return {
      eventId,
      participantId,
      state: outcome.state,
      status: outcome.status,
      roundId: outcome.roundId,
    };
  }

  /*
   * ------------------------------------------------------ cancel and expire
   */

  /**
   * The organizer cancelled the event (`event.cancelled`, PDD §8.1 "organizer
   * cancel"). Idempotent: a `Draft`, or an event already terminal, is left as is.
   * Answers whether the state moved.
   */
  async onEventCancelled(eventId: string): Promise<boolean> {
    const moved = await this.systemMove(eventId, 'organizer_cancel', 'organizer', () => true);
    if (moved !== null) await this.funnel.record('cancelled', { eventId, eventType: moved });
    return moved !== null;
  }

  /**
   * The delayed job fired (PDD §8.1 `invite_expiry_hours`). Answers whether
   * anything moved.
   *
   * P47: **a round whose own window has also passed lapses first**, exactly as
   * its `round-expiry` job would have lapsed it (participant `Rejected`, which
   * may cancel the event). A counter-proposal extends the event's expiry to its
   * window, so the two jobs are routinely due at the same instant, and the
   * outcome must not depend on which one BullMQ runs first. Whatever is still
   * pending after that closes as `expired` with the event (the participants keep
   * their statuses, q235), and the organizer is told.
   */
  async expire(job: InviteExpiryJob): Promise<boolean> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = await this.events.lockForNegotiation(job.eventId, manager);
      if (locked === undefined || !isNegotiable(locked)) return null;
      const expiresAt = locked.inviteExpiresAt;
      if (expiresAt?.toISOString() !== job.expiresAt) return null;
      const now = new Date();
      if (expiresAt.getTime() > now.getTime()) return null;
      // Rule 8: an accepted challenge waits on its game, not on its invitations.
      if (await this.awaitsGameResult(locked, manager)) return null;
      let event = locked;

      const lapsed: LapsedRound[] = [];
      for (const round of await this.store.pendingRoundsFor(job.eventId, manager)) {
        if (round.expiresAt.getTime() > now.getTime()) continue;
        // oxlint-disable-next-line no-await-in-loop
        lapsed.push(await this.lapseRound(manager, event, round, now));
        // oxlint-disable-next-line no-await-in-loop
        event = await this.lock(job.eventId, manager);
      }

      const next = nextEventState(event.state, 'invite_expired');
      if (next !== null) {
        await this.events.applyNegotiation(job.eventId, { state: next }, manager);
        await this.store.appendTransitions(
          [eventTransition(job.eventId, event.state, next, 'invite_expired', 'system', now)],
          manager,
        );
        for (const round of await this.store.pendingRoundsFor(job.eventId, manager)) {
          // oxlint-disable-next-line no-await-in-loop
          await this.store.decideRound(
            round.id,
            { status: 'expired', decidedBy: null, decidedAt: now },
            manager,
          );
        }
      }
      if (next === null && lapsed.length === 0) return null;
      return { eventType: event.type, lapsed, expired: next !== null };
    });
    if (outcome === null) return false;

    await this.announceLapses(job.eventId, outcome.eventType, outcome.lapsed);
    if (outcome.expired) {
      await this.funnel.record('expired', { eventId: job.eventId, eventType: outcome.eventType });
      await this.notifier.eventExpired(job.eventId, job.expiresAt);
    }
    return true;
  }

  /**
   * Lapse one pending round whose window has passed (P47, `round_expired`):
   * the round `expired`, its participant `CounterProposed → Rejected`, and the
   * event moved if that was the answer that decides it. Inside the caller's
   * event-locked transaction; the caller has checked the round is due.
   */
  async lapseRound(
    manager: EntityManager,
    event: NegotiationSnapshot & { readonly type: CostShareEventType },
    round: ProposalRoundRow,
    now: Date,
  ): Promise<LapsedRound> {
    await this.store.decideRound(
      round.id,
      { status: 'expired', decidedBy: null, decidedAt: now },
      manager,
    );
    const participant = event.participants.find((row) => row.id === round.participantId);
    const maxRounds = Math.max(1, event.maxRounds ?? 1);
    const move =
      participant === undefined || event.state === 'Draft' || isTerminalEventState(event.state)
        ? null
        : nextParticipantState(participant.status, 'round_expired', {
            round: Math.min(Math.max(1, round.roundNo), maxRounds),
            maxRounds,
          });
    if (participant === undefined || move === null) {
      return {
        roundId: round.id,
        participantId: round.participantId,
        moved: false,
        state: event.state,
      };
    }

    const statuses = event.participants.map((row) =>
      row.id === participant.id ? move.to : row.status,
    );
    const terms = await this.store.termsFor(event.eventId, manager);
    const deferred = terms !== undefined && schemeDefersApportionment(terms.schemeCode);
    const trigger = triggerForAnswers(event.state, statuses, deferred);
    const next = trigger === null ? null : nextEventState(event.state, trigger);
    await this.events.applyNegotiation(
      event.eventId,
      {
        ...(next === null ? {} : { state: next }),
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
    if (next !== null && trigger !== null) {
      log.push(eventTransition(event.eventId, event.state, next, trigger, 'system', now));
    }
    await this.store.appendTransitions(log, manager);
    return {
      roundId: round.id,
      participantId: participant.id,
      moved: true,
      state: next ?? event.state,
    };
  }

  /** After commit: the funnel and the notices for lapsed rounds. Never throws. */
  async announceLapses(
    eventId: string,
    eventType: CostShareEventType,
    lapsed: readonly LapsedRound[],
  ): Promise<void> {
    const fact = { eventId, eventType };
    for (const round of lapsed) {
      // oxlint-disable-next-line no-await-in-loop
      await this.funnel.record('round_expired', fact);
      if (!round.moved) continue;
      // oxlint-disable-next-line no-await-in-loop
      if (round.state === 'Cancelled') await this.funnel.record('cancelled', fact);
      // oxlint-disable-next-line no-await-in-loop
      await this.notifier.roundExpired({
        eventId,
        roundId: round.roundId,
        participantId: round.participantId,
        state: round.state,
      });
    }
  }

  /**
   * Enqueue the event-level expiry. Keyed on the event and the instant, so a
   * retry schedules once and a later extension schedules a second job — the
   * first then finds a different `invite_expires_at` and does nothing.
   */
  async scheduleInviteExpiry(eventId: string, expiresAt: Date): Promise<void> {
    const job: InviteExpiryJob = { eventId, expiresAt: expiresAt.toISOString() };
    await this.enqueue(
      INVITE_EXPIRY_JOB,
      job,
      `event:${eventId}:expiry:${job.expiresAt}`,
      expiresAt,
    );
  }

  /** Enqueue a round's lapse (P47). Keyed on the round and its window. */
  async scheduleRoundExpiry(job: RoundExpiryJob): Promise<void> {
    await this.enqueue(
      ROUND_EXPIRY_JOB,
      job,
      `round:${job.roundId}:expiry:${job.expiresAt}`,
      new Date(job.expiresAt),
    );
  }

  /*
   * ----------------------------------------------------------------- internal
   */

  /** Answers the event's kind when the state moved, `null` when it did not. */
  private async systemMove(
    eventId: string,
    trigger: EventStateTrigger,
    actorKind: TransitionActorKind,
    due: (event: NegotiationSnapshot) => boolean,
  ): Promise<CostShareEventType | null> {
    return this.dataSource.transaction(async (manager) => {
      const event = await this.events.lockForNegotiation(eventId, manager);
      if (event === undefined || !isCostShareEventType(event.type)) return null;
      const next = nextEventState(event.state, trigger);
      if (next === null || !due(event)) return null;

      const now = new Date();
      await this.events.applyNegotiation(eventId, { state: next }, manager);
      await this.store.appendTransitions(
        [eventTransition(eventId, event.state, next, trigger, actorKind, now)],
        manager,
      );
      return event.type;
    });
  }

  private async writeTerms(
    manager: EntityManager,
    event: NegotiationSnapshot,
    scheme: { readonly id: string; readonly code: EventCostShareRow['schemeCode'] },
    customShares: EventCostShareRow['customShares'],
    result: Extract<ApportionResult, { ok: true }>,
    estimate: CostEstimate,
    extra: {
      readonly plannedHeadcount: number | null;
      readonly state?: EventState;
      readonly inviteExpiresAt?: Date;
      readonly maxRounds?: number;
    },
  ): Promise<EventCostShareRow> {
    const { plannedHeadcount, ...negotiation } = extra;
    const pctOf = new Map(result.shares.map((share) => [share.party, share.pct]));
    const terms: Omit<EventCostShareRow, 'createdAt' | 'updatedAt'> = {
      eventId: event.eventId,
      schemeId: scheme.id,
      schemeCode: scheme.code,
      organizerSharePct: pctOf.get(ORGANIZER_PARTY) ?? null,
      customShares,
      computedCostMinor: String(estimate.computedMinor),
      overrideCostMinor: estimate.overrideMinor === null ? null : String(estimate.overrideMinor),
      otherCostMinor: estimate.otherCostMinor === null ? null : String(estimate.otherCostMinor),
      currency: estimate.currency,
      breakdown: estimate.lines,
      computedAt: new Date(),
      plannedHeadcount,
    };
    await this.store.saveTerms(terms, manager);
    await this.events.applyNegotiation(
      event.eventId,
      {
        ...negotiation,
        costSchemeId: scheme.id,
        estimatedCostMinor: estimate.effectiveMinor,
        participants: event.participants.map((participant) => ({
          id: participant.id,
          sharePct: pctOf.get(participant.id) ?? null,
        })),
      },
      manager,
    );
    return { ...terms, createdAt: new Date(), updatedAt: new Date() };
  }

  /**
   * The table. In `Draft` the shares and the estimate are live — recomputed
   * against today's list and prices, with whatever no longer adds up reported
   * in `errors`; after send they are what was sent.
   */
  private async present(
    event: NegotiationSnapshot & { readonly type: CostShareEventType },
    terms: EventCostShareRow | undefined,
  ): Promise<CostShareView> {
    const draft = event.state === 'Draft';
    let errors: CostShareFieldError[] = [];
    let pctOf = new Map<CostShareParty, number | null>([
      [ORGANIZER_PARTY, terms?.organizerSharePct ?? null],
      ...event.participants.map((p) => [p.id, p.sharePct] as [CostShareParty, number | null]),
    ]);

    // P52: the view carries the steps, so the form offers exactly what this check accepts.
    const steps = await this.config.get('costshare.pct_steps', {});

    let estimate: CostEstimate;
    if (draft) {
      estimate = await this.estimates.estimate(
        event,
        toNumber(terms?.overrideCostMinor ?? null),
        toNumber(terms?.otherCostMinor ?? null),
      );
      if (terms !== undefined) {
        const result = apportion({
          eventType: event.type,
          scheme: terms.schemeCode,
          parties: partiesOf(event),
          shares: terms.customShares ?? undefined,
          overrideProvided: false,
          steps,
          // TASK-143: the count is the Send checklist's to say, not an error
          // on a table that was just saved.
          requireParties: false,
        });
        if (result.ok) {
          pctOf = new Map(result.shares.map((share) => [share.party, share.pct]));
          errors = [
            ...sendableCost(terms, estimate),
            ...challengeAccountErrors(terms.schemeCode, event),
          ];
        } else {
          errors = [...result.errors];
        }
      }
    } else {
      const computed = toNumber(terms?.computedCostMinor ?? null) ?? 0;
      const override = toNumber(terms?.overrideCostMinor ?? null);
      const other = toNumber(terms?.otherCostMinor ?? null);
      const lines = terms?.breakdown ?? [];
      estimate = {
        currency: terms?.currency ?? event.currency,
        computedMinor: computed,
        complete: lines.every((line) => line.excluded === null),
        overrideMinor: override,
        otherCostMinor: other,
        effectiveMinor: estimateTotalMinor(computed, other, override),
        lines,
      };
    }

    const parties = partiesOf(event);
    const pcts = parties.map((party) => pctOf.get(party) ?? null);
    const amounts =
      errors.length === 0 &&
      pcts.every((pct): pct is number => pct !== null) &&
      pcts.reduce((sum, pct) => sum + pct, 0) === 100
        ? allocateMinor(estimate.effectiveMinor, pcts)
        : null;

    const byId = new Map(event.participants.map((participant) => [participant.id, participant]));
    const rows: ApportionmentRow[] = parties.map((party, index) => {
      const participant = party === ORGANIZER_PARTY ? undefined : byId.get(party);
      return {
        party,
        name: participant?.name ?? 'Organizer',
        role: participant === undefined ? 'organizer' : 'participant',
        status: participant?.status ?? null,
        pct: pcts[index] ?? null,
        amountMinor: amounts?.[index] ?? null,
      };
    });

    return {
      eventId: event.eventId,
      eventType: event.type,
      state: event.state,
      scheme: terms?.schemeCode ?? null,
      estimate,
      rows,
      errors: terms === undefined && draft ? [] : errors,
      inviteExpiresAt: event.inviteExpiresAt?.toISOString() ?? null,
      maxRounds: event.maxRounds,
      pctSteps: [...steps],
      plannedHeadcount: terms?.plannedHeadcount ?? null,
    };
  }

  /**
   * `date_event.require_match` over everybody still on a Date Event's list, as
   * field errors on each row (rule 7). A Meetup Event is not asked.
   */
  private async inviteeMatchErrors(
    event: NegotiationSnapshot & { readonly type: CostShareEventType },
  ): Promise<CostShareFieldError[]> {
    if (event.type !== 'date') return [];
    const errors: CostShareFieldError[] = [];
    for (const participant of invitees(event)) {
      // Sequential: a Date Event is two people, so this is one question.
      // oxlint-disable-next-line no-await-in-loop
      const decision = await this.matches.decide({
        organizerUserId: event.organizerUserId,
        inviteeUserId: participant.userId,
      });
      if (!decision.allowed) {
        errors.push({
          field: 'participants',
          code: 'invitee_not_a_match',
          message: DATE_EVENT_INVITEE_REFUSAL_MESSAGES[decision.reason],
          party: participant.id,
        });
      }
    }
    return errors;
  }

  /**
   * Rule 8: every remaining invitee accepted under a scheme whose shares a game
   * decides. Read under the caller's lock.
   */
  private async awaitsGameResult(
    event: NegotiationSnapshot,
    manager: EntityManager,
  ): Promise<boolean> {
    if (event.state !== 'PartiallyAccepted') return false;
    const terms = await this.store.termsFor(event.eventId, manager);
    if (terms === undefined || !schemeDefersApportionment(terms.schemeCode)) return false;
    const remaining = invitees(event);
    return (
      remaining.length > 0 && remaining.every((participant) => participant.status === 'Accepted')
    );
  }

  private async enqueue(
    name: typeof INVITE_EXPIRY_JOB | typeof ROUND_EXPIRY_JOB,
    job: InviteExpiryJob | RoundExpiryJob,
    idempotencyKey: string,
    at: Date,
  ): Promise<void> {
    try {
      await this.queues.add(COSTSHARE_QUEUE, name, job, {
        idempotencyKey,
        delay: Math.max(0, at.getTime() - Date.now()),
      });
    } catch (error) {
      // The move has committed; an unscheduled expiry leaves the event or round
      // open, which the organizer can still decide or cancel. Loud, because
      // nothing else will notice.
      this.logger.error(
        `could not schedule ${name} for ${job.eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async loadNegotiable(
    eventId: string,
    manager?: EntityManager,
  ): Promise<NegotiationSnapshot & { readonly type: CostShareEventType }> {
    const event = await this.events.snapshot(eventId, manager);
    if (event === undefined || !isNegotiable(event)) throw notFound();
    return event;
  }

  private async loadEditable(
    userId: string,
    eventId: string,
  ): Promise<NegotiationSnapshot & { readonly type: CostShareEventType }> {
    const event = await this.loadNegotiable(eventId);
    if (!(await this.events.editableBy(userId, eventId))) throw notFound();
    return event;
  }

  private async lock(
    eventId: string,
    manager: EntityManager,
  ): Promise<NegotiationSnapshot & { readonly type: CostShareEventType }> {
    const event = await this.events.lockForNegotiation(eventId, manager);
    if (event === undefined || !isNegotiable(event)) throw notFound();
    return event;
  }
}

/*
 * ---------------------------------------------------------------- pure helpers
 */

export function isNegotiable(
  event: NegotiationSnapshot,
): event is NegotiationSnapshot & { readonly type: CostShareEventType } {
  return isCostShareEventType(event.type);
}

/** The organizer, then every participant who has not rejected, in list order. */
export function partiesOf(event: NegotiationSnapshot): CostShareParty[] {
  return [ORGANIZER_PARTY, ...invitees(event).map((participant) => participant.id)];
}

/** Everybody on the list who is not the organizer and has not rejected. */
function invitees(event: NegotiationSnapshot): NegotiationSnapshot['participants'] {
  return event.participants.filter(
    (participant) =>
      participant.status !== 'Rejected' &&
      (participant.userId === null || participant.userId !== event.organizerUserId),
  );
}

/**
 * Rule 7's first half: under the RPS Challenge every invitee is an account,
 * because the game's two seats are accounts (`RPS-1`, PDD §9.1).
 */
/**
 * TASK-222 (PRD §12 q1341 B, q1342): a Meetup with no venue whose guests share
 * the cost pays its organizer, so Send waits until the organizer's payout
 * account can receive money — the q462 rule, asked before anybody agrees to
 * pay. Nothing is asked when the switch is off (or absent), for a Date Event,
 * for a venue's event, or when the organizer covers everything.
 */
export async function organizerPayoutErrors(
  event: Pick<NegotiationSnapshot, 'type' | 'venueBusinessId' | 'organizerUserId'>,
  scheme: CostShareScheme,
  flags: Pick<FlagsService, 'isOn'> | undefined,
  payouts: Pick<PayoutAccountsPort, 'payableAccount'> | undefined,
): Promise<CostShareFieldError[]> {
  const organizer = event.organizerUserId;
  if (
    event.type !== 'meetup' ||
    event.venueBusinessId !== null ||
    organizer === null ||
    scheme === 'ORGANIZER_ALL' ||
    flags === undefined ||
    payouts === undefined
  ) {
    return [];
  }
  if (!(await flags.isOn('meetup_organizer_payee', { userId: organizer }))) return [];
  if ((await payouts.payableAccount('user', organizer)) !== null) return [];
  return [
    {
      field: 'payout',
      code: 'payout_account_required',
      message: 'With no venue, the guests pay you. Set up your payout account before you send.',
    },
  ];
}

export function challengeAccountErrors(
  scheme: CostShareScheme,
  event: NegotiationSnapshot,
): CostShareFieldError[] {
  if (scheme !== 'RPS_CHALLENGE') return [];
  return invitees(event)
    .filter((participant) => participant.userId === null)
    .map((participant) => ({
      field: 'participants',
      code: 'invitee_needs_account' as const,
      message:
        'A Rock-Paper-Scissors challenge can only be sent to somebody with a JEIGER account.',
      party: participant.id,
    }));
}

/**
 * The cost half of "may this be sent". A total that understates — a line that
 * could not be priced — needs the organizer's own figure (their other costs,
 * TASK-230, or an override from before it), except under the RPS Challenge,
 * which takes no cost input at all and whose loser pays the real bill.
 */
function sendableCost(
  terms: Pick<EventCostShareRow, 'schemeCode'>,
  estimate: CostEstimate,
): CostShareFieldError[] {
  if (schemeHidesCostInputs(terms.schemeCode)) return [];
  if (estimate.complete || estimate.overrideMinor !== null || estimate.otherCostMinor !== null) {
    return [];
  }
  return [
    {
      field: 'otherCostMinor',
      code: 'no_cost',
      message:
        'Some prices could not be used. Add what they come to under Other costs (0 if nothing).',
    },
  ];
}

export function eventTransition(
  eventId: string,
  from: EventState,
  to: EventState,
  trigger: EventStateTrigger,
  actorKind: TransitionActorKind,
  at: Date,
): NewTransition {
  return {
    eventId,
    subject: 'event',
    participantId: null,
    fromState: from,
    toState: to,
    trigger,
    actorKind,
    at,
  };
}

/**
 * The later of the event's expiry and a window that has just opened, or `null`
 * when the event's expiry already covers it (P47, ADR-055 §5). A negotiation
 * step that asks somebody to act gives them a whole window, so the event-level
 * expiry moves out to meet it — bounded, because rounds are.
 */
export function extendExpiry(current: Date | null, window: Date | null): Date | null {
  if (window === null) return null;
  if (current !== null && current.getTime() >= window.getTime()) return null;
  return window;
}

export function participantTransition(
  eventId: string,
  participantId: string,
  from: EventParticipantStatus,
  to: EventParticipantStatus,
  trigger: NewTransition['trigger'],
  actorKind: TransitionActorKind,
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

/** Past `invite_expires_at`, or already moved to `Expired` by the job. */
export function invitationExpired(event: NegotiationSnapshot, now: Date): boolean {
  if (event.state === 'Expired') return true;
  return event.inviteExpiresAt !== null && event.inviteExpiresAt.getTime() <= now.getTime();
}

export function assertKind(event: NegotiationSnapshot, eventType: CostShareEventType): void {
  if (event.type !== eventType) {
    throw new CostShareRejectedError(
      'invalid',
      `This is a ${event.type} event, not a ${eventType} one.`,
      {
        errors: [
          {
            field: 'eventType',
            code: 'unexpected_input',
            message: `This is a ${event.type} event.`,
          },
        ],
      },
    );
  }
}

function assertDraft(state: EventState): void {
  if (state !== 'Draft') {
    throw illegal('The cost share is fixed once the invitations have been sent.', { state });
  }
}

function assertMove(state: EventState, trigger: EventStateTrigger): void {
  if (nextEventState(state, trigger) === null) {
    throw illegal(`A ${state} event cannot be ${trigger === 'send' ? 'sent' : trigger}.`, {
      state,
      trigger,
    });
  }
}

function assertPublished(event: NegotiationSnapshot): void {
  if (event.status !== 'published') {
    throw illegal('Publish the event before sending the invitations.', { status: event.status });
  }
}

export function configContext(context: EntitlementContext): ConfigContext {
  return context.country === undefined ? {} : { region: context.country };
}

export function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

export function notFound(message = 'No such event.'): CostShareRejectedError {
  return new CostShareRejectedError('not_found', message);
}

export function illegal(message: string, details: Record<string, unknown>): CostShareRejectedError {
  return new CostShareRejectedError('illegal_transition', message, details);
}

export function invalid(errors: readonly CostShareFieldError[]): CostShareRejectedError {
  return new CostShareRejectedError('invalid', errors[0]?.message ?? 'The cost share is invalid.', {
    errors,
  });
}
