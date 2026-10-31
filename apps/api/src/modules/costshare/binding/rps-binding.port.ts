/**
 * `RPS_BINDING` — what a decided game asks the cost share to record
 * (`RPS-5`, PDD §9.1's "Result → cost-share binding"; P58, ADR-066).
 *
 * The `EVENT_NEGOTIATION` split, one module further along: **the game decides
 * who lost, cost share decides what that costs.** `modules/game` knows nothing
 * about apportionment, schemes or the event state machine; it knows a winner
 * and a loser, and it says so through these two methods.
 *
 * The port is declared and implemented **here**, in the module that owns the
 * columns, for the reason P45 established: a module that must decide what goes
 * into another module's columns gets a write port *from the owner*, and the
 * owner keeps the rule. If `modules/game` wrote `event_participants.share_pct`
 * itself there would be two apportionment engines, and the second one would be
 * the one charging a card.
 *
 * ## Why two methods and not one with a flag
 *
 * They are different events with different causes. `bindResult` is a match
 * somebody won (`RPS-5`: winner 0%, loser 100%). `fallBackToFiftyFifty` is PDD
 * §9.2's availability rule — nobody won, the game server was unreachable for
 * `rps.outage_grace_minutes`, and the event confirms anyway on a different
 * scheme so that "event confirmation never blocks on the game". A single method
 * taking `winner: string | null` would make those one thing with a null in it,
 * and the notification, the audit line and the scheme all differ.
 *
 * ## Both are idempotent
 *
 * A delayed job may be redelivered and the outage sweep may reach a game the
 * deadline job just decided. Each implementation re-reads the event under its
 * own lock and returns the state it finds if the binding has already happened,
 * rather than refusing — the caller's job is done either way.
 */

import type { EntityManager } from 'typeorm';
import type { EventState, RpsFallbackReason } from '@jeiger/contracts';

export interface RpsBindingResult {
  /**
   * The event's state after the binding. Since TASK-211 a binding never moves
   * it: the event stays `PartiallyAccepted` until the loser (or, after a
   * fallback, both people) confirm.
   */
  readonly state: EventState;
  /** False when the binding had already been applied — a redelivered job. */
  readonly applied: boolean;
  /**
   * TASK-211: when the question expires unanswered (`event.invite_expiry_hours`
   * from now). Present when `applied`; schedule it with `scheduleAnswerExpiry`
   * after commit.
   */
  readonly answerBy?: Date;
}

export interface RpsBindingPort {
  /**
   * `RPS-5` — winner 0%, loser 100%, **proposed** (TASK-211, PRD §12 q1338):
   * the loser is asked, and `rps_resolved` → `Confirmed` waits for their yes.
   *
   * Runs inside the caller's transaction, which already holds the game row's
   * lock, so the cost share and the game reach their new states together or
   * not at all.
   */
  bindResult(
    input: {
      readonly eventId: string;
      readonly winnerUserId: string;
      readonly loserUserId: string;
    },
    manager: EntityManager,
  ): Promise<RpsBindingResult>;

  /**
   * PDD §9.2 — the game server was unavailable, so the cost falls to
   * `FIFTY_FIFTY`, proposed to both people; the event confirms when both say
   * yes (TASK-211).
   *
   * The scheme change is the point: a 50-50 split is a decision anybody can
   * check, where leaving the shares null would leave an event nobody can
   * settle.
   */
  fallBackToFiftyFifty(
    input: { readonly eventId: string; readonly reason: RpsFallbackReason },
    manager: EntityManager,
  ): Promise<RpsBindingResult>;

  /**
   * Is this event's cost share actually waiting on a game?
   *
   * Asked before a game is created (P61) and before a fallback, so neither can
   * rewrite the shares of an event whose organizer has since chosen a different
   * scheme. Cost share answers it because `cost_share_schemes` is its table.
   */
  awaitsGame(eventId: string, manager?: EntityManager): Promise<boolean>;

  /**
   * P75 — tell everybody who waits for a confirmed event that this one is.
   *
   * `bindResult` and `fallBackToFiftyFifty` move the event to `Confirmed`
   * inside the game's transaction and, until P75, that was all: no
   * `event.confirmed` was published, so the venue was never asked for the
   * booking (PDD §8.5, PRD §7.1 step 6), and the Event funnel never counted a
   * date an RPS match confirmed. The negotiation paths publish and count on
   * their own confirmation; this is the same pair for the game's.
   *
   * **Call it after the caller's transaction commits**, and only for a binding
   * that reported `applied: true` and `Confirmed` — a redelivered job that
   * found the event already confirmed announces nothing a second time. Never
   * throws: a failed publish is logged, as `CostShareEvents` does everywhere.
   */
  announceConfirmed(eventId: string): Promise<void>;

  /**
   * TASK-211 — enqueue the expiry of an unanswered result (the existing
   * invite-expiry job, keyed on the event and the instant). **After commit**,
   * with the `answerBy` of a binding that reported `applied: true`. Never throws.
   */
  scheduleAnswerExpiry(eventId: string, answerBy: Date): Promise<void>;
}

export const RPS_BINDING = Symbol.for('jeiger:costshare:rps-binding');

/**
 * The scheme a result binds to is missing from the cost-share catalogue
 * (TASK-156). `db:seed` writes CUSTOM and FIFTY_FIFTY for every cost-share
 * event type, so this is an unseeded deployment — an operator's problem, not
 * the player's. It is typed so the game module answers 503 rather than a bare
 * 500, and the reveal that met it rolls back and can be sent again once the
 * catalogue is seeded.
 */
export class SchemeCatalogueMissingError extends Error {
  constructor(
    readonly eventType: string,
    readonly schemeCode: 'CUSTOM' | 'FIFTY_FIFTY',
  ) {
    super(`${schemeCode} is not in the ${eventType} scheme catalogue`);
    this.name = 'SchemeCatalogueMissingError';
  }
}
