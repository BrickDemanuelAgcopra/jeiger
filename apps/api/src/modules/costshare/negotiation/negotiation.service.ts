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
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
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
import { ConfigStore } from '../../config/config-store.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import { CostShareEvents } from '../cost-share.events.js';
import { CostShareStore, type NewTransition } from '../cost-share.store.js';
import { allocateMinor, apportion, type ApportionResult } from '../engine/apportion.js';
import { nextEventState, triggerForAnswers } from '../engine/event-state-machine.js';
import { nextParticipantState } from '../engine/participant-state-machine.js';
import type { EventCostShareRow } from '../entities/cost-share.entity.js';
import { EstimateService } from '../estimate/estimate.service.js';
import {
  InvitationDispatcher,
  type IssuedInvitation,
} from '../invitations/invitation-dispatcher.service.js';
import { mintInvitationToken } from '../invitations/invitation-token.js';
import { SchemeCatalogService, toSchemeOption } from '../schemes/scheme-catalog.service.js';

export const COSTSHARE_QUEUE = 'costshare' as const;
export const INVITE_EXPIRY_JOB = 'invite-expiry';

export interface InviteExpiryJob {
  readonly eventId: string;
  /** ISO. The expiry the job was scheduled for; a different one on the row makes it stale. */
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
    const overrideMinor = schemeHidesCostInputs(input.scheme)
      ? null
      : input.estimatedCostOverrideMinor === undefined
        ? toNumber(previous?.overrideCostMinor ?? null)
        : input.estimatedCostOverrideMinor;

    const saved = await this.dataSource.transaction(async (manager) => {
      const event = await this.lock(eventId, manager);
      assertDraft(event.state);

      const result = apportion({
        eventType: unlocked.type,
        scheme: input.scheme,
        parties: partiesOf(event),
        shares: input.shares,
        overrideProvided: input.estimatedCostOverrideMinor != null,
        steps,
      });
      if (!result.ok) throw invalid(result.errors);

      const estimate = await this.estimates.estimate(event, overrideMinor);
      const terms = await this.writeTerms(
        manager,
        event,
        { id: scheme.id, code: scheme.code },
        input.scheme === 'CUSTOM' ? [...(input.shares ?? [])] : null,
        result,
        estimate,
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
      const estimate = await this.estimates.estimate(event, toNumber(previous.overrideCostMinor));
      const errors = [...(result.ok ? [] : result.errors), ...sendableCost(previous, estimate)];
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
        { state: 'Sent', inviteExpiresAt: expiresAt, maxRounds },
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
    await this.scheduleExpiry(eventId, outcome.expiresAt);
    const view = await this.present(outcome.event, outcome.terms);
    await this.invitations.dispatch(outcome.event, view, outcome.issued);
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

      await this.events.applyNegotiation(
        eventId,
        {
          ...(next === null ? {} : { state: next }),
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
        actorId: participant.userId,
        roundId,
      };
    });

    const { actorId } = outcome;
    await this.bus.responded({
      eventId,
      actorId,
      state: outcome.state,
      participantId,
      status: outcome.status,
    });
    if (outcome.confirmed) await this.bus.confirmed({ eventId, actorId, state: 'Confirmed' });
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
    return this.systemMove(eventId, 'organizer_cancel', 'organizer', () => true);
  }

  /** The delayed job fired (PDD §8.1 `invite_expiry_hours`). Answers whether the state moved. */
  async expire(job: InviteExpiryJob): Promise<boolean> {
    return this.systemMove(job.eventId, 'invite_expired', 'system', (event) => {
      if (event.inviteExpiresAt === null) return false;
      if (event.inviteExpiresAt.toISOString() !== job.expiresAt) return false;
      return event.inviteExpiresAt.getTime() <= Date.now();
    });
  }

  /*
   * ----------------------------------------------------------------- internal
   */

  private async systemMove(
    eventId: string,
    trigger: EventStateTrigger,
    actorKind: TransitionActorKind,
    due: (event: NegotiationSnapshot) => boolean,
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const event = await this.events.lockForNegotiation(eventId, manager);
      if (event === undefined || !isCostShareEventType(event.type)) return false;
      const next = nextEventState(event.state, trigger);
      if (next === null || !due(event)) return false;

      const now = new Date();
      await this.events.applyNegotiation(eventId, { state: next }, manager);
      await this.store.appendTransitions(
        [eventTransition(eventId, event.state, next, trigger, actorKind, now)],
        manager,
      );
      return true;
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
      readonly state?: EventState;
      readonly inviteExpiresAt?: Date;
      readonly maxRounds?: number;
    } = {},
  ): Promise<EventCostShareRow> {
    const pctOf = new Map(result.shares.map((share) => [share.party, share.pct]));
    const terms: Omit<EventCostShareRow, 'createdAt' | 'updatedAt'> = {
      eventId: event.eventId,
      schemeId: scheme.id,
      schemeCode: scheme.code,
      organizerSharePct: pctOf.get(ORGANIZER_PARTY) ?? null,
      customShares,
      computedCostMinor: String(estimate.computedMinor),
      overrideCostMinor: estimate.overrideMinor === null ? null : String(estimate.overrideMinor),
      currency: estimate.currency,
      breakdown: estimate.lines,
      computedAt: new Date(),
    };
    await this.store.saveTerms(terms, manager);
    await this.events.applyNegotiation(
      event.eventId,
      {
        ...extra,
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

    let estimate: CostEstimate;
    if (draft) {
      estimate = await this.estimates.estimate(event, toNumber(terms?.overrideCostMinor ?? null));
      if (terms !== undefined) {
        const steps = await this.config.get('costshare.pct_steps', {});
        const result = apportion({
          eventType: event.type,
          scheme: terms.schemeCode,
          parties: partiesOf(event),
          shares: terms.customShares ?? undefined,
          overrideProvided: false,
          steps,
        });
        if (result.ok) {
          pctOf = new Map(result.shares.map((share) => [share.party, share.pct]));
          errors = sendableCost(terms, estimate);
        } else {
          errors = [...result.errors];
        }
      }
    } else {
      const computed = toNumber(terms?.computedCostMinor ?? null) ?? 0;
      const override = toNumber(terms?.overrideCostMinor ?? null);
      const lines = terms?.breakdown ?? [];
      estimate = {
        currency: terms?.currency ?? event.currency,
        computedMinor: computed,
        complete: lines.every((line) => line.excluded === null),
        overrideMinor: override,
        effectiveMinor: override ?? computed,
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
    };
  }

  private async scheduleExpiry(eventId: string, expiresAt: Date): Promise<void> {
    const job: InviteExpiryJob = { eventId, expiresAt: expiresAt.toISOString() };
    try {
      await this.queues.add(COSTSHARE_QUEUE, INVITE_EXPIRY_JOB, job, {
        idempotencyKey: `event:${eventId}:expiry:${job.expiresAt}`,
        delay: Math.max(0, expiresAt.getTime() - Date.now()),
      });
    } catch (error) {
      // The event is sent; an unscheduled expiry leaves it open, which the
      // organizer can still cancel. Loud, because nothing else will notice.
      this.logger.error(
        `could not schedule invitation expiry for ${eventId}: ` +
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

function isNegotiable(
  event: NegotiationSnapshot,
): event is NegotiationSnapshot & { readonly type: CostShareEventType } {
  return isCostShareEventType(event.type);
}

/** The organizer, then every participant who has not rejected, in list order. */
export function partiesOf(event: NegotiationSnapshot): CostShareParty[] {
  return [
    ORGANIZER_PARTY,
    ...event.participants
      .filter(
        (participant) =>
          participant.status !== 'Rejected' &&
          (participant.userId === null || participant.userId !== event.organizerUserId),
      )
      .map((participant) => participant.id),
  ];
}

/**
 * The cost half of "may this be sent". A total that understates — a line that
 * could not be priced — needs the organizer's own figure, except under the RPS
 * Challenge, which takes no cost input at all and whose loser pays the real bill.
 */
function sendableCost(
  terms: Pick<EventCostShareRow, 'schemeCode'>,
  estimate: CostEstimate,
): CostShareFieldError[] {
  if (schemeHidesCostInputs(terms.schemeCode)) return [];
  if (estimate.complete || estimate.overrideMinor !== null) return [];
  return [
    {
      field: 'estimatedCostOverrideMinor',
      code: 'no_cost',
      message: 'Some prices could not be used. Enter the estimated cost yourself.',
    },
  ];
}

function eventTransition(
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

/** Past `invite_expires_at`, or already moved to `Expired` by the job. */
export function invitationExpired(event: NegotiationSnapshot, now: Date): boolean {
  if (event.state === 'Expired') return true;
  return event.inviteExpiresAt !== null && event.inviteExpiresAt.getTime() <= now.getTime();
}

function assertKind(event: NegotiationSnapshot, eventType: CostShareEventType): void {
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

function configContext(context: EntitlementContext): ConfigContext {
  return context.country === undefined ? {} : { region: context.country };
}

function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function notFound(message = 'No such event.'): CostShareRejectedError {
  return new CostShareRejectedError('not_found', message);
}

function illegal(message: string, details: Record<string, unknown>): CostShareRejectedError {
  return new CostShareRejectedError('illegal_transition', message, details);
}

function invalid(errors: readonly CostShareFieldError[]): CostShareRejectedError {
  return new CostShareRejectedError('invalid', errors[0]?.message ?? 'The cost share is invalid.', {
    errors,
  });
}
