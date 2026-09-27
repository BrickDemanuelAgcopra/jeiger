/**
 * The candidate engine (P65 · `DATE-2`; PDD §10; ADR-073 §4, §6).
 *
 * PDD §10 in one sentence: *OpenSearch query with geo radius and hard filters
 * → top-K → weighted ranking with Premium+ priority and fast-track likes →
 * Redis-cached page.* This service is that sentence, in that order, and it
 * decides nothing the pure functions do not: the query is
 * `buildPeopleQuery`, the order is `rankCandidates`, the seed is
 * `candidateSeed`, and what this file adds is the reads around them.
 *
 * ## Determinism is the design, not a test
 *
 * The ordering is a function of (viewer, UTC day, effective filters, rules,
 * pool). The cache is keyed by exactly those, so a hit and a miss serve the
 * same page; a cursor carries its seed, so a viewer paging across midnight
 * keeps their ordering; and a lost Redis costs one recomputation.
 *
 * ## Exclusions are applied twice
 *
 * Blocks (`SOCIAL_GRAPH`) and what P66/P67 register are put in the query's
 * `must_not` *and* filtered out of the cached page on every read. The second
 * is what makes a block placed a minute ago take effect without a `SCAN` over
 * the cache. A failing exclusion source fails the page — showing somebody
 * their blocker cannot be taken back.
 *
 * ## Snooze and Incognito are applied at read time, to every page (P71)
 *
 * `DATE-7`: a snoozed dater is shown to nobody, an incognito dater only to
 * people they have liked. The index already hides the snoozed
 * (`searchable: false`, the `'snooze'` contributor), but a document is
 * rewritten only when the CDC consumer gets to it and a page may come from a
 * cache built before the snooze — so the whole ordering is filtered on every
 * read through `DatingVisibilityStore` (one indexed query) and
 * `visibleToViewer`, and Incognito, which no index document can express per
 * viewer, is decided only here. A failed read fails the page, the
 * exclusions' posture: showing somebody who asked to be hidden cannot be
 * taken back.
 *
 * ## Premium filters are re-asked at read time
 *
 * A saved advanced filter belongs to a plan the viewer may no longer hold.
 * `can('filters.advanced')` and `can('filters.ethnicity')` are asked on every
 * page (cached by the resolver) and a denied tier is dropped from the query
 * — degraded, not refused: the route is a read, and `PUT …/advanced` is
 * where a Free account meets the 403.
 */

import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  candidateSeed,
  decodeCursor,
  DatingCandidateCursorSchema,
  encodeCursor,
  PEOPLE_FIELDS,
  rankCandidates,
  visibleToViewer,
  type ConfigContext,
  type DatingAdvancedFilters,
  type DatingCandidate,
  type DatingCandidatePage,
  type DatingWeights,
  type RankableCandidate,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
  type ViewerDatingFacts,
} from '../../profile/directory/dating-profiles.port.js';
import { ProfileFieldService } from '../../profile/fields/profile-field.service.js';
import { PEOPLE_INDEX, type PeopleIndexPort } from '../../search/query/people-index.port.js';
import type { SearchHit } from '../../search/index/search-index.service.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import { DatingRejectedError, modeOff } from '../dating-errors.js';
import { configContextOf, placeOf, type DatingActor } from '../dating.types.js';
import { DatingConsumablesStore } from '../consumables/dating-consumables.store.js';
import { DatingVisibilityStore } from '../visibility/dating-visibility.store.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import {
  DatingPreferencesStore,
  type DatingPreferences,
} from '../preferences/dating-preferences.store.js';
import { CandidateCache } from './candidate-cache.js';
import { CandidateExclusionRegistry } from './candidate-exclusion.registry.js';
import { INCOMING_LIKES, type IncomingLikes } from './incoming-likes.port.js';
import {
  buildPeopleQuery,
  type AdvancedFieldKind,
  type PeopleQueryInput,
  type PeopleQueryViewer,
} from './people-query.builder.js';

const ETHNICITY_KEY = 'ethnicity';

export interface CandidatePageRequest {
  readonly cursor?: string | undefined;
  readonly limit: number;
  readonly now?: Date | undefined;
}

/** What the viewer may filter on right now, as `can()` answers it. */
export interface FilterAccess {
  readonly advanced: boolean;
  readonly ethnicity: boolean;
}

@Injectable()
export class CandidateEngine {
  private readonly logger = new Logger(CandidateEngine.name);

  constructor(
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    private readonly preferences: DatingPreferencesStore,
    private readonly fields: ProfileFieldService,
    @Inject(SOCIAL_GRAPH) private readonly social: SocialGraph,
    private readonly exclusions: CandidateExclusionRegistry,
    @Inject(INCOMING_LIKES) private readonly likes: IncomingLikes,
    @Inject(PEOPLE_INDEX) private readonly index: PeopleIndexPort,
    private readonly cache: CandidateCache,
    private readonly config: ConfigStore,
    private readonly resolver: EntitlementResolver,
    private readonly consumables: DatingConsumablesStore,
    private readonly visibility: DatingVisibilityStore,
  ) {}

  async page(actor: DatingActor, request: CandidatePageRequest): Promise<DatingCandidatePage> {
    const now = request.now ?? new Date();
    const prepared = await this.prepare(actor, now);
    if (prepared === null) return { items: [], nextCursor: null, reason: 'no_location' };
    const { viewer, base, excluded, configContext, weights, ttl } = prepared;

    const cursor = decodeCursor(DatingCandidateCursorSchema, request.cursor);
    const seed = cursor?.seed ?? candidateSeed(actor.userId, utcDay(now));
    const fingerprint = fingerprintOf(base, weights);
    const key = { viewerId: actor.userId, seed, fingerprint };

    const order =
      (await this.cache.read(key)) ??
      (await this.build(base, viewer, weights, seed, [...excluded], ttl, key, configContext));

    const hidden = await this.hiddenFrom(
      actor.userId,
      order.map((item) => item.userId),
      now,
    );
    const visible = order.filter((item) => !excluded.has(item.userId) && !hidden.has(item.userId));
    const start = cursor === null ? 0 : positionAfter(visible, cursor.after);
    const items = visible.slice(start, start + request.limit);
    const last = items.at(-1);
    const nextCursor =
      last !== undefined && start + request.limit < visible.length
        ? encodeCursor({ seed, after: last.userId })
        : null;

    return { items, nextCursor, reason: null };
  }

  /**
   * P68 · `DATE-3`: the Discover tab's Recommended set — the same eligible
   * pool the feed draws from (every hard, basic and allowed advanced filter,
   * every exclusion), ranked by a caller-supplied weight set
   * (`discover.compatibility_weights`) under a caller-supplied seed, and cut
   * to `count`. Uncached: Discover stores the set it draws for the whole day.
   */
  async recommend(
    actor: DatingActor,
    request: {
      readonly weights: DatingWeights;
      readonly seed: string;
      readonly count: number;
      readonly now: Date;
    },
  ): Promise<{ items: DatingCandidate[]; reason: 'no_location' | null }> {
    const prepared = await this.prepare(actor, request.now);
    if (prepared === null) return { items: [], reason: 'no_location' };
    const { viewer, base, excluded, configContext } = prepared;

    const boost = await this.spotlightMultiplier(configContext);
    const hits = await this.retrieve({ ...base, excludeIds: [...excluded], relaxed: false });
    const ranked = await this.rank(
      hits,
      viewer,
      request.weights,
      request.seed,
      false,
      request.now,
      boost,
    );
    const hidden = await this.hiddenFrom(
      actor.userId,
      ranked.map((item) => item.userId),
      request.now,
    );
    return {
      items: ranked
        .filter((item) => !excluded.has(item.userId) && !hidden.has(item.userId))
        .slice(0, request.count),
      reason: null,
    };
  }

  /**
   * P71 · `DATE-7`: who among these candidates this viewer may not see by
   * Snooze or Incognito — `visibleToViewer` over the stored modes, with
   * "liked the viewer" asked only for the incognito ones. Throws rather than
   * shows.
   */
  async hiddenFrom(viewerId: string, ids: readonly string[], now: Date): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    try {
      const { snoozed, incognito } = await this.visibility.hiddenCandidatesAmong(ids, now);
      const askLikes = [...incognito].filter((id) => !snoozed.has(id));
      const liked =
        askLikes.length === 0 ? new Set<string>() : await this.likes.likedBy(viewerId, askLikes);
      const hidden = new Set<string>();
      for (const id of new Set([...snoozed, ...incognito])) {
        const visible = visibleToViewer(
          { snoozed: snoozed.has(id), incognito: incognito.has(id) },
          liked.has(id),
        );
        if (!visible) hidden.add(id);
      }
      return hidden;
    } catch (error) {
      this.logger.warn(
        `could not read Snooze/Incognito for ${viewerId}'s page; refusing it: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new DatingRejectedError('unavailable', 'People are unavailable right now.');
    }
  }

  /** Everything a page or a recommendation needs before retrieval. `null`: no location. */
  private async prepare(
    actor: DatingActor,
    now: Date,
  ): Promise<{
    viewer: ViewerDatingFacts;
    base: Omit<PeopleQueryInput, 'excludeIds' | 'relaxed'>;
    excluded: Set<string>;
    configContext: ConfigContext;
    weights: DatingWeights;
    ttl: number;
  } | null> {
    const viewer = await this.profiles.viewerFactsOf(actor.userId, now, placeOf(actor));
    if (viewer === null || !viewer.datingEnabled) throw modeOff(viewer?.requires);
    if (viewer.location === null) return null;

    const [preferences, access, excluded] = await Promise.all([
      this.preferences.find(actor.userId),
      this.access(actor),
      this.excludedFor(actor.userId),
    ]);
    const configContext = configContextOf(actor);
    const [weights, poolSize, ttl, defaultRadius, maxRadius] = await Promise.all([
      this.config.get('dating.weights', configContext),
      this.config.get('dating.candidate_pool_size', configContext),
      this.config.get('dating.candidate_cache_seconds', configContext),
      this.config.get('search.default_radius_km', configContext),
      this.config.get('search.max_radius_km', configContext),
    ]);
    const distanceKm = Math.min(preferences.basic.distanceKm ?? defaultRadius, maxRadius);
    const { advanced, kinds, ethnicity } = await this.effectiveAdvanced(preferences, access, actor);

    const queryViewer: PeopleQueryViewer = {
      userId: viewer.userId,
      ageYears: viewer.ageYears,
      gender: viewer.gender,
      seeking: viewer.seeking,
      interests: viewer.interests,
      location: viewer.location,
    };
    const base: Omit<PeopleQueryInput, 'excludeIds' | 'relaxed'> = {
      viewer: queryViewer,
      basic: preferences.basic,
      distanceKm,
      advanced,
      advancedKinds: kinds,
      ethnicity,
      size: poolSize,
      now,
    };
    return { viewer, base, excluded, configContext, weights, ttl };
  }

  /** What the viewer may filter on, asked without consuming anything. */
  async access(actor: DatingActor): Promise<FilterAccess> {
    const [advanced, ethnicity] = await Promise.all([
      this.resolver.can(actor.entitlement, 'filters.advanced', { consume: false }),
      this.resolver.can(actor.entitlement, 'filters.ethnicity', { consume: false }),
    ]);
    return { advanced: advanced.allowed, ethnicity: ethnicity.allowed };
  }

  /* ---------------------------------------------------------------- private */

  private async build(
    base: Omit<PeopleQueryInput, 'excludeIds' | 'relaxed'>,
    viewer: ViewerDatingFacts,
    weights: DatingWeights,
    seed: string,
    excludeIds: readonly string[],
    ttl: number,
    key: { viewerId: string; seed: string; fingerprint: string },
    configContext: ConfigContext,
  ): Promise<DatingCandidate[]> {
    const boost = await this.spotlightMultiplier(configContext);
    const strict = await this.retrieve({ ...base, excludeIds, relaxed: false });
    const ranked = await this.rank(strict, viewer, weights, seed, false, base.now, boost);

    let relaxed: DatingCandidate[] = [];
    if (base.basic.showOthersWhenExhausted && strict.length < base.size) {
      const found = strict.map((hit) => hit.id);
      const more = await this.retrieve({
        ...base,
        excludeIds: [...excludeIds, ...found],
        relaxed: true,
      });
      relaxed = await this.rank(more, viewer, weights, seed, true, base.now, boost);
    }

    const order = [...ranked, ...relaxed];
    await this.cache.write(key, order, ttl);
    return order;
  }

  private async retrieve(input: PeopleQueryInput): Promise<readonly SearchHit[]> {
    try {
      const found = await this.index.search(buildPeopleQuery(input));
      return found.hits;
    } catch (error) {
      this.logger.warn(
        `people index unavailable for ${input.viewer.userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new DatingRejectedError('unavailable', 'People are unavailable right now.');
    }
  }

  private async rank(
    hits: readonly SearchHit[],
    viewer: ViewerDatingFacts,
    weights: DatingWeights,
    seed: string,
    relaxed: boolean,
    now: Date,
    spotlightMultiplier: number,
  ): Promise<DatingCandidate[]> {
    if (hits.length === 0) return [];
    const ids = hits.map((hit) => hit.id);
    // TASK-092g · read even when the region has no multiplier: a window bought
    // from a boost pack carries its own.
    const [liked, spotlit] = await Promise.all([
      this.likes.likedBy(viewer.userId, ids),
      this.spotlitAmong(ids, now),
    ]);
    const pool: RankableCandidate[] = hits.map((hit) => {
      const own = spotlit.multipliers.get(hit.id);
      return {
        ...toRankable(hit, liked.has(hit.id)),
        spotlight: spotlit.live.has(hit.id),
        ...(own === undefined ? {} : { spotlightMultiplier: own }),
      };
    });
    return rankCandidates(
      pool,
      weights,
      seed,
      { interests: viewer.interests },
      {
        spotlightMultiplier,
      },
    ).map((entry) => ({
      userId: entry.userId,
      distanceKm: entry.distanceKm,
      relaxed,
    }));
  }

  /**
   * `dating.spotlight_multiplier` at the viewer's region (P68), or 1 — no
   * boost — while it has no row. A Spotlight cannot be bought then anyway.
   */
  private async spotlightMultiplier(context: ConfigContext): Promise<number> {
    try {
      return await this.config.get('dating.spotlight_multiplier', context);
    } catch (error) {
      // Unset is the shipped state and says nothing; anything else is logged.
      // Either way the page ranks without the boost rather than failing.
      if (!(error instanceof ConfigValueUnavailableError)) {
        this.logger.warn(
          `could not read dating.spotlight_multiplier; ranking without Spotlight: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
      return 1;
    }
  }

  /**
   * Who in the pool is inside a Spotlight window. A boost is an addition to
   * the page, never a condition of it: a failed read ranks without it.
   */
  private async spotlitAmong(
    ids: readonly string[],
    now: Date,
  ): Promise<{ live: Set<string>; multipliers: Map<string, number> }> {
    try {
      const [live, multipliers] = await Promise.all([
        this.consumables.spotlightedAmong(ids, now),
        this.consumables.spotlightMultipliersAmong(ids, now),
      ]);
      return { live, multipliers };
    } catch (error) {
      this.logger.warn(
        `could not read Spotlight windows; ranking without them: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { live: new Set(), multipliers: new Map() };
    }
  }

  /** Blocks, plus whatever P66/P67 registered. Throws rather than shows. */
  private async excludedFor(viewerId: string): Promise<Set<string>> {
    try {
      const [blocked, registered] = await Promise.all([
        this.social.blockedIdsFor(viewerId),
        this.exclusions.excludedIdsFor(viewerId),
      ]);
      return new Set([...blocked, ...registered]);
    } catch (error) {
      this.logger.warn(
        `could not resolve exclusions for ${viewerId}; refusing the page: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new DatingRejectedError('unavailable', 'People are unavailable right now.');
    }
  }

  /**
   * The advanced filters the viewer may use right now, with each field's
   * clause kind, and the ethnicity filter when both saved and allowed.
   */
  private async effectiveAdvanced(
    preferences: DatingPreferences,
    access: FilterAccess,
    actor: DatingActor,
  ): Promise<{
    advanced: DatingAdvancedFilters;
    kinds: Map<string, AdvancedFieldKind>;
    ethnicity: readonly string[] | undefined;
  }> {
    const saved = preferences.advanced;
    const savedEthnicity = saved[ETHNICITY_KEY];
    const ethnicity =
      access.ethnicity && Array.isArray(savedEthnicity) ? savedEthnicity : undefined;

    const advanced: Record<string, DatingAdvancedFilters[string]> = {};
    const kinds = new Map<string, AdvancedFieldKind>();
    if (access.advanced) {
      const fields = await this.fields.forCountry(actor.entitlement.country);
      for (const field of fields) {
        const value = saved[field.key];
        if (value === undefined || field.key === ETHNICITY_KEY) continue;
        if (!field.premium || !field.filterable || field.status !== 'active') continue;
        const kind = kindOf(field.type);
        if (kind === undefined) continue;
        advanced[field.key] = value;
        kinds.set(field.key, kind);
      }
    }
    return { advanced, kinds, ethnicity };
  }
}

/* ------------------------------------------------------------------ pure */

export function kindOf(type: string): AdvancedFieldKind | undefined {
  if (type === 'single_select' || type === 'multi_select') return 'select';
  if (type === 'number') return 'number';
  return undefined;
}

/** `YYYY-MM-DD` in UTC — the day the seed rotates on. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Where to resume: after `after`, or from the start when it is gone. */
export function positionAfter(order: readonly DatingCandidate[], after: string): number {
  const index = order.findIndex((item) => item.userId === after);
  return index === -1 ? 0 : index + 1;
}

/** A stable digest of everything that decides the ordering but the seed. */
export function fingerprintOf(
  base: Omit<PeopleQueryInput, 'excludeIds' | 'relaxed' | 'now'> & { now: Date },
  weights: DatingWeights,
): string {
  const material = {
    viewer: {
      ageYears: base.viewer.ageYears ?? null,
      gender: base.viewer.gender ?? null,
      seeking: [...base.viewer.seeking].toSorted(),
      interests: [...base.viewer.interests].toSorted(),
      location: base.viewer.location,
    },
    basic: base.basic,
    distanceKm: base.distanceKm,
    advanced: Object.fromEntries(
      Object.entries(base.advanced).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    ethnicity: base.ethnicity === undefined ? null : [...base.ethnicity].toSorted(),
    size: base.size,
    day: utcDay(base.now),
    weights,
  };
  return createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 32);
}

/** One hit, as ranking takes it. */
export function toRankable(hit: SearchHit, likedYou: boolean): RankableCandidate {
  const source = hit.source as {
    attributes?: {
      terms?: Record<string, unknown>;
      bool?: Record<string, unknown>;
    };
    verified?: unknown;
    updatedAt?: unknown;
  };
  const interests = source.attributes?.terms?.['interests'];
  const distance = hit.sort?.[0];
  const updatedAt =
    typeof source.updatedAt === 'string' ? Date.parse(source.updatedAt) : Number.NaN;
  return {
    userId: hit.id,
    distanceKm: typeof distance === 'number' && Number.isFinite(distance) ? distance : null,
    updatedAtMs: Number.isNaN(updatedAt) ? 0 : updatedAt,
    interests: Array.isArray(interests)
      ? interests.filter((item): item is string => typeof item === 'string')
      : [],
    verified: source.verified === true,
    priority: source.attributes?.bool?.[PEOPLE_FIELDS.priority] === true,
    likedYou,
  };
}
