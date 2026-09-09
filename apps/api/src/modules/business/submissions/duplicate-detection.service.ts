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
  scoreBusinessDuplicate,
  strongestDuplicate,
  type ConfigContext,
  type Coordinates,
  type DuplicateScore,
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

    return { businessId: best.match.id, businessName: best.match.name, score: best.score };
  }

  /**
   * Score one pair directly — what `/admin/business-submissions/:id` uses to
   * show an operator *why* two listings were matched, and what a threshold
   * preview would call.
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
