/**
 * What `PROF-6` refuses with, and the status each refusal becomes (P87d).
 *
 * The `dating-errors.ts` shape: the service throws one class, the controller
 * translates. Kept in this folder rather than added to the profile module's
 * own surface because `PROF-6` is the only thing in it that has ends — the
 * rest of `modules/profile` answers a profile or a 404.
 *
 * ## The three ends of a link, in order
 *
 * A **forged** token, a real token that names nothing and a token whose
 * subject is no longer somebody this viewer may see are deliberately the same
 * `not_found`: telling them apart would confirm that an account exists. Then
 * `revoked` and `expired` are `410` — the thing was here and is not any more,
 * which is a different sentence from "this never worked" — and a link somebody
 * else has already answered is `409`. That order is asked twice: once on the
 * read, and again under the row lock where the spent marker is written (P46).
 */

import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import {
  RECOMMENDATION_LINK_MESSAGES,
  RECOMMENDATION_MINT_MESSAGES,
  type RecommendationLinkRefusal,
  type RecommendationMintRefusal,
} from '@jeiger/contracts';

export type RecommendationErrorCode = 'not_found' | 'gone' | 'conflict' | 'forbidden';

export class RecommendationRejectedError extends Error {
  constructor(
    readonly reason: RecommendationErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RecommendationRejectedError';
  }
}

/** The `profile_recommendations` flag is off here. */
export const recommendationsOff = (): RecommendationRejectedError =>
  new RecommendationRejectedError('forbidden', 'Recommending a profile is not available here.', {
    reason: 'flag',
  });

/** A forged link, an unknown one, or one whose subject this viewer may not see. */
export const linkNotFound = (): RecommendationRejectedError =>
  new RecommendationRejectedError(
    'not_found',
    RECOMMENDATION_LINK_MESSAGES.recommendation_not_found,
    {
      reason: 'recommendation_not_found' satisfies RecommendationLinkRefusal,
    },
  );

export const linkRevoked = (): RecommendationRejectedError =>
  new RecommendationRejectedError('gone', RECOMMENDATION_LINK_MESSAGES.recommendation_revoked, {
    reason: 'recommendation_revoked' satisfies RecommendationLinkRefusal,
  });

export const linkExpired = (): RecommendationRejectedError =>
  new RecommendationRejectedError('gone', RECOMMENDATION_LINK_MESSAGES.recommendation_expired, {
    reason: 'recommendation_expired' satisfies RecommendationLinkRefusal,
  });

export const linkUsed = (): RecommendationRejectedError =>
  new RecommendationRejectedError('conflict', RECOMMENDATION_LINK_MESSAGES.recommendation_used, {
    reason: 'recommendation_used' satisfies RecommendationLinkRefusal,
  });

/**
 * The sender or the subject following their own link.
 *
 * `409` rather than `404`, because this one is not a disclosure — they already
 * know the link and they are already in it — and because a screen that told
 * Alice her own link "does not work" would have her mint a second one.
 */
export const ownLink = (): RecommendationRejectedError =>
  new RecommendationRejectedError(
    'conflict',
    RECOMMENDATION_LINK_MESSAGES.recommendation_own_link,
    {
      reason: 'recommendation_own_link' satisfies RecommendationLinkRefusal,
    },
  );

export const mintRefused = (reason: RecommendationMintRefusal): RecommendationRejectedError =>
  new RecommendationRejectedError('conflict', RECOMMENDATION_MINT_MESSAGES[reason], { reason });

export async function translateRecommendationError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof RecommendationRejectedError)) throw error;
    switch (error.reason) {
      case 'forbidden': {
        throw new ForbiddenException({ message: error.message, ...error.details });
      }
      case 'not_found': {
        throw new NotFoundException({ message: error.message, ...error.details });
      }
      case 'gone': {
        throw new GoneException({ message: error.message, ...error.details });
      }
      case 'conflict': {
        throw new ConflictException({ message: error.message, ...error.details });
      }
    }
  }
}
