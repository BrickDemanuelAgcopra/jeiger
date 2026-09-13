/**
 * Feature map §10's "duplicate detection" — the query and the thresholds around
 * a pure decision (`GRP-1`).
 *
 * The *decision* is `scoreGroupDuplicate` in `@jeiger/contracts`; this is
 * everything else. The split is the one `DuplicateDetectionService`,
 * `GeoFeatureRuleService` and `CategoryEligibilityService` already make — so the
 * semantics can be argued with in a unit test that has no database, and so an
 * admin console can preview a threshold change before saving it.
 *
 * ## The candidate query is name-only, and the geometry happens here
 *
 * A business has a `geom` column, so `BusinessStore.duplicateCandidates` can
 * ask PostGIS for "similar name **or** nearby **or** same phone" in one
 * statement. A group has a `location_id`, and turning that into a point is
 * `modules/geo`'s job — a join from `groups` to `locations` would be exactly
 * the cross-module read CLAUDE.md forbids.
 *
 * So the query over-fetches on trigram name similarity, this service resolves
 * each distinct location to a centroid through `LocationService`, and the
 * scorer applies the conjunction. Over-fetching is deliberate: a candidate the
 * query never returns is a duplicate nobody ever sees.
 *
 * ## Centroids are resolved once per distinct location, not once per candidate
 *
 * "Book Club" in one city returns two hundred candidates pinned to a handful of
 * places. Resolving per candidate would be two hundred lookups for five
 * answers.
 *
 * ## It never refuses, and it never throws
 *
 * §10 lists duplicate detection beside "flagged keywords" and "reviewer notes",
 * which makes it an annotation on a queue item. There is no auto-reject score
 * in `GroupDuplicateThresholds` at all, and a lookup that fails resolves to "no
 * finding" — a group creation that failed because a similarity query was unwell
 * would be an outage caused by an advisory feature. The posture
 * `PolicyScanService` takes, in the same words.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  scoreGroupDuplicate,
  strongestGroupDuplicate,
  type ConfigContext,
  type Coordinates,
  type GroupDuplicateScore,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { GROUP_DUPLICATE_CANDIDATE_LIMIT } from '../group.constants.js';
import { GroupStore } from '../group.store.js';

/** What is being checked. */
export interface GroupDuplicateSubject {
  readonly name: string;
  readonly locationId: string | null;
  /** Excluded from the candidate set — a group is never its own duplicate. */
  readonly exceptId?: string | undefined;
}

/** The strongest match, if anything reached the review score. */
export interface GroupDuplicateFinding {
  readonly groupId: string;
  readonly groupName: string;
  readonly score: GroupDuplicateScore;
}

@Injectable()
export class GroupDuplicateService {
  private readonly logger = new Logger(GroupDuplicateService.name);

  constructor(
    private readonly store: GroupStore,
    private readonly locations: LocationService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The group this one is most likely a duplicate of.
   *
   * `undefined` means nothing reached the review threshold — which is also what
   * a failed lookup answers, deliberately.
   */
  async check(
    subject: GroupDuplicateSubject,
    context: ConfigContext = {},
  ): Promise<GroupDuplicateFinding | undefined> {
    try {
      const thresholds = await this.config.get('group.duplicate_thresholds', context);
      const candidates = await this.store.duplicateCandidates(
        subject.name,
        GROUP_DUPLICATE_CANDIDATE_LIMIT,
        subject.exceptId,
      );
      if (candidates.length === 0) return undefined;

      const places = await this.centroids([
        subject.locationId,
        ...candidates.map((candidate) => candidate.locationId),
      ]);
      const here = subject.locationId === null ? null : (places.get(subject.locationId) ?? null);

      const scored = candidates.map((candidate) => ({
        groupId: candidate.id,
        groupName: candidate.name,
        score: scoreGroupDuplicate(
          { name: subject.name, coordinates: here },
          {
            name: candidate.name,
            coordinates:
              candidate.locationId === null ? null : (places.get(candidate.locationId) ?? null),
          },
          thresholds,
        ),
      }));

      return strongestGroupDuplicate(scored);
    } catch (error) {
      this.logger.warn(
        `duplicate detection for "${subject.name}" could not run; reporting no finding: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return undefined;
    }
  }

  /** One lookup per distinct location, through the module that owns them. */
  private async centroids(ids: readonly (string | null)[]): Promise<Map<string, Coordinates>> {
    const distinct = [...new Set(ids.filter((id): id is string => id !== null))];
    const resolved = new Map<string, Coordinates>();

    const found = await Promise.all(
      distinct.map(async (id) => {
        try {
          return { id, centroid: (await this.locations.get(id)).centroid };
        } catch {
          // A location that has been merged away or removed. Unknown, which the
          // scorer treats as "not near" rather than as "near".
          return { id, centroid: null };
        }
      }),
    );

    for (const entry of found) {
      if (entry.centroid !== null) resolved.set(entry.id, entry.centroid);
    }
    return resolved;
  }
}
