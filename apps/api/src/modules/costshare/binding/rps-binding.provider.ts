/**
 * `RPS_BINDING`'s implementation — the cost share's half of `RPS-5` and of
 * PDD §9.2's fallback (P58, ADR-066).
 *
 * The game hands over a winner and a loser; everything below is this module's
 * own rule, written with this module's own machinery: `lockForNegotiation` for
 * the event row, `nextEventState` for the move, `saveTerms` for the row, and
 * `applyNegotiation` for the columns `modules/event` owns.
 *
 * ## A decided game rewrites the scheme, because `RPS_CHALLENGE` *means* undecided
 *
 * `apportion()` returns `share_pct = null` under `RPS_CHALLENGE` — "bound after
 * the game" — and this is that binding. It would read better for the scheme to
 * stay `RPS_CHALLENGE` so the row still says *a game decided this*, and that is
 * what this provider did first. The database refused it, and was right to:
 * `event_cost_shares_deferred_check` is
 * `(scheme_code = 'RPS_CHALLENGE') = (organizer_share_pct IS NULL)`, so the code
 * does not record how the cost was decided — it records **whether it has been**.
 * A row saying `RPS_CHALLENGE` with a concrete 0/100 in it would be a row
 * claiming to be waiting for a game that had already finished.
 *
 * So a result becomes `CUSTOM` with the split in `custom_shares_json`, exactly
 * as an approved percentage counter-proposal does (P47), and a fallback becomes
 * `FIFTY_FIFTY` because PDD §9.2 says the event falls back to it. *That a game
 * decided it* is recorded where it belongs and cannot be overwritten: the
 * `rps_resolved` row in the append-only transition log, and the `rps_games` row
 * itself.
 *
 * `custom_shares_json` is non-null **iff** the scheme is `CUSTOM`
 * (`event_cost_shares_custom_inputs_check`), so the fallback clears it.
 *
 * ## Both are idempotent
 *
 * A delayed job may be redelivered, and the outage sweep may reach a game the
 * deadline job decided a moment earlier. Each method re-reads under the lock and
 * reports `applied: false` with the state it found, rather than refusing: the
 * caller's work is done either way, and a throw would dead-letter a job that
 * had nothing left to do. The rewritten scheme is the marker: once a result or
 * a fallback has bound, the scheme is no longer `RPS_CHALLENGE`.
 *
 * ## TASK-211: a result proposes, and the loser confirms
 *
 * Owner D1 (PRD §12 q1335): the result is non-binding, and nobody is charged
 * because of it without the loser's confirmation. So neither method moves the
 * event any more. Each writes the proposed shares, asks the question(s) in
 * `rps_payment_confirmations`, and re-arms the event's expiry from now; the
 * event stays `PartiallyAccepted`. `RpsPaymentService` takes the answers, and
 * `confirm` fires the `rps_resolved` a result used to fire here — so
 * `decidedByRps`, the `commission_rps` stream and settlement are unchanged.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  isCostShareEventType,
  ORGANIZER_PARTY,
  RPS_LOSER_PERCENT,
  type EventState,
  type RpsFallbackReason,
} from '@jeiger/contracts';

import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { EventFunnelRecorder } from '../../analytics/event-funnel.recorder.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CostShareEvents } from '../cost-share.events.js';
import { CostShareStore, type NewRpsPaymentQuestion } from '../cost-share.store.js';
import { eventTransition, NegotiationService } from '../negotiation/negotiation.service.js';
import { nextEventState } from '../engine/event-state-machine.js';
import {
  SchemeCatalogueMissingError,
  type RpsBindingPort,
  type RpsBindingResult,
} from './rps-binding.port.js';

@Injectable()
export class RpsBindingProvider implements RpsBindingPort {
  private readonly logger = new Logger(RpsBindingProvider.name);

  constructor(
    private readonly store: CostShareStore,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly bus: CostShareEvents,
    private readonly funnel: EventFunnelRecorder,
    private readonly config: ConfigStore,
    private readonly negotiation: NegotiationService,
  ) {}

  /** See the port. After commit; a Date Event is the only kind a game decides. */
  async announceConfirmed(eventId: string): Promise<void> {
    await this.bus.confirmed({ eventId, actorId: null, state: 'Confirmed' });
    await this.funnel.record('confirmed', {
      eventId,
      eventType: 'date',
      properties: { decidedBy: 'rps' },
    });
  }

  async awaitsGame(eventId: string, manager?: EntityManager): Promise<boolean> {
    const terms = await this.store.termsFor(eventId, manager);
    return terms?.schemeCode === 'RPS_CHALLENGE';
  }

  async bindResult(
    input: {
      readonly eventId: string;
      readonly winnerUserId: string;
      readonly loserUserId: string;
    },
    manager: EntityManager,
  ): Promise<RpsBindingResult> {
    const event = await this.events.lockForNegotiation(input.eventId, manager);
    if (event === undefined || !isCostShareEventType(event.type)) {
      return { state: 'Cancelled', applied: false };
    }

    const terms = await this.store.termsFor(input.eventId, manager);
    if (terms === undefined || terms.schemeCode !== 'RPS_CHALLENGE') {
      // The organizer changed the scheme while the game was running, or a
      // redelivered job arrived after a fallback. Either way there is nothing
      // for a game result to bind to, and overwriting would be worse than
      // doing nothing.
      this.logger.warn(
        `rps result for event ${input.eventId} ignored: scheme is ${terms?.schemeCode ?? 'unset'}`,
      );
      return { state: event.state, applied: false };
    }

    const shares = rpsShares(event, input.winnerUserId, input.loserUserId, RPS_LOSER_PERCENT);
    if (shares === null) {
      this.logger.error(
        `rps result for event ${input.eventId} names ${input.winnerUserId}/${input.loserUserId}, ` +
          'who are not this event’s two parties',
      );
      return { state: event.state, applied: false };
    }

    const custom = await this.store.schemeByCode(event.type, 'CUSTOM');
    if (custom === undefined) {
      // Seeded by `db:seed` for every cost-share event type; a missing row is an
      // unseeded deployment, worth failing loudly rather than leaving the event
      // unconfirmable with no explanation.
      throw new SchemeCatalogueMissingError(event.type, 'CUSTOM');
    }

    return this.propose(
      event,
      { ...shares, scheme: { id: custom.id, code: 'CUSTOM' } },
      [
        {
          eventId: event.eventId,
          userId: input.loserUserId,
          kind: 'result',
          loserUserId: input.loserUserId,
          loserPct: RPS_LOSER_PERCENT,
        },
      ],
      manager,
    );
  }

  async fallBackToFiftyFifty(
    input: { readonly eventId: string; readonly reason: RpsFallbackReason },
    manager: EntityManager,
  ): Promise<RpsBindingResult> {
    const event = await this.events.lockForNegotiation(input.eventId, manager);
    if (event === undefined || !isCostShareEventType(event.type)) {
      return { state: 'Cancelled', applied: false };
    }

    const terms = await this.store.termsFor(input.eventId, manager);
    if (terms === undefined || terms.schemeCode !== 'RPS_CHALLENGE') {
      return { state: event.state, applied: false };
    }

    const fiftyFifty = await this.store.schemeByCode(event.type, 'FIFTY_FIFTY');
    if (fiftyFifty === undefined) {
      // The catalogue is seeded by `db:seed`; a missing row is a deployment
      // that has not been seeded, which is worth failing loudly rather than
      // silently leaving the event unconfirmable.
      throw new SchemeCatalogueMissingError(event.type, 'FIFTY_FIFTY');
    }

    /*
     * Fifty-fifty over the two parties of a Date Event: the organizer and the
     * one invitee (`DATE_EVENT_PARTY_SIZE`). The percentages are written rather
     * than recomputed through `apportion` because the event is past `Draft` and
     * `present()` reads stored shares there. TASK-211: both are asked, and the
     * event confirms only when both say yes.
     */
    const half = 50;
    const parties = [
      event.organizerUserId,
      ...event.participants.map((participant) => participant.userId),
    ].filter((userId): userId is string => userId !== null);
    return this.propose(
      event,
      {
        organizerPct: half,
        participants: event.participants.map((participant) => ({
          id: participant.id,
          sharePct: half,
        })),
        scheme: { id: fiftyFifty.id, code: 'FIFTY_FIFTY' },
      },
      parties.map((userId) => ({
        eventId: event.eventId,
        userId,
        kind: 'fallback' as const,
        loserUserId: null,
        loserPct: half,
      })),
      manager,
      input.reason,
    );
  }

  /** See the port. After commit; never throws. */
  async scheduleAnswerExpiry(eventId: string, answerBy: Date): Promise<void> {
    await this.negotiation.scheduleInviteExpiry(eventId, answerBy);
  }

  /**
   * TASK-211: write a split the loser picked (or the result's own 100/0) as
   * the event's shares. Inside the caller's event-locked transaction. The
   * scheme is `CUSTOM`, as any decided game's is; `null` when the two user ids
   * are not the event's parties.
   */
  async writeSplit(
    event: NegotiationSnapshot,
    split: {
      readonly winnerUserId: string;
      readonly loserUserId: string;
      readonly loserPct: number;
    },
    manager: EntityManager,
  ): Promise<boolean> {
    if (!isCostShareEventType(event.type)) return false;
    const shares = rpsShares(event, split.winnerUserId, split.loserUserId, split.loserPct);
    if (shares === null) return false;
    const custom = await this.store.schemeByCode(event.type, 'CUSTOM');
    if (custom === undefined) throw new SchemeCatalogueMissingError(event.type, 'CUSTOM');
    await this.writeShares(
      event,
      { ...shares, scheme: { id: custom.id, code: 'CUSTOM' } },
      manager,
    );
    return true;
  }

  /**
   * TASK-211: everybody asked said yes, so the event confirms — the `rps_resolved`
   * a result fired directly before (`PartiallyAccepted → Confirmed`, PRD §12
   * q236). Inside the caller's event-locked transaction. Answers whether the
   * state moved; announce with `announceConfirmed` after commit.
   */
  async confirm(event: NegotiationSnapshot, manager: EntityManager): Promise<boolean> {
    const next: EventState | null = nextEventState(event.state, 'rps_resolved');
    if (next === null) return false;
    await this.events.applyNegotiation(event.eventId, { state: next }, manager);
    await this.store.appendTransitions(
      [eventTransition(event.eventId, event.state, next, 'rps_resolved', 'system', new Date())],
      manager,
    );
    this.logger.log(`event ${event.eventId} confirmed by the rps payer's yes`);
    return true;
  }

  /**
   * Write the proposed shares, ask the question(s), and re-arm the event's
   * expiry from now (`event.invite_expiry_hours`). The event stays
   * `PartiallyAccepted`: nothing confirms, and so nothing settles, until
   * everybody asked says yes (TASK-211, PRD §12 q1338).
   */
  private async propose(
    event: NegotiationSnapshot,
    shares: Shares & {
      readonly scheme: { readonly id: string; readonly code: 'CUSTOM' | 'FIFTY_FIFTY' };
    },
    questions: readonly NewRpsPaymentQuestion[],
    manager: EntityManager,
    fallbackReason?: RpsFallbackReason,
  ): Promise<RpsBindingResult> {
    if (event.state !== 'PartiallyAccepted') {
      // Already `Confirmed` (a redelivered job), or `Cancelled`/`Expired` while
      // the game ran. The shares are not rewritten in either case.
      return { state: event.state, applied: false };
    }

    const now = new Date();
    const hours = await this.config.get('event.invite_expiry_hours', {});
    const answerBy = new Date(now.getTime() + hours * MS_PER_HOUR);

    await this.writeShares(event, shares, manager);
    await this.events.applyNegotiation(event.eventId, { inviteExpiresAt: answerBy }, manager);
    await this.store.askPayment(questions, now, manager);

    this.logger.log(
      `event ${event.eventId}: ${fallbackReason === undefined ? 'rps result' : `rps fallback (${fallbackReason})`} ` +
        `proposed; asking ${String(questions.length)} until ${answerBy.toISOString()}`,
    );
    return { state: event.state, applied: true, answerBy };
  }

  /** The terms row and the participants' shares; never the state. */
  private async writeShares(
    event: NegotiationSnapshot,
    shares: Shares & {
      readonly scheme: { readonly id: string; readonly code: 'CUSTOM' | 'FIFTY_FIFTY' };
    },
    manager: EntityManager,
  ): Promise<void> {
    const terms = await this.store.termsFor(event.eventId, manager);
    if (terms !== undefined) {
      await this.store.saveTerms(
        {
          ...terms,
          schemeId: shares.scheme.id,
          schemeCode: shares.scheme.code,
          organizerSharePct: shares.organizerPct,
          // Non-null iff the scheme is `CUSTOM` — the table's own rule.
          customShares:
            shares.scheme.code === 'CUSTOM'
              ? [
                  { party: ORGANIZER_PARTY, pct: shares.organizerPct },
                  ...shares.participants.map((share) => ({
                    party: share.id,
                    pct: share.sharePct,
                  })),
                ]
              : null,
        },
        manager,
      );
    }

    await this.events.applyNegotiation(
      event.eventId,
      {
        costSchemeId: shares.scheme.id,
        participants: shares.participants.map((share) => ({
          id: share.id,
          sharePct: share.sharePct,
        })),
      },
      manager,
    );
  }
}

interface Shares {
  readonly organizerPct: number;
  readonly participants: readonly { readonly id: string; readonly sharePct: number }[];
}

const MS_PER_HOUR = 3_600_000;

/**
 * Which party pays what, given who lost and the loser's share.
 *
 * `null` when the two user ids are not this event's parties — a game bound to
 * the wrong event, which is a bug worth refusing rather than a share worth
 * writing.
 */
export function rpsShares(
  event: NegotiationSnapshot,
  winnerUserId: string,
  loserUserId: string,
  loserPct: number,
): Shares | null {
  const organizerLost = event.organizerUserId === loserUserId;
  const organizerWon = event.organizerUserId === winnerUserId;
  if (!organizerLost && !organizerWon) return null;

  const otherUserId = organizerLost ? winnerUserId : loserUserId;
  const hasOther = event.participants.some((participant) => participant.userId === otherUserId);
  if (!hasOther) return null;

  const winnerPct = 100 - loserPct;
  return {
    organizerPct: organizerLost ? loserPct : winnerPct,
    participants: event.participants.map((participant) => ({
      id: participant.id,
      sharePct: participant.userId === loserUserId ? loserPct : winnerPct,
    })),
  };
}
