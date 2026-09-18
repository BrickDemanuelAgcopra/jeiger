/**
 * SuperSwipe and Notes — likes with something attached (P68 · `DATE-5`;
 * feature map §15 rows 7–8; ADR-076 §6).
 *
 * The order of one SuperSwipe or Note, and why:
 *
 * 1. **The like's own checks** (`SwipeService.assertSwipeable`): Date Mode on,
 *    the target available, no block either way — a SuperSwipe must refuse
 *    exactly what a like refuses.
 * 2. **For a Note, the text**: at most `messaging.note_max_length`, then the
 *    `NoteReviewRegistry` (P71's Review Before You Send), which may block or
 *    ask for an edit. Before anything is spent.
 * 3. **The credit, before the transaction** — `WALLET.spend` commits in its
 *    own transaction (P60: nothing that needs a connection runs under a row
 *    lock). What it spends is a wallet credit, never a daily like: the
 *    SuperSwipe or Note *is* the like, and charging both would sell one act
 *    twice (PRD §12 q392).
 * 4. **The write, under the actor and pair locks** — `signalDecision` over
 *    the pair's row and signal: write, idempotent (the credit goes back) or a
 *    refusal (the credit goes back, the refusal is raised). The like row and
 *    the signal row commit together; `mutual` is read under the pair lock.
 * 5. **After commit**: the append-only log (`superswipe` / `note`),
 *    `dating.swiped {action: 'like', signal, mutual}` so P67 matches on it,
 *    and — for a SuperSwipe — `dating.superswipe_received` to the target.
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  signalDecision,
  type DatingLikeSignal,
  type DatingNoteAnchor,
  type DatingSignalResult,
} from '@jeiger/contracts';

import {
  WALLET,
  WalletRefusedError,
  type WalletPort,
  type WalletReceipt,
} from '../../commerce/wallet/wallet.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  alreadyLiked,
  alreadySwiped,
  consumableDenied,
  consumableExhausted,
  noteRefused,
  noteTooLong,
} from '../dating-errors.js';
import { DatingEvents } from '../dating.events.js';
import { configContextOf, type DatingActor } from '../dating.types.js';
import { SwipeLogService } from '../swipes/swipe-log.service.js';
import { SwipeService, toRelation } from '../swipes/swipe.service.js';
import { SwipeStore } from '../swipes/swipe.store.js';
import { DatingConsumablesStore } from './dating-consumables.store.js';
import { NoteReviewRegistry } from './note-review.registry.js';

export interface SignalInput {
  readonly targetId: string;
  readonly signal: DatingLikeSignal;
  /** A Note's text, already trimmed; `null` for a SuperSwipe. */
  readonly noteText: string | null;
  readonly anchor: DatingNoteAnchor | null;
}

@Injectable()
export class SignalService {
  private readonly logger = new Logger(SignalService.name);

  constructor(
    private readonly swipes: SwipeService,
    private readonly swipeStore: SwipeStore,
    private readonly store: DatingConsumablesStore,
    private readonly log: SwipeLogService,
    private readonly events: DatingEvents,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
    private readonly reviews: NoteReviewRegistry,
    @Inject(WALLET) private readonly wallet: WalletPort,
  ) {}

  async send(
    actor: DatingActor,
    input: SignalInput,
    now = new Date(),
  ): Promise<DatingSignalResult> {
    // 1.
    await this.swipes.assertSwipeable(actor, input.targetId, now);

    // 2.
    if (input.signal === 'note') await this.assertNoteSendable(actor, input);

    // 3.
    const receipt = await this.spend(actor, input);

    // 4.
    const effects: (() => Promise<void>)[] = [];
    let outcome: { recorded: boolean; mutual: boolean; sentAt: Date };
    try {
      outcome = await this.swipeStore.transaction(async (manager) => {
        await this.swipeStore.lockActor(manager, actor.userId);
        await this.swipeStore.lockPair(manager, actor.userId, input.targetId);

        const current = await this.swipeStore.row(actor.userId, input.targetId, manager);
        const currentSignal = await this.store.signalOf(actor.userId, input.targetId, manager);
        const decision = signalDecision(
          toRelation(current),
          currentSignal?.kind ?? null,
          input.signal,
        );
        if (decision === 'already_swiped') throw alreadySwiped();
        if (decision === 'already_liked') throw alreadyLiked();

        const mutual = await this.swipeStore.hasLiveLike(input.targetId, actor.userId, manager);
        if (decision === 'idempotent') {
          return {
            recorded: false,
            mutual,
            sentAt: currentSignal?.createdAt ?? current?.createdAt ?? now,
          };
        }

        await this.swipeStore.upsert(manager, {
          actorId: actor.userId,
          targetId: input.targetId,
          action: 'like',
          at: now,
        });
        await this.store.insertSignal(manager, {
          actorId: actor.userId,
          targetId: input.targetId,
          kind: input.signal,
          noteText: input.signal === 'note' ? input.noteText : null,
          anchor: input.signal === 'note' ? input.anchor : null,
          at: now,
        });

        // 5. — registered here, run only after commit.
        effects.push(
          () =>
            this.log.append({
              actorId: actor.userId,
              targetId: input.targetId,
              kind: input.signal,
              region: actor.entitlement.country ?? null,
              at: now,
            }),
          () =>
            this.events.swiped({
              actorId: actor.userId,
              targetId: input.targetId,
              action: 'like',
              mutual,
              signal: input.signal,
            }),
        );
        if (input.signal === 'superswipe') {
          effects.push(() => this.notifySuperSwipe(actor.userId, input.targetId, now));
        }
        return { recorded: true, mutual, sentAt: now };
      });
    } catch (error) {
      await this.wallet.release(receipt, now);
      throw error;
    }

    if (!outcome.recorded) await this.wallet.release(receipt, now);
    for (const effect of effects) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- effects run in the order they were registered
        await effect();
      } catch (error) {
        // Each effect logs its own failures; this backstop keeps a committed
        // SuperSwipe from turning into a 500.
        this.logger.error(`an after-commit effect failed: ${messageOf(error)}`);
      }
    }

    return {
      targetId: input.targetId,
      signal: input.signal,
      sentAt: outcome.sentAt.toISOString(),
      mutual: outcome.mutual,
      recorded: outcome.recorded,
      spent: outcome.recorded
        ? { kind: receipt.kind, from: receipt.from, available: receipt.available }
        : null,
    };
  }

  /* ---------------------------------------------------------------- private */

  private async assertNoteSendable(actor: DatingActor, input: SignalInput): Promise<void> {
    const text = input.noteText ?? '';
    const max = await this.config.get('messaging.note_max_length', configContextOf(actor));
    if (text.length === 0 || [...text].length > max) throw noteTooLong(max);

    const verdict = await this.reviews.review({
      senderId: actor.userId,
      targetId: input.targetId,
      text,
      anchorKind: input.anchor?.kind ?? null,
      country: actor.entitlement.country,
    });
    if (verdict.outcome === 'block' || verdict.outcome === 'require_edit') {
      throw noteRefused(
        verdict.outcome,
        verdict.message ??
          (verdict.outcome === 'block'
            ? 'This Note cannot be sent.'
            : 'Please change this Note before sending it.'),
      );
    }
  }

  private async spend(actor: DatingActor, input: SignalInput): Promise<WalletReceipt> {
    try {
      return await this.wallet.spend({
        userId: actor.userId,
        kind: input.signal,
        entitlement: actor.entitlement,
        reference: `${input.signal}:${input.targetId}`,
        // Minted when the person commits; the platform's own Idempotency-Key
        // interceptor is what makes a retried request replay rather than spend.
        idempotencyKey: `${input.signal}:${actor.userId}:${input.targetId}:${randomUUID()}`,
      });
    } catch (error) {
      if (!(error instanceof WalletRefusedError)) throw error;
      throw error.refusal.kind === 'denied'
        ? consumableDenied(error.refusal.reason)
        : consumableExhausted(input.signal, error.refusal.resetsAt);
    }
  }

  /** One notice per SuperSwipe, keyed by the pair, so a redelivered effect sends once. */
  private async notifySuperSwipe(actorId: string, targetId: string, now: Date): Promise<void> {
    try {
      await this.notifications.trigger({
        templateKey: 'dating.superswipe_received',
        recipients: [{ userId: targetId }],
        variables: { signal: 'superswipe' },
        idempotencyKey: `dating-superswipe:${actorId}:${targetId}:${String(now.getTime())}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not trigger dating.superswipe_received for ${targetId}: ${messageOf(error)}`,
      );
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
