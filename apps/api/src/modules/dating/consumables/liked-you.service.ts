/**
 * Liked You — the people who liked you and you have not answered (P68 ·
 * `DATE-5`; feature map §15 row 6 "blurred (free) / full (premium), grid,
 * Notes & SuperSwipes prioritized, filters, instant match"; ADR-076 §7).
 *
 * ## The shape is decided here, never by the client
 *
 * `can('dating.liked_you.full')`, peeked, picks one of two response shapes
 * (`DatingLikedYouPageSchema`):
 *
 * - **full** — each person's id, name, age, distance, verification, what the
 *   like carried (a Note's text and anchor), newest first inside the
 *   Notes-and-SuperSwipes tier then the plain tier; the basic filters apply;
 *   a cursor pages.
 * - **blurred** — how many, and for the first page only what each like
 *   carried and when. **No id, no name, no age, no distance, no Note text**:
 *   a blur a client applies to a full answer is a blur a client can remove,
 *   so the facts never leave the server (PRD §12 q394). The filters are not
 *   applied — a filter on a hidden population answers questions about it —
 *   and the page does not page.
 *
 * ## Instant match
 *
 * Liking somebody back is an ordinary `POST /me/dating/swipes` like (the
 * like quota applies): their like is already there, so the answer is
 * `mutual: true` and P67's listener opens the match at once. Nothing here
 * writes (PRD §12 q393).
 *
 * ## Who is left out
 *
 * Anybody the viewer holds a live swipe on (answered), anybody blocked either
 * way (`SOCIAL_GRAPH`, fail closed), anybody with no profile, and anybody whose
 * Date Mode is off where `dating.mode_off_effects.hiddenFromCandidates` hides
 * them — the rules the feed applies.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ageFromBirthDays,
  birthDaysOf,
  compareLikedYou,
  decodeCursor,
  DatingLikedYouCursorSchema,
  encodeCursor,
  haversineMetres,
  likedYouTier,
  type DatingLikedYouFullItem,
  type DatingLikedYouPage,
  type DatingLikedYouQuery,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  DATING_PROFILES,
  type DatingProfileFacts,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import { DatingRejectedError, modeOff, surfaceOff } from '../dating-errors.js';
import { configContextOf, flagContextOf, placeOf, type DatingActor } from '../dating.types.js';
import { DatingConsumablesStore, type IncomingLike } from './dating-consumables.store.js';

/**
 * How many unanswered likes one read considers, newest first. A performance
 * bound, not a product rule: the facts port and the filters run in memory,
 * and a person with more than this many unanswered likes sees the newest
 * (PRD §12 q394).
 */
export const LIKED_YOU_SCAN_LIMIT = 1_000;
const DEFAULT_PAGE = 20;

interface Candidate {
  readonly like: IncomingLike;
  readonly facts: DatingProfileFacts;
}

@Injectable()
export class LikedYouService {
  private readonly logger = new Logger(LikedYouService.name);

  constructor(
    private readonly store: DatingConsumablesStore,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    private readonly config: ConfigStore,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    @Inject(SOCIAL_GRAPH) private readonly social: SocialGraph,
  ) {}

  async page(
    actor: DatingActor,
    query: DatingLikedYouQuery,
    now = new Date(),
  ): Promise<DatingLikedYouPage> {
    if (!(await this.flagOn(actor))) throw surfaceOff();
    const viewer = await this.profiles.viewerFactsOf(actor.userId, now, placeOf(actor));
    if (viewer === null || !viewer.datingEnabled) throw modeOff(viewer?.requires);

    const [full, candidates] = await Promise.all([
      this.resolver.can(actor.entitlement, 'dating.liked_you.full', { consume: false }),
      this.population(actor),
    ]);
    const limit = query.limit ?? DEFAULT_PAGE;
    const ordered = candidates.toSorted((a, b) => compareLikedYou(orderable(a), orderable(b)));

    if (!full.allowed) {
      return {
        mode: 'blurred',
        total: ordered.length,
        items: ordered.slice(0, limit).map(({ like }) => ({
          signal: like.signal?.kind ?? null,
          likedAt: like.likedAt.toISOString(),
        })),
        nextCursor: null,
        reason: full.reason,
      };
    }

    const items = ordered
      .map((candidate) => toFullItem(candidate, viewer.location, now))
      .filter((item) => matchesFilters(item, query));
    const cursor = decodeCursor(DatingLikedYouCursorSchema, query.cursor);
    const start =
      cursor === null
        ? 0
        : items.findIndex(
            (item) =>
              compareLikedYou(
                { likerId: item.userId, signal: item.signal, likedAt: item.likedAt },
                {
                  likerId: cursor.after,
                  signal: cursor.tier === 0 ? 'note' : null,
                  likedAt: cursor.likedAt,
                },
              ) > 0,
          );
    const from = start === -1 ? items.length : start;
    const pageItems = items.slice(from, from + limit);
    const last = pageItems.at(-1);
    return {
      mode: 'full',
      total: items.length,
      items: pageItems,
      nextCursor:
        last !== undefined && from + limit < items.length
          ? encodeCursor({
              tier: likedYouTier(last.signal),
              likedAt: last.likedAt,
              after: last.userId,
            })
          : null,
    };
  }

  /** Everyone left in the grid, facts attached. Throws rather than shows a blocked person. */
  private async population(actor: DatingActor): Promise<Candidate[]> {
    const likes = await this.store.incomingLikes(actor.userId, LIKED_YOU_SCAN_LIMIT);
    if (likes.length === 0) return [];

    let blocked: ReadonlySet<string>;
    try {
      blocked = new Set(await this.social.blockedIdsFor(actor.userId));
    } catch (error) {
      this.logger.warn(
        `could not read blocks for ${actor.userId}; refusing Liked You: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new DatingRejectedError('unavailable', 'People are unavailable right now.');
    }

    const open = likes.filter((like) => !blocked.has(like.likerId));
    const facts = await this.profiles.candidateFactsOf(open.map((like) => like.likerId));
    const effects = await this.config.get('dating.mode_off_effects', configContextOf(actor));

    const population: Candidate[] = [];
    for (const like of open) {
      const found = facts.get(like.likerId);
      if (found === undefined) continue;
      if (!found.datingEnabled && effects.hiddenFromCandidates) continue;
      population.push({ like, facts: found });
    }
    return population;
  }

  private async flagOn(actor: DatingActor): Promise<boolean> {
    try {
      return await this.flags.isOn('liked_you', flagContextOf(actor));
    } catch {
      // Every flag failure resolves off (CLAUDE.md, flags).
      return false;
    }
  }
}

/* ------------------------------------------------------------------ pure */

function orderable(candidate: Candidate): {
  likerId: string;
  signal: 'superswipe' | 'note' | null;
  likedAt: string;
} {
  return {
    likerId: candidate.like.likerId,
    signal: candidate.like.signal?.kind ?? null,
    likedAt: candidate.like.likedAt.toISOString(),
  };
}

export function toFullItem(
  candidate: Candidate,
  viewerLocation: { lat: number; lon: number } | null,
  now: Date,
): DatingLikedYouFullItem {
  const { like, facts } = candidate;
  const birthdate = facts.answers.find((answer) => answer.key === 'birthdate')?.value;
  const birthDays = typeof birthdate === 'string' ? birthDaysOf(birthdate) : undefined;
  const distanceKm =
    viewerLocation === null || facts.location === null
      ? null
      : Math.round(
          haversineMetres(
            { latitude: viewerLocation.lat, longitude: viewerLocation.lon },
            { latitude: facts.location.lat, longitude: facts.location.lon },
          ) / 100,
        ) / 10;
  return {
    userId: like.likerId,
    displayName: facts.displayName,
    age: birthDays === undefined ? null : ageFromBirthDays(birthDays, now),
    distanceKm,
    verified: facts.verified,
    signal: like.signal?.kind ?? null,
    note:
      like.signal?.kind === 'note' && like.signal.noteText !== null
        ? { text: like.signal.noteText, anchor: like.signal.anchor }
        : null,
    likedAt: like.likedAt.toISOString(),
  };
}

/** The basic filters. An unknown age or distance never passes a bound on it. */
export function matchesFilters(item: DatingLikedYouFullItem, query: DatingLikedYouQuery): boolean {
  if (query.signal !== undefined && item.signal !== query.signal) return false;
  if (query.verifiedOnly === true && !item.verified) return false;
  if (query.minAge !== undefined && (item.age === null || item.age < query.minAge)) return false;
  if (query.maxAge !== undefined && (item.age === null || item.age > query.maxAge)) return false;
  if (
    query.maxDistanceKm !== undefined &&
    (item.distanceKm === null || item.distanceKm > query.maxDistanceKm)
  ) {
    return false;
  }
  return true;
}
