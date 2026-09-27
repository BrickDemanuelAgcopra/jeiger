/**
 * Swipes and Backtrack — the rules (P66 · `DATE-1`; PDD §10 "Swipes";
 * feature map §15 row 1; ADR-074).
 *
 * The order of one like, and why it is that order:
 *
 * 1. **Who, and whom.** The viewer must have Date Mode on (`viewerFactsOf`,
 *    the engine's own check); the target must be a profile with Date Mode on —
 *    or off with `dating.mode_off_effects.hiddenFromCandidates` false, the
 *    row rather than a branch — and neither may have blocked the other. A
 *    target that fails any of those is **404**: "that person is not
 *    available", which says the same thing for absent, hidden and blocked,
 *    because a block has to keep quiet to work. A block port that *errors* is
 *    503, not 404 — fail closed, but do not misreport.
 * 2. **The quota, before the transaction.** `LikeQuotaService.consume` is a
 *    Redis `INCR`, and nothing that needs a connection runs under a row lock
 *    (P60). A pass spends nothing.
 * 3. **The write, under the actor lock and the pair lock.** The pair's row is
 *    read under both, `swipeDecision` says whether to write, and the reverse
 *    row is read under the pair lock so two simultaneous likes cannot both see
 *    "no like yet". A decision other than `write` hands the unit back.
 * 4. **After commit**: the append-only log and `dating.swiped`, through an
 *    `afterCommit` queue so a rolled-back swipe records and announces nothing.
 *
 * Backtrack is the same shape without the quota: the actor lock, the latest
 * row of any kind, `backtrackDecision`, `undone_at`, then the log.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  backtrackDecision,
  swipeDecision,
  type DatingBacktrackResult,
  type DatingLikeQuota,
  type DatingSwipeResult,
  type DatingSwipeStatus,
  type SwipeAction,
  type SwipeRelation,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import {
  alreadySwiped,
  backtrackRefused,
  DatingRejectedError,
  modeOff,
  targetNotFound,
} from '../dating-errors.js';
import { DatingEvents } from '../dating.events.js';
import { configContextOf, placeOf, type DatingActor } from '../dating.types.js';
import { LikeQuotaService } from './like-quota.service.js';
import { SwipeLogService } from './swipe-log.service.js';
import { SwipeStore, type SwipeRow } from './swipe.store.js';

export interface SwipeInput {
  readonly targetId: string;
  readonly action: SwipeAction;
}

@Injectable()
export class SwipeService {
  private readonly logger = new Logger(SwipeService.name);

  constructor(
    private readonly store: SwipeStore,
    private readonly log: SwipeLogService,
    private readonly quota: LikeQuotaService,
    private readonly events: DatingEvents,
    private readonly config: ConfigStore,
    private readonly resolver: EntitlementResolver,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    @Inject(SOCIAL_GRAPH) private readonly social: SocialGraph,
  ) {}

  /** Effects registered by the transaction that owns each manager. */
  private readonly pending = new WeakMap<EntityManager, (() => Promise<void>)[]>();

  async swipe(actor: DatingActor, input: SwipeInput, now = new Date()): Promise<DatingSwipeResult> {
    await this.assertSwipeable(actor, input.targetId, now);

    // Step 2 — the quota, outside the transaction. A pass costs nothing.
    const receipt =
      input.action === 'like'
        ? await this.quota.consume(actor, now)
        : { status: await this.quota.peek(actor, now), request: null };

    let outcome: { row: SwipeRow; recorded: boolean; mutual: boolean };
    try {
      outcome = await this.inTransaction(async (manager) => {
        await this.store.lockActor(manager, actor.userId);
        if (input.action === 'like')
          await this.store.lockPair(manager, actor.userId, input.targetId);

        const current = await this.store.row(actor.userId, input.targetId, manager);
        const decision = swipeDecision(toRelation(current), input.action);
        if (decision === 'already_swiped') throw alreadySwiped();

        const row =
          decision === 'write'
            ? (
                await this.store.upsert(manager, {
                  actorId: actor.userId,
                  targetId: input.targetId,
                  action: input.action,
                  at: now,
                })
              ).row
            : // `idempotent`: the same live swipe is already there.
              (current as SwipeRow);
        const mutual =
          input.action === 'like' &&
          (await this.store.hasLiveLike(input.targetId, actor.userId, manager));

        if (decision === 'write') {
          await this.afterCommit(manager, () =>
            this.log.append({
              actorId: actor.userId,
              targetId: input.targetId,
              kind: input.action,
              region: actor.entitlement.country ?? null,
              at: now,
            }),
          );
          await this.afterCommit(manager, () =>
            this.events.swiped({
              actorId: actor.userId,
              targetId: input.targetId,
              action: input.action,
              mutual,
            }),
          );
        }
        return { row, recorded: decision === 'write', mutual };
      });
    } catch (error) {
      // Step 3's compensation: nothing was written, so the unit goes back.
      await this.quota.release(receipt.request, now);
      throw error;
    }

    let likes: DatingLikeQuota = receipt.status;
    if (!outcome.recorded && receipt.request !== null) {
      await this.quota.release(receipt.request, now);
      likes = await this.quota.peek(actor, now);
    }

    return {
      targetId: input.targetId,
      action: outcome.row.action,
      swipedAt: outcome.row.createdAt.toISOString(),
      mutual: outcome.mutual,
      recorded: outcome.recorded,
      likes,
    };
  }

  /** Feature map §15: "Backtrack (undo left only)". The route carries `@Requires('dating.backtrack')`. */
  async backtrack(actor: DatingActor, now = new Date()): Promise<DatingBacktrackResult> {
    await this.assertViewerInMode(actor, now);

    const undone = await this.inTransaction(async (manager) => {
      await this.store.lockActor(manager, actor.userId);
      const latest = await this.store.latest(actor.userId, manager);
      const decision = backtrackDecision(toRelation(latest));
      if (decision !== 'undo') throw backtrackRefused(decision);

      const row = await this.store.undo(manager, {
        actorId: actor.userId,
        targetId: (latest as SwipeRow).targetId,
        at: now,
      });
      await this.afterCommit(manager, () =>
        this.log.append({
          actorId: actor.userId,
          targetId: row.targetId,
          kind: 'backtrack',
          region: actor.entitlement.country ?? null,
          at: now,
        }),
      );
      await this.afterCommit(manager, () =>
        this.events.swiped({
          actorId: actor.userId,
          targetId: row.targetId,
          action: 'backtrack',
          mutual: false,
        }),
      );
      return row;
    });

    return {
      targetId: undone.targetId,
      undoneAt: (undone.undoneAt ?? now).toISOString(),
    };
  }

  /** `GET /me/dating/swipes`: the quota as a screen shows it, and whether Backtrack has anything to undo. */
  async status(actor: DatingActor, now = new Date()): Promise<DatingSwipeStatus> {
    await this.assertViewerInMode(actor, now);

    const [likes, allowed, latest] = await Promise.all([
      this.quota.peek(actor, now),
      this.resolver.can(actor.entitlement, 'dating.backtrack', { consume: false }),
      this.store.latest(actor.userId),
    ]);
    const undoable =
      latest !== null && backtrackDecision(toRelation(latest)) === 'undo'
        ? { targetId: latest.targetId, swipedAt: latest.createdAt.toISOString() }
        : null;

    return {
      likes,
      backtrack: {
        allowed: allowed.allowed,
        ...(allowed.allowed ? {} : { reason: allowed.reason }),
        undoable,
      },
    };
  }

  /**
   * Step 1 of every like-shaped write — the viewer in Date Mode, the target
   * available to them. Public for P68's SuperSwipe and Note, which are likes
   * with something attached and must refuse exactly what a like refuses.
   */
  async assertSwipeable(actor: DatingActor, targetId: string, now = new Date()): Promise<void> {
    if (targetId === actor.userId) {
      throw new DatingRejectedError('invalid', 'You cannot swipe on yourself.');
    }
    await this.assertViewerInMode(actor, now);
    await this.assertTargetAvailable(actor, targetId);
  }

  /* ---------------------------------------------------------------- private */

  private async assertViewerInMode(actor: DatingActor, now: Date): Promise<void> {
    const viewer = await this.profiles.viewerFactsOf(actor.userId, now, placeOf(actor));
    if (viewer === null || !viewer.datingEnabled) throw modeOff(viewer?.requires);
  }

  /**
   * Absent, hidden by Date Mode off, or blocked either way → 404. A port that
   * cannot answer → 503: showing a person to somebody they blocked cannot be
   * taken back, and a 404 would misreport an outage as an absence.
   */
  private async assertTargetAvailable(actor: DatingActor, targetId: string): Promise<void> {
    const facts = (await this.profiles.candidateFactsOf([targetId])).get(targetId);
    if (facts === undefined) throw targetNotFound();
    if (!facts.datingEnabled) {
      const effects = await this.config.get('dating.mode_off_effects', configContextOf(actor));
      if (effects.hiddenFromCandidates) throw targetNotFound();
    }

    let blocked: boolean;
    try {
      blocked = await this.social.isBlockedEitherWay(actor.userId, targetId);
    } catch (error) {
      this.logger.warn(
        `could not ask the block list for ${actor.userId} → ${targetId}; refusing the swipe: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new DatingRejectedError('unavailable', 'People are unavailable right now.');
    }
    if (blocked) throw targetNotFound();
  }

  /**
   * `store.transaction`, then whatever the transaction registered with
   * `afterCommit`, in order. A transaction that throws runs none of them: a
   * rolled-back swipe records and announces nothing (the `GameService` shape).
   */
  private async inTransaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    const effects: (() => Promise<void>)[] = [];
    const result = await this.store.transaction(async (manager) => {
      this.pending.set(manager, effects);
      try {
        return await work(manager);
      } finally {
        this.pending.delete(manager);
      }
    });
    for (const effect of effects) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- effects run in the order they were registered
        await effect();
      } catch (error) {
        // Each effect already logs its own failures; this is the backstop, so a
        // throwing effect never turns a committed swipe into a 500.
        this.logger.error(
          `an after-commit effect failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return result;
  }

  private async afterCommit(manager: EntityManager, effect: () => Promise<void>): Promise<void> {
    const queue = this.pending.get(manager);
    if (queue === undefined) {
      await effect();
      return;
    }
    queue.push(effect);
  }
}

/** The state row as the two contracts decision tables read it. */
export function toRelation(row: SwipeRow | null): SwipeRelation | null {
  if (row === null) return null;
  return {
    action: row.action,
    undoneAt: row.undoneAt === null ? null : row.undoneAt.toISOString(),
  };
}
