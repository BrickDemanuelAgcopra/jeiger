/**
 * Date Mode (`AUTH-5`) — the toggle, its precondition, and its effects.
 *
 * PRD `AUTH-5` asks for "a Date Mode toggle with defined effect on matches and
 * chats"; PRD `AUTH-2` makes a verified phone number mandatory before it can be
 * turned on. Both halves live here, and the *effects* are a config row
 * (`dating.mode_off_effects`) rather than branches spread across the dating,
 * match and messaging modules — see `DatingModeOffEffectsSchema`.
 *
 * **The precondition is read from the principal, not from `users`.**
 * `Principal.phoneVerified` is what `JwtAuthGuard` already established from the
 * row it already loaded. Reading `users` from here would be the boundary
 * violation CLAUDE.md names outright, and re-asking identity for it would be a
 * second query for a fact the request is already carrying.
 *
 * **A region can require a photo verification too** (P70, `VER-1`, PRD §12.1
 * #5). `DateModeVerificationRule` answers it from this module's own
 * `user_badges`; enabling is refused with `selfie_unverified` and
 * `describe()` says so first. Phone comes first when both are missing, because
 * the phone is the precondition of Date Mode everywhere.
 *
 * **Turning the mode off is never blocked.** The precondition guards *enabling*
 * only. A user whose number stopped being verified — a support action, an
 * erasure — must still be able to leave the mode, and a toggle that can be
 * entered but not left is not a toggle.
 *
 * **The profile row is created lazily.** `INSERT … ON CONFLICT DO NOTHING`, on
 * the first write. Registration does not create one, because that would mean
 * `identity` writing a `profile` table. Two concurrent first toggles both
 * insert; the primary key on `user_id` decides, and the conflict clause makes
 * the loser a no-op rather than an error.
 *
 * **The change is announced, not enacted here.** `user.mode_changed` goes on
 * the bus; candidate generation (P65), match timers (P67) and the search
 * indexer (P21) react to it. A toggle that called each of them would grow a
 * dependency every time the product added an effect — and the effects are
 * exactly the list `dating.mode_off_effects` says can change without a deploy.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type {
  DatingModeOffEffects,
  DatingModeResponse,
  FlagContext,
  FlagUserType,
} from '@jeiger/contracts';
import { Repository } from 'typeorm';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { ConfigStore } from '../config/config-store.service.js';
import { ModeUnavailableError } from '../identity/identity.types.js';
import { Profile } from './entities/profile.entity.js';
import { DateModeVerificationRule } from './mode/date-mode-verification.rule.js';

/** Who is asking, as the guard established it. */
export interface DatingModeActor {
  readonly userId: string;
  /** `AUTH-2`. False blocks enabling and nothing else. */
  readonly phoneVerified: boolean;
  /** Resolves the config row at the right region, and the region's verification rule. */
  readonly country?: string | undefined;
  readonly city?: string | undefined;
  readonly userType?: FlagUserType | undefined;
}

type BlockedReason = DatingModeResponse['blockedReason'];

function flagContextOf(actor: DatingModeActor): FlagContext {
  return {
    userId: actor.userId,
    ...(actor.country === undefined ? {} : { country: actor.country }),
    ...(actor.city === undefined ? {} : { city: actor.city }),
    ...(actor.userType === undefined ? {} : { userType: actor.userType }),
  };
}

@Injectable()
export class DatingModeService {
  private readonly logger = new Logger(DatingModeService.name);

  constructor(
    @InjectRepository(Profile) private readonly profiles: Repository<Profile>,
    private readonly config: ConfigStore,
    private readonly events: EventBusPublisher,
    private readonly verification: DateModeVerificationRule,
  ) {}

  /** Is Date Mode on for this account? The `can()` hook's whole question. */
  async isEnabled(userId: string): Promise<boolean> {
    const profile = await this.profiles.findOne({ where: { userId } });
    // No row means the toggle was never touched, which is off — the same answer
    // the column's default gives, without creating a row to read it.
    return profile?.datingEnabled ?? false;
  }

  /** The settings screen's whole payload. */
  async describe(actor: DatingModeActor): Promise<DatingModeResponse> {
    const profile = await this.profiles.findOne({ where: { userId: actor.userId } });
    const enabled = profile?.datingEnabled ?? false;
    const blockedReason = await this.blockedReason(actor);

    return {
      enabled,
      canEnable: blockedReason === null,
      blockedReason,
      changedAt: profile?.datingChangedAt?.toISOString() ?? null,
      offEffects: await this.offEffects(actor.country),
    };
  }

  /**
   * Turn the mode on or off.
   *
   * Idempotent: setting it to what it already is writes nothing and publishes
   * nothing, so a client that retries a request does not emit a second
   * `user.mode_changed` for a change that did not happen.
   */
  async set(actor: DatingModeActor, enabled: boolean): Promise<DatingModeResponse> {
    if (enabled) {
      const blocked = await this.blockedReason(actor);
      if (blocked === 'phone_unverified') {
        throw new ModeUnavailableError(
          'dating',
          'phone_unverified',
          'Date Mode needs a verified phone number.',
        );
      }
      if (blocked === 'selfie_unverified') {
        throw new ModeUnavailableError(
          'dating',
          'selfie_unverified',
          'Date Mode needs a photo verification where you are.',
        );
      }
    }

    const previous = await this.isEnabled(actor.userId);
    if (previous === enabled) return this.describe(actor);

    const now = new Date();
    await this.profiles
      .createQueryBuilder()
      .insert()
      .into(Profile)
      .values({ userId: actor.userId, datingEnabled: enabled, datingChangedAt: now })
      .orUpdate(['dating_enabled', 'dating_changed_at'], ['user_id'])
      .execute();

    await this.announce(actor.userId, enabled, now);
    this.logger.log(`user ${actor.userId} turned Date Mode ${enabled ? 'on' : 'off'}`);

    return this.describe(actor);
  }

  /** Why enabling is refused right now, or `null` when it is not. */
  private async blockedReason(actor: DatingModeActor): Promise<BlockedReason> {
    if (!actor.phoneVerified) return 'phone_unverified';
    return (await this.verification.blocks(actor.userId, flagContextOf(actor)))
      ? 'selfie_unverified'
      : null;
  }

  /** What being off means right now, resolved at the caller's region. */
  async offEffects(country: string | undefined): Promise<DatingModeOffEffects> {
    return this.config.get(
      'dating.mode_off_effects',
      country === undefined ? {} : { region: country },
    );
  }

  /**
   * Publish `user.mode_changed`.
   *
   * Best-effort, and logged at `error` when it fails: the toggle is already
   * committed, and refusing the request would leave the user unable to see the
   * change they just made. A missed event costs a stale search document until
   * the next reindex, which is the recoverable side of that trade.
   */
  private async announce(userId: string, enabled: boolean, at: Date): Promise<void> {
    try {
      await this.events.publish({
        name: 'user.mode_changed',
        actor: { type: 'user', id: userId },
        subject: { type: 'user', id: userId },
        payload: { userId, mode: 'dating', enabled, changedAt: at.toISOString() },
      });
    } catch (error) {
      this.logger.error(
        `could not publish user.mode_changed for ${userId}; the toggle is set but consumers ` +
          'have not been told: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
