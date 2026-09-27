/**
 * Spotlight — a visibility boost for a duration (P68 · `DATE-5`; feature map
 * §15 row 9 "visibility boost, duration, weekly credits, packs, expiry";
 * ADR-076 §8).
 *
 * One credit buys one window of `dating.spotlight_minutes`; while it runs,
 * the candidate engine scores the person `(1 + score) × dating.spotlight_multiplier`
 * in every viewer's ranking (`rankCandidates`). Both numbers are product
 * decisions no document states, so both ship with no row and a Spotlight is
 * refused 503 `unconfigured` until an administrator writes them (PRD §12 q390)
 * — checked **before** the credit is spent.
 *
 * TASK-092g · feature map §39 "Boost SKUs, duration/multiplier": a credit
 * bought from a Spotlight pack with its own terms runs on those
 * (`WalletReceipt.boost`) — the region's rows are then not needed, so the
 * `unconfigured` refusal is decided **after** the spend, and the credit handed
 * back, only when neither the credit nor the region has terms.
 *
 * A window used while one is running starts when that one ends
 * (`spotlightWindow`), written under the swipe actor lock so two credits
 * spent at once queue rather than overlap. The boost reaches viewers as their
 * cached orderings rebuild (`dating.candidate_cache_seconds`).
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  spotlightWindow,
  type DatingSpotlightResult,
  type DatingSpotlightStatus,
} from '@jeiger/contracts';

import {
  WALLET,
  WalletRefusedError,
  type WalletPort,
  type WalletReceipt,
} from '../../commerce/wallet/wallet.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import {
  consumableDenied,
  consumableExhausted,
  modeOff,
  spotlightUnconfigured,
} from '../dating-errors.js';
import { configContextOf, placeOf, type DatingActor } from '../dating.types.js';
import { SwipeStore } from '../swipes/swipe.store.js';
import { DatingConsumablesStore } from './dating-consumables.store.js';

export interface SpotlightRules {
  readonly minutes: number;
  readonly multiplier: number;
}

@Injectable()
export class SpotlightService {
  constructor(
    private readonly store: DatingConsumablesStore,
    private readonly swipeStore: SwipeStore,
    private readonly config: ConfigStore,
    @Inject(WALLET) private readonly wallet: WalletPort,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
  ) {}

  async use(actor: DatingActor, now = new Date()): Promise<DatingSpotlightResult> {
    const viewer = await this.profiles.viewerFactsOf(actor.userId, now, placeOf(actor));
    if (viewer === null || !viewer.datingEnabled) throw modeOff(viewer?.requires);

    const regional = await this.rulesFor(actor);
    const receipt = await this.spend(actor);
    const rules = receipt.boost ?? regional;
    if (rules === null) {
      await this.wallet.release(receipt, now);
      throw spotlightUnconfigured();
    }
    let window: { startsAt: Date; endsAt: Date };
    try {
      window = await this.swipeStore.transaction(async (manager) => {
        await this.swipeStore.lockActor(manager, actor.userId);
        const latest = await this.store.latestSpotlightEnd(manager, actor.userId);
        const next = spotlightWindow(latest, now, rules.minutes);
        await this.store.insertSpotlight(
          manager,
          actor.userId,
          next,
          now,
          receipt.boost?.multiplier ?? null,
        );
        return next;
      });
    } catch (error) {
      await this.wallet.release(receipt, now);
      throw error;
    }

    return {
      startsAt: window.startsAt.toISOString(),
      endsAt: window.endsAt.toISOString(),
      multiplier: rules.multiplier,
      spent: { kind: receipt.kind, from: receipt.from, available: receipt.available },
    };
  }

  async status(actor: DatingActor, now = new Date()): Promise<DatingSpotlightStatus> {
    const [window, rules] = await Promise.all([
      this.store.currentSpotlight(actor.userId, now),
      this.rulesFor(actor),
    ]);
    return {
      active: window !== null && window.startsAt.getTime() <= now.getTime(),
      startsAt: window?.startsAt.toISOString() ?? null,
      endsAt: window?.endsAt.toISOString() ?? null,
      configured: rules !== null,
    };
  }

  /** Both numbers at the actor's region, or `null` when either is unset. */
  async rulesFor(actor: DatingActor): Promise<SpotlightRules | null> {
    const context = configContextOf(actor);
    try {
      const [minutes, multiplier] = await Promise.all([
        this.config.get('dating.spotlight_minutes', context),
        this.config.get('dating.spotlight_multiplier', context),
      ]);
      return { minutes, multiplier };
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  private async spend(actor: DatingActor): Promise<WalletReceipt> {
    try {
      return await this.wallet.spend({
        userId: actor.userId,
        kind: 'spotlight',
        entitlement: actor.entitlement,
        reference: 'spotlight',
        idempotencyKey: `spotlight:${actor.userId}:${randomUUID()}`,
      });
    } catch (error) {
      if (!(error instanceof WalletRefusedError)) throw error;
      throw error.refusal.kind === 'denied'
        ? consumableDenied(error.refusal.reason)
        : consumableExhausted('spotlight', error.refusal.resetsAt);
    }
  }
}
