/**
 * `SPONSORED_SUBJECTS`' one implementation (P87a; ADR-106 §4).
 *
 * Deliberately not part of `AdCandidateCache`. That cache exists so the auction
 * does not re-derive bids, budgets and live-subject checks on every page view,
 * and it is invalidated on an administrator's decision so a suspension shows
 * within `ads.cache_seconds`. This question is asked by the **indexer**, a few
 * hundred ids at a time, minutes apart — a cache would add a staleness window
 * to a write that is already asynchronous, and would make "approve a boost,
 * see it rank" depend on two clocks instead of one.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { AdSubjectType } from '@jeiger/contracts';

import { AdsStore } from '../ads.store.js';
import type { SponsoredSubjectsPort } from './sponsored-subjects.port.js';

const NONE: ReadonlySet<string> = new Set<string>();

@Injectable()
export class SponsoredSubjects implements SponsoredSubjectsPort {
  private readonly logger = new Logger(SponsoredSubjects.name);

  constructor(private readonly store: AdsStore) {}

  async promotedIds(
    subjectType: AdSubjectType,
    subjectIds: readonly string[],
    now: Date = new Date(),
  ): Promise<ReadonlySet<string>> {
    if (subjectIds.length === 0) return NONE;
    try {
      return new Set(await this.store.promotedSubjectIds(subjectType, subjectIds, now));
    } catch (error) {
      // Not featured, never a failed document: an event must not fall out of
      // search because an advertisement could not be checked.
      this.logger.warn(
        `could not read promotions for ${subjectIds.length} ${subjectType}(s); none featured: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return NONE;
    }
  }
}
