/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338; PDD §9.1, §9.2): the answers to
 * "will you pay for the date?" after a game.
 *
 * `RpsBindingProvider` asks; this takes the answers. Every rule is the
 * owner's, as confirmed to the prod operator on 2026-10-28:
 *
 * | who | asked when | Yes | No | Cancel the date |
 * |---|---|---|---|---|
 * | the loser | the result (`result`, 100/0) | `rps_resolved` → `Confirmed` → settlement | the loser picks a split | the event's own cancel |
 * | the winner | the loser picked a split (`split`) | `rps_resolved` → `Confirmed` | back to the loser | — |
 * | both | the outage fallback (`fallback`, 50/50) | confirmed once both said yes | nobody pays; the date stays open | — |
 *
 * A split is the loser's share from `costshare.pct_steps`, 50 and up (no new
 * key). Nobody answering lets the event expire on the existing invite-expiry
 * job, re-armed from the result. Nothing is charged before `rps_resolved`.
 *
 * The client never names the payer: who may answer, and what, comes from the
 * rows the server wrote when it decided the game. A caller with nothing to
 * answer — the winner on a result, a stranger, a second answer — gets 409, as
 * the operator's amendment (e) asks. Every write takes the event row's lock
 * through `EVENT_NEGOTIATION`, so two answers cannot cross.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { rpsLoserSplitSteps, RPS_LOSER_PERCENT, type RpsPaymentView } from '@jeiger/contracts';

import {
  EVENT_GAME_CANCEL,
  type EventGameCancelPort,
} from '../../event/negotiation/event-game-cancel.port.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import { CostShareStore } from '../cost-share.store.js';
import type { RpsPaymentConfirmationRow } from '../entities/cost-share.entity.js';
import { ProposalNotifier } from '../invitations/proposal-notifier.service.js';
import { RpsBindingProvider } from './rps-binding.provider.js';

/** The reason a cancelled Date Event shows its attendees (`events.cancel_reason`). */
export const RPS_CANCEL_REASON = 'The date was cancelled after the Rock-Paper-Scissors match.';

/**
 * What the other person reads after the actor's name (`new.event_decision`).
 * Public wording: the owner approves it through the prod operator (amendment g).
 */
export const RPS_PAYMENT_SENTENCES = {
  resultYes: 'confirmed they will pay for the date.',
  resultNo: 'would rather not pay the whole cost, and is choosing another split.',
  splitAsked: (loserPct: number): string =>
    `proposed a split: they pay ${String(loserPct)}% and you pay ${String(100 - loserPct)}%. ` +
    'Open the event to confirm it.',
  splitYes: 'agreed to your split.',
  splitNo: 'declined your split. You can choose another one, or cancel the date.',
  fallbackYes: 'confirmed the equal split.',
  fallbackNo: 'declined the equal split, so nobody is charged for it.',
  cancelled: 'cancelled the date. Nobody is charged.',
} as const;

const CONFIRMED_TEXT = 'The date is confirmed.';
const OPEN_TEXT = 'Nothing is charged until it is confirmed.';
const CANCELLED_TEXT = 'The date is cancelled.';

/** What an answer did, for the after-commit announcements. */
interface AnswerOutcome {
  readonly confirmed: boolean;
  readonly row: RpsPaymentConfirmationRow;
  readonly otherUserIds: readonly string[];
}

@Injectable()
export class RpsPaymentService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    @Inject(EVENT_GAME_CANCEL) private readonly cancels: EventGameCancelPort,
    private readonly store: CostShareStore,
    private readonly binding: RpsBindingProvider,
    private readonly config: ConfigStore,
    private readonly notifier: ProposalNotifier,
  ) {}

  /** Where the caller stands. A 404 to anybody who is not one of the date's two people. */
  async view(userId: string, eventId: string): Promise<RpsPaymentView> {
    const event = await this.events.snapshot(eventId);
    if (event === undefined || !partiesOf(event).includes(userId)) throw notFound();
    const rows = await this.store.paymentQuestions(eventId);
    const none: RpsPaymentView = {
      eventId,
      stage: 'none',
      kind: null,
      lost: null,
      loserPct: null,
      splitSteps: [],
      canCancel: false,
      expiresAt: null,
    };
    if (
      event.state !== 'PartiallyAccepted' ||
      event.status !== 'published' ||
      rows.length === 0 ||
      fallbackDeclined(rows)
    ) {
      return none;
    }
    const expiresAt = event.inviteExpiresAt?.toISOString() ?? null;

    const mine = openFor(rows, userId);
    if (mine !== undefined) {
      return {
        ...none,
        stage: 'asked',
        kind: mine.kind,
        lost: mine.loserUserId === null ? null : mine.loserUserId === userId,
        loserPct: mine.loserPct,
        canCancel: mine.kind === 'result',
        expiresAt,
      };
    }
    const choice = choosingLoser(rows);
    if (choice !== undefined) {
      if (choice.loserUserId !== userId) {
        return { ...none, stage: 'waiting', lost: false, expiresAt };
      }
      return {
        ...none,
        stage: 'choosing',
        lost: true,
        splitSteps: await this.splitSteps(),
        canCancel: true,
        expiresAt,
      };
    }
    if (rows.some((row) => row.answer === null)) {
      const asked = rows.find((row) => row.answer === null);
      return {
        ...none,
        stage: 'waiting',
        lost: asked?.loserUserId === null ? null : asked?.loserUserId === userId,
        loserPct: asked?.loserPct ?? null,
        expiresAt,
      };
    }
    return none;
  }

  /** Yes or No to the question the caller was asked. */
  async confirm(userId: string, eventId: string, pay: boolean): Promise<RpsPaymentView> {
    const at = new Date();
    const outcome = await this.dataSource.transaction(async (manager): Promise<AnswerOutcome> => {
      const event = await this.lockOpen(eventId, manager);
      const rows = await this.store.paymentQuestions(eventId, manager);
      const mine = openFor(rows, userId);
      // After one No to the fallback, the other person's question is moot.
      if (mine === undefined || (mine.kind === 'fallback' && fallbackDeclined(rows))) {
        throw notAsked();
      }
      if (!(await this.store.answerPayment(mine.id, pay ? 'yes' : 'no', at, manager))) {
        throw notAsked();
      }

      let confirmed = false;
      if (pay) {
        // A result or a split has one person to ask; the fallback has two.
        const settled =
          mine.kind !== 'fallback' ||
          rows
            .filter((row) => row.kind === 'fallback' && row.id !== mine.id)
            .every((row) => row.answer === 'yes');
        if (settled) confirmed = await this.binding.confirm(event, manager);
      }
      return {
        confirmed,
        row: { ...mine, answer: pay ? 'yes' : 'no', answeredAt: at },
        otherUserIds: partiesOf(event).filter((id) => id !== userId),
      };
    });

    if (outcome.confirmed) await this.binding.announceConfirmed(eventId);
    await this.notifier.rpsPayment({
      eventId,
      actorUserId: userId,
      recipientUserIds: outcome.otherUserIds,
      decision: answerSentence(outcome.row),
      stateText: outcome.confirmed ? CONFIRMED_TEXT : OPEN_TEXT,
      key: `rps-payment:${outcome.row.id}`,
    });
    return this.view(userId, eventId);
  }

  /** The loser, after a No, proposes `loserPct` (50–100); the winner is asked. */
  async split(userId: string, eventId: string, loserPct: number): Promise<RpsPaymentView> {
    const steps = await this.splitSteps();
    if (!steps.includes(loserPct)) {
      throw new CostShareRejectedError(
        'invalid',
        `A split gives the person who lost one of ${steps.join(', ')} percent.`,
        { splitSteps: steps },
      );
    }

    const asked = await this.dataSource.transaction(async (manager) => {
      const event = await this.lockOpen(eventId, manager);
      const rows = await this.store.paymentQuestions(eventId, manager);
      const choice = choosingLoser(rows);
      if (choice?.loserUserId !== userId) throw notAsked();
      const winnerUserId = partiesOf(event).find((id) => id !== userId);
      if (winnerUserId === undefined) throw notAsked();

      if (
        !(await this.binding.writeSplit(
          event,
          { winnerUserId, loserUserId: userId, loserPct },
          manager,
        ))
      ) {
        throw notAsked();
      }
      await this.store.askPayment(
        [{ eventId, userId: winnerUserId, kind: 'split', loserUserId: userId, loserPct }],
        new Date(),
        manager,
      );
      const question = openFor(await this.store.paymentQuestions(eventId, manager), winnerUserId);
      return { winnerUserId, questionId: question?.id ?? `${eventId}:${String(loserPct)}` };
    });

    await this.notifier.rpsPayment({
      eventId,
      actorUserId: userId,
      recipientUserIds: [asked.winnerUserId],
      decision: RPS_PAYMENT_SENTENCES.splitAsked(loserPct),
      stateText: OPEN_TEXT,
      key: `rps-payment:${asked.questionId}:asked`,
    });
    return this.view(userId, eventId);
  }

  /**
   * "Cancel the date" — the loser, while the result or a choice is theirs.
   * The event module's own cancel; cost share answers its `event.cancelled`
   * with `organizer_cancel`. No new state, and nothing is charged.
   */
  async cancel(userId: string, eventId: string): Promise<RpsPaymentView> {
    // Read and check under the lock, then cancel through the event module,
    // whose cancel runs its own transaction (cutoff, status, audit).
    const open = await this.dataSource.transaction(async (manager) => {
      const event = await this.lockOpen(eventId, manager);
      const rows = await this.store.paymentQuestions(eventId, manager);
      const mine = openFor(rows, userId);
      const mayCancel =
        mine === undefined ? choosingLoser(rows)?.loserUserId === userId : mine.kind === 'result';
      if (!mayCancel) throw notAsked();
      return { question: mine, otherUserIds: partiesOf(event).filter((id) => id !== userId) };
    });

    const cancelled = await this.cancels.cancelAsGameLoser(eventId, userId, RPS_CANCEL_REASON);
    if (cancelled === 'not_found') throw notFound();
    if (cancelled === 'not_cancellable') {
      throw new CostShareRejectedError(
        'illegal_transition',
        'This date can no longer be cancelled here.',
      );
    }

    if (open.question !== undefined) {
      const question = open.question;
      await this.dataSource.transaction(async (manager) => {
        await this.store.answerPayment(question.id, 'cancel', new Date(), manager);
      });
    }
    await this.notifier.rpsPayment({
      eventId,
      actorUserId: userId,
      recipientUserIds: [userId, ...open.otherUserIds],
      decision: RPS_PAYMENT_SENTENCES.cancelled,
      stateText: CANCELLED_TEXT,
      key: `rps-payment:${eventId}:cancelled`,
    });
    return this.view(userId, eventId);
  }

  /*
   * ------------------------------------------------------------------ helpers
   */

  /** The event under its lock, still waiting on an answer; 409 otherwise. */
  private async lockOpen(eventId: string, manager: EntityManager): Promise<NegotiationSnapshot> {
    const event = await this.events.lockForNegotiation(eventId, manager);
    if (
      event === undefined ||
      event.state !== 'PartiallyAccepted' ||
      event.status !== 'published'
    ) {
      throw notAsked();
    }
    return event;
  }

  private async splitSteps(): Promise<number[]> {
    const steps = rpsLoserSplitSteps(await this.config.get('costshare.pct_steps', {}));
    // `costshare.pct_steps` always holds 100 by default; never offer an empty picker.
    return steps.length > 0 ? steps : [RPS_LOSER_PERCENT];
  }
}

/** The date's two people: the organizer and the invitee(s) with an account. */
function partiesOf(event: NegotiationSnapshot): string[] {
  return [
    event.organizerUserId,
    ...event.participants.map((participant) => participant.userId),
  ].filter((id): id is string => id !== null);
}

function openFor(
  rows: readonly RpsPaymentConfirmationRow[],
  userId: string,
): RpsPaymentConfirmationRow | undefined {
  return rows.find((row) => row.answer === null && row.userId === userId);
}

/**
 * The loser whose turn it is to pick a split: nothing is open, and the last
 * question — the loser's own result, or the winner's view of a split — was
 * answered No.
 */
function choosingLoser(
  rows: readonly RpsPaymentConfirmationRow[],
): RpsPaymentConfirmationRow | undefined {
  if (rows.some((row) => row.answer === null)) return undefined;
  const last = rows.at(-1);
  if (last === undefined || last.kind === 'fallback' || last.answer !== 'no') return undefined;
  return last;
}

/** Somebody said No to the outage 50/50: nobody pays it, and the date stays open. */
function fallbackDeclined(rows: readonly RpsPaymentConfirmationRow[]): boolean {
  return rows.some((row) => row.kind === 'fallback' && row.answer === 'no');
}

function answerSentence(row: RpsPaymentConfirmationRow): string {
  const yes = row.answer === 'yes';
  switch (row.kind) {
    case 'result': {
      return yes ? RPS_PAYMENT_SENTENCES.resultYes : RPS_PAYMENT_SENTENCES.resultNo;
    }
    case 'split': {
      return yes ? RPS_PAYMENT_SENTENCES.splitYes : RPS_PAYMENT_SENTENCES.splitNo;
    }
    case 'fallback': {
      return yes ? RPS_PAYMENT_SENTENCES.fallbackYes : RPS_PAYMENT_SENTENCES.fallbackNo;
    }
  }
}

function notFound(): CostShareRejectedError {
  return new CostShareRejectedError('not_found', 'No such date.');
}

/** 409: nothing waits on this caller — the winner, a stranger, or a second answer. */
function notAsked(): CostShareRejectedError {
  return new CostShareRejectedError(
    'illegal_transition',
    'There is nothing for you to answer about who pays for this date.',
  );
}
