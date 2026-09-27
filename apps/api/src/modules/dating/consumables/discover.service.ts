/**
 * Discover — the daily "Recommended for You" set (P68 · `DATE-3`; feature map
 * §15 row 4 "daily refresh (09:00), 4 Recommended for You, compatibility
 * weights, like / not-for-me / Note / SuperSwipe"; ADR-076 §9).
 *
 * ## One set per person per Discover day
 *
 * The day is `discoverDayOf` — the local date of the most recent
 * `discover.refresh_time` in the region's zone (`locale.default_timezone`) —
 * so the set changes at 09:00 local, not at midnight. It is drawn once, from
 * the same eligible pool the feed uses (`CandidateEngine.recommend`: every
 * filter, every exclusion, Spotlight included), ranked by
 * `discover.compatibility_weights` under the seed `discover:<day>:<viewer>`,
 * cut to `discover.recommended_count`, and **stored** — so it is the same set
 * all day whatever the candidate cache does, and two replicas drawing it at
 * once agree on the first one written.
 *
 * Like the quota's period key, the day is computed on every read: a set that
 * does not exist yet is drawn by the read that needs it. The `dating-discover`
 * job only warms tomorrow's for recent users; it is never the thing that makes
 * the set change.
 *
 * ## Actions are the existing routes
 *
 * Like and "not for me" are `POST /me/dating/swipes` (like / pass); Note and
 * SuperSwipe are this task's routes. A person acted on stays in the day's set
 * with `open: false`, so the tab still shows the four it promised; a person
 * blocked since, or whose profile is gone, leaves it.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  discoverDayOf,
  isoToZonedLocal,
  shiftLocalDate,
  zonedLocalToIso,
  type DatingDiscoverPage,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import { CandidateEngine } from '../candidates/candidate-engine.service.js';
import { DatingRejectedError, modeOff, surfaceOff } from '../dating-errors.js';
import { configContextOf, flagContextOf, placeOf, type DatingActor } from '../dating.types.js';
import { SwipeStore } from '../swipes/swipe.store.js';
import { DatingConsumablesStore, type StoredDiscoverSet } from './dating-consumables.store.js';

export interface DiscoverDay {
  readonly day: string;
  readonly refreshesAt: Date;
}

@Injectable()
export class DiscoverService {
  private readonly logger = new Logger(DiscoverService.name);

  constructor(
    private readonly store: DatingConsumablesStore,
    private readonly engine: CandidateEngine,
    private readonly swipes: SwipeStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    @Inject(SOCIAL_GRAPH) private readonly social: SocialGraph,
  ) {}

  async page(actor: DatingActor, now = new Date()): Promise<DatingDiscoverPage> {
    if (!(await this.flagOn(actor))) throw surfaceOff();
    const viewer = await this.profiles.viewerFactsOf(actor.userId, now, placeOf(actor));
    if (viewer === null || !viewer.datingEnabled) throw modeOff(viewer?.requires);

    const window = await this.dayOf(actor, now);
    const set = await this.ensureSet(actor, window, now);
    if (set === null) {
      return {
        day: window.day,
        refreshesAt: window.refreshesAt.toISOString(),
        items: [],
        reason: 'no_location',
      };
    }

    let blocked: ReadonlySet<string>;
    let answered: ReadonlySet<string>;
    try {
      [blocked, answered] = await Promise.all([
        this.social.blockedIdsFor(actor.userId).then((ids) => new Set(ids)),
        this.swipes.liveTargetsOf(actor.userId).then((ids) => new Set(ids)),
      ]);
    } catch (error) {
      this.logger.warn(
        `could not read blocks or swipes for ${actor.userId}; refusing Discover: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new DatingRejectedError('unavailable', 'People are unavailable right now.');
    }
    const ids = set.items.map((item) => item.userId);
    // P71 · `DATE-7`: the set is stored for the day, so a person who snoozed
    // (or went incognito) after it was drawn is filtered on every read.
    const [present, hidden] = await Promise.all([
      this.profiles.candidateFactsOf(ids),
      this.engine.hiddenFrom(actor.userId, ids, now),
    ]);

    return {
      day: set.day,
      refreshesAt: set.refreshesAt.toISOString(),
      items: set.items
        .filter(
          (item) =>
            !blocked.has(item.userId) && !hidden.has(item.userId) && present.has(item.userId),
        )
        .map((item) => ({
          userId: item.userId,
          distanceKm: item.distanceKm,
          open: !answered.has(item.userId),
        })),
      reason: null,
    };
  }

  /** The Discover day `now` falls in, and when the next one begins, in the actor's region. */
  async dayOf(actor: DatingActor, now: Date): Promise<DiscoverDay> {
    const context = configContextOf(actor);
    const [refreshTime, zone] = await Promise.all([
      this.config.get('discover.refresh_time', context),
      this.config.get('locale.default_timezone', context),
    ]);
    const local =
      isoToZonedLocal(now.toISOString(), zone) ?? isoToZonedLocal(now.toISOString(), 'UTC');
    if (local === undefined) throw new Error('UTC is unknown to this runtime');
    const day = discoverDayOf(local, refreshTime);
    const next =
      zonedLocalToIso({ date: shiftLocalDate(day, 1), time: refreshTime }, zone) ??
      zonedLocalToIso({ date: shiftLocalDate(day, 1), time: refreshTime }, 'UTC');
    return { day, refreshesAt: new Date(next ?? now.getTime() + 86_400_000) };
  }

  /**
   * The day's stored set, drawing and storing it first if it is missing.
   * `null` when the viewer has no location to draw from (nothing is stored,
   * so setting one fixes today's tab).
   */
  async ensureSet(
    actor: DatingActor,
    window: DiscoverDay,
    now: Date,
  ): Promise<StoredDiscoverSet | null> {
    const existing = await this.store.discoverSet(actor.userId, window.day);
    if (existing !== null) return existing;

    const context = configContextOf(actor);
    const [weights, count] = await Promise.all([
      this.config.get('discover.compatibility_weights', context),
      this.config.get('discover.recommended_count', context),
    ]);
    const drawn = await this.engine.recommend(actor, {
      weights,
      seed: `discover:${window.day}:${actor.userId}`,
      count,
      now,
    });
    if (drawn.reason === 'no_location') return null;

    return this.store.saveDiscoverSet(
      actor.userId,
      {
        day: window.day,
        items: drawn.items.map((item) => ({ userId: item.userId, distanceKm: item.distanceKm })),
        refreshesAt: window.refreshesAt,
      },
      actor.entitlement.country ?? null,
      now,
    );
  }

  private async flagOn(actor: DatingActor): Promise<boolean> {
    try {
      return await this.flags.isOn('discover', flagContextOf(actor));
    } catch {
      return false;
    }
  }
}
