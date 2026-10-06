/**
 * Feature map §7's badge row — "Hot & New, status badges, Business Highlights,
 * response-quality badge".
 *
 * **Every badge here is derived, and none is stored.** A badge is a fact about
 * the row — created recently, claimed, verified, licence verified — and a
 * `business_badges` table would be a second copy of `businesses` that goes
 * stale the first time a licence expires. `computeBusinessBadges` in
 * `@jeiger/contracts` is the rule; this service is the two config reads in
 * front of it.
 *
 * That is deliberately unlike `user_badges` (`PROF-5`), which *is* a table:
 * Elite and Super Organizer are **awarded** by a person or a rule engine and
 * have to survive whatever made them true, so "was it ever held" is a question
 * only a row can answer. Nothing here is awarded.
 *
 * **The response-quality badge is a placeholder with a real shape.** Its
 * thresholds are `business.response_quality`; its *inputs* are the business
 * inbox's reply rate and median reply time, which P24 builds. Until then the
 * two numbers are `undefined` and the badge is absent — not defaulted to zero,
 * which would withhold it from everybody, and not defaulted to a hundred,
 * which would award it to everybody.
 *
 * **`certified` is the one badge not derived from the row** (TASK-106a): a
 * Certified Partner Program membership is `modules/monetization/partners`'s,
 * asked through `CERTIFIED_BUSINESSES` (`@Optional()` — a root without the
 * program gives no such badge) for subjects that carry their `id`. The port
 * never throws; an unanswerable question is no badge.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  computeBusinessBadges,
  type BusinessBadge,
  type CertifiedProgramBadge,
  type ConfigContext,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  CERTIFIED_BUSINESSES,
  type CertifiedBusinessesPort,
} from '../../monetization/partners/partners.types.js';

/** The row fields a badge is derived from — all four already on `businesses`. */
export interface BadgeSubject {
  /** The listing's id — needed only to ask whether it is certified (TASK-106a). */
  readonly id?: string | undefined;
  readonly createdAt: Date;
  readonly claimedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly licenseVerifiedAt: Date | null;
}

@Injectable()
export class BusinessBadgeService {
  constructor(
    private readonly config: ConfigStore,
    @Optional()
    @Inject(CERTIFIED_BUSINESSES)
    private readonly certified?: CertifiedBusinessesPort,
  ) {}

  /** The badges one listing carries right now. */
  async badgesOf(
    subject: BadgeSubject,
    context: ConfigContext = {},
    at: Date = new Date(),
  ): Promise<BusinessBadge[]> {
    const [hotAndNewDays, responseQuality, certified] = await Promise.all([
      this.config.get('business.hot_and_new_days', context),
      this.config.get('business.response_quality', context),
      this.certifiedAmong([subject]),
    ]);

    return computeBusinessBadges(
      {
        createdAt: subject.createdAt,
        claimedAt: subject.claimedAt,
        verifiedAt: subject.verifiedAt,
        licenseVerifiedAt: subject.licenseVerifiedAt,
        hotAndNewDays,
        responseQuality,
        certified: subject.id !== undefined && certified.has(subject.id),
        // P24's inbox supplies these. Absent means "not measured", which
        // `computeBusinessBadges` reads as "no badge" — see the header.
      },
      at,
    );
  }

  /**
   * The badges for a page of listings, with the config read once.
   *
   * The venue search and the §40 console both render badges per row, and
   * `badgesOf` per row would be two `ConfigStore` reads per result — cached,
   * but still a round trip each on a cold cache.
   */
  async badgesForMany<T extends BadgeSubject>(
    subjects: readonly T[],
    context: ConfigContext = {},
    at: Date = new Date(),
  ): Promise<BusinessBadge[][]> {
    if (subjects.length === 0) return [];

    const [hotAndNewDays, responseQuality, certified] = await Promise.all([
      this.config.get('business.hot_and_new_days', context),
      this.config.get('business.response_quality', context),
      this.certifiedAmong(subjects),
    ]);

    return subjects.map((subject) =>
      computeBusinessBadges(
        {
          createdAt: subject.createdAt,
          claimedAt: subject.claimedAt,
          verifiedAt: subject.verifiedAt,
          licenseVerifiedAt: subject.licenseVerifiedAt,
          hotAndNewDays,
          responseQuality,
          certified: subject.id !== undefined && certified.has(subject.id),
        },
        at,
      ),
    );
  }

  /**
   * The programs one listing holds the `certified` badge in, with each badge's
   * own label (TASK-106o · q1101) — what the page shows in place of the
   * generic word, and the ids it reads the fair-price ranges by. Empty when
   * the port is absent; the port itself never throws.
   */
  async certifiedProgramsOf(businessId: string): Promise<readonly CertifiedProgramBadge[]> {
    if (this.certified === undefined) return [];
    return (await this.certified.certifiedProgramsAmong([businessId])).get(businessId) ?? [];
  }

  /** The subjects that are certified now; none when the port is absent. */
  private async certifiedAmong(subjects: readonly BadgeSubject[]): Promise<ReadonlySet<string>> {
    const ids = subjects.flatMap((subject) => (subject.id === undefined ? [] : [subject.id]));
    if (this.certified === undefined || ids.length === 0) return new Set();
    return this.certified.certifiedAmong(ids);
  }
}
