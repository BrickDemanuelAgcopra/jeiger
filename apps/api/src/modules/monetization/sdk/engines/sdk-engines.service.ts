/**
 * The three engines a licence sells (TASK-107c · `MON-4`; ADR-172 §4, PRD §12
 * q1190): each is a pure contracts function over the request body.
 *
 * **Nothing here may read JEIGER's data.** The service is constructed with no
 * store, no port and no config: the caller states every rule (`bestOf`, the
 * weights, the display threshold), and JEIGER's own `rps.best_of`,
 * `dating.weights` and `review.min_reviews_for_display` are never read.
 * `sdk-engines.test.ts` holds this file to that by grep, and nothing of a
 * request is kept but the count the meter adds.
 */

import { Injectable } from '@nestjs/common';
import {
  aggregateRatings,
  judgeRpsMatch,
  rankForLicensee,
  type SdkMatchingRankInput,
  type SdkMatchingRankResult,
  type SdkReviewAggregateInput,
  type SdkReviewAggregateResult,
  type SdkRpsMatchInput,
  type SdkRpsMatchResult,
} from '@jeiger/contracts';
import { verifyRpsReveal } from '@jeiger/contracts/crypto';

import { SdkRejectedError } from '../sdk.types.js';

@Injectable()
export class SdkEnginesService {
  /** Judge a match from its commit-reveal cycles, exactly as JEIGER's game does. */
  judgeRps(input: SdkRpsMatchInput): SdkRpsMatchResult {
    const judged = judgeRpsMatch(input, verifyRpsReveal);
    if (!judged.ok) {
      throw new SdkRejectedError('invalid', 'The match was already over before this cycle.', [
        {
          path: `cycles.${String(judged.cycleNo - 1)}`,
          message: `Cycle ${String(judged.cycleNo)} was sent after the match was decided or cancelled.`,
        },
      ]);
    }
    return judged.result;
  }

  /** Rank the caller's pool under the caller's weights and seed. */
  rank(input: SdkMatchingRankInput): SdkMatchingRankResult {
    return rankForLicensee(input);
  }

  /** Aggregate the caller's ratings under the caller's scale and threshold. */
  aggregate(input: SdkReviewAggregateInput): SdkReviewAggregateResult {
    return aggregateRatings(input);
  }
}
