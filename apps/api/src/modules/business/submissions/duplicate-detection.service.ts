/**
 * Feature map §8's "duplicate-detection engine" — the query and the thresholds
 * around a pure decision (`BIZ-2`).
 *
 * The *decision* is `scoreBusinessDuplicate` in `@jeiger/contracts`: name
 * similarity, distance and phone, reduced to a verdict. This is everything
 * else, and the split is the one `GeoFeatureRuleService` and
 * `CategoryEligibilityService` already make — so the semantics can be argued
 * with in a unit test that has no database, and so an admin console can preview
 * a threshold change before saving it.
 *
 * **The candidate query deliberately over-fetches.** It asks for anything whose
 * name is trigram-similar *or* whose pin is within
 * `DUPLICATE_CANDIDATE_RADIUS_M` *or* whose phone matches — a much wider net
 * than the thresholds — because a candidate the query misses is a duplicate
 * nobody ever sees. Narrowing it in SQL would also put the rule in two places,
 * with a trigram operator and a Levenshtein ratio disagreeing about what
 * "similar" means.
 *
 * **The thresholds are `config`, resolved at the submission's own region.** So
 * an operator running a dense market can tighten proximity without a deploy,
 * and without changing it everywhere else.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  PUBLIC_BUSINESS_STATUSES,
  scoreBusinessDuplicate,
  strongestDuplicate,
  type ConfigContext,
  type Coordinates,
  type DuplicateScore,
  type DuplicateSuggestion,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { DUPLICATE_CANDIDATE_LIMIT, DUPLICATE_CANDIDATE_RADIUS_M } from '../business.constants.js';
import { BusinessStore } from '../business.store.js';

/** What is being checked for duplication. */
export interface DuplicateSubject {
  readonly name: string;
  readonly coordinates: Coordinates | null;
  readonly phone: string | null;
}

/** The strongest match, if anything reached review. */
export interface DuplicateFinding {
  readonly businessId: string;
  readonly businessName: string;
  readonly score: DuplicateScore;
}

@Injectable()
export class DuplicateDetectionService {
  private readonly logger = new Logger(DuplicateDetectionService.name);

  constructor(
    private readonly store: BusinessStore,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The listing this submission is most likely a duplicate of.
   *
   * `undefined` means nothing reached even the review threshold. A caller reads
   * `finding.score.verdict`: `duplicate` refuses the submission outright,
   * `review` records the match on the row and sends it to a human.
   */
  async check(
    subject: DuplicateSubject,
    context: ConfigContext = {},
  ): Promise<DuplicateFinding | undefined> {
    const thresholds = await this.config.get('business.duplicate_thresholds', context);

    const candidates = await this.store.duplicateCandidates(
      subject,
      DUPLICATE_CANDIDATE_RADIUS_M,
      DUPLICATE_CANDIDATE_LIMIT,
      undefined,
    );

    if (candidates.length === DUPLICATE_CANDIDATE_LIMIT) {
      // Not an error — the scorer still answers — but worth knowing about: a
      // market where every submission hits the ceiling is one where the
      // candidate query needs narrowing rather than the thresholds.
      this.logger.warn(
        `duplicate check for "${subject.name}" hit the ${DUPLICATE_CANDIDATE_LIMIT}-candidate ceiling`,
      );
    }

    const best = strongestDuplicate(subject, candidates, thresholds);
    if (best === undefined) return undefined;

    /*
     * TASK-266: an `add` now creates its listing `pending` at intake. Another
     * person's unreviewed add is not public, so it is never named in a refusal
     * ("…is already listed here") — the match goes to the reviewer instead.
     */
    const score =
      best.score.verdict === 'duplicate' && !PUBLIC_BUSINESS_STATUSES.includes(best.match.status)
        ? { ...best.score, verdict: 'review' as const }
        : best.score;

    return { businessId: best.match.id, businessName: best.match.name, score };
  }

  /**
   * Every candidate this submission might duplicate, scored and sorted
   * (`BIZ-2`, feature map §8's "duplicate suggestions").
   *
   * Three things about it are deliberate.
   *
   * **It is recomputed, not read back.** `duplicate_of_id` and
   * `duplicate_score` on the submission row were written once at intake, at the
   * thresholds in force then. An operator who tightened
   * `business.duplicate_thresholds` this morning has to see what the rule says
   * *now*, and `recordedAtIntake` is how the screen can still point at the one
   * the row remembers.
   *
   * **`distinct` candidates travel.** {@link check} drops them, because it is
   * deciding whether to refuse a submission and a distinct match is not a
   * reason to. This is a human's queue, and "we looked at these eleven and none
   * of them matched" is the answer that lets somebody approve with confidence —
   * an empty list that might mean "nothing similar exists" or might mean "the
   * query found nothing" is the one shape a review screen must not have.
   *
   * **The listing's own fields come with it.** The alternative is a business
   * lookup per row from a console that is already across a module boundary.
   */
  async suggestionsFor(
    subject: DuplicateSubject,
    recordedId: string | null,
    context: ConfigContext = {},
    /** TASK-266: the submission's own pending listing, which matches itself. */
    ownId: string | null = null,
  ): Promise<DuplicateSuggestion[]> {
    const thresholds = await this.config.get('business.duplicate_thresholds', context);

    const candidates = (
      await this.store.duplicateCandidates(
        subject,
        DUPLICATE_CANDIDATE_RADIUS_M,
        DUPLICATE_CANDIDATE_LIMIT,
        undefined,
      )
    ).filter((candidate) => candidate.id !== ownId);

    /*
     * `duplicateCandidates` answers name, phone and pin — enough to score, not
     * enough to render. The slug and the status come from the listing rows, in
     * one read rather than one per candidate.
     */
    const listings = await this.store.findManyWithPins(candidates.map((row) => row.id));

    const suggestions = candidates.flatMap((candidate) => {
      const listing = listings.get(candidate.id)?.row;
      // A row that vanished between the two statements. Dropping it is right:
      // a suggestion pointing at a listing that no longer exists is a dead link
      // in a queue somebody is deciding from.
      if (listing === undefined) return [];

      const score = scoreBusinessDuplicate(subject, candidate, thresholds);

      return [
        {
          businessId: listing.id,
          name: listing.name,
          slug: listing.slug,
          status: listing.status,
          score: score.score,
          verdict: score.verdict,
          nameSimilarity: score.signals.nameSimilarity,
          distanceM: score.signals.distanceM,
          phoneMatches: score.signals.phoneMatches,
          recordedAtIntake: listing.id === recordedId,
        } satisfies DuplicateSuggestion,
      ];
    });

    // Strongest first, then by name so the order is stable when two score the
    // same — a queue that reshuffles between refreshes is a queue nobody trusts.
    return suggestions.toSorted(
      (left, right) => right.score - left.score || left.name.localeCompare(right.name),
    );
  }

  /**
   * Score one pair directly — the threshold preview's entry point.
   */
  async scoreAgainst(
    subject: DuplicateSubject,
    businessId: string,
    context: ConfigContext = {},
  ): Promise<DuplicateScore | undefined> {
    const [thresholds, existing] = await Promise.all([
      this.config.get('business.duplicate_thresholds', context),
      this.store.findById(businessId),
    ]);
    if (existing === undefined) return undefined;

    const coordinates = await this.store.coordinatesOf(businessId);
    return scoreBusinessDuplicate(
      subject,
      { name: existing.name, coordinates, phone: existing.phone },
      thresholds,
    );
  }
}
