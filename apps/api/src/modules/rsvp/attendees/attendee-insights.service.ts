/**
 * First-timers, shared interests and age/gender insights (`RSVP-1`; feature map
 * §14 row 3, Super Admin: "privacy/aggregation rules"; ADR-056 §6).
 *
 * ## Who may ask
 *
 * The same audience as the full attendee list — an editor, a host, or a viewer
 * holding `attendee_list.full` (q264). A `limited` viewer is refused with the
 * pipeline's own reason, because an insight about the room is exactly the detail
 * the limited list withholds.
 *
 * ## The aggregation rule
 *
 * `rsvp.insights_min_cohort` (k) applies to every distribution through
 * `aggregateCounts`: a row holding fewer than k people is suppressed and its
 * people reported only as a total, and a distribution fewer than k attendees
 * answered is withheld entirely. The **source** is public answers only
 * (`PROFILE_ATTRIBUTES`) — an age or gender shared with matches, or hidden,
 * never becomes a count. The viewer is left out of every distribution, so
 * "people like me" is about other people.
 *
 * `firstTimers` and `sharedInterestCount` are single numbers and follow the same
 * rule: below k they are `null`, not zero.
 */

import { Inject, Injectable } from '@nestjs/common';
import { aggregateCounts, ageBandOf, type AttendeeInsightsView } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  PROFILE_ATTRIBUTES,
  type ProfileAttributeLookup,
} from '../../profile/directory/profile-attributes.port.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { capability } from '../settings/rsvp-settings.service.js';
import { AttendeeListService } from './attendee-list.service.js';

@Injectable()
export class AttendeeInsightsService {
  constructor(
    private readonly store: RsvpStore,
    private readonly list: AttendeeListService,
    @Inject(PROFILE_ATTRIBUTES) private readonly profiles: ProfileAttributeLookup,
    private readonly config: ConfigStore,
  ) {}

  async insights(
    actor: RsvpActor,
    eventId: string,
    now: Date = new Date(),
  ): Promise<AttendeeInsightsView> {
    const viewer = await this.list.detailFor(actor, eventId);
    if (viewer.detail === 'limited' && viewer.decision !== undefined) {
      throw capability('attendee_list.full', viewer.decision);
    }

    const minCohort = await this.config.get('rsvp.insights_min_cohort', configContextOf(actor));
    const going = (await this.store.listed(eventId, ['going'])).map((row) => row.userId);
    const others = going.filter((userId) => userId !== actor.userId);

    const [firstTimers, attributes, ownInterests] = await Promise.all([
      this.store.firstTimers(eventId),
      this.profiles.publicAttributesOf(others, now),
      this.profiles.ownInterestsOf(actor.userId),
    ]);

    const ages = new Map<string, number>();
    const genders = new Map<string, number>();
    const interests = new Map<string, number>();
    const mine = new Set(ownInterests);
    let sharing = 0;

    for (const userId of others) {
      const person = attributes.get(userId);
      if (person === undefined) continue;
      const band = person.ageYears === undefined ? undefined : ageBandOf(person.ageYears);
      if (band !== undefined) ages.set(band, (ages.get(band) ?? 0) + 1);
      if (person.gender !== undefined)
        genders.set(person.gender, (genders.get(person.gender) ?? 0) + 1);
      const shared = new Set(person.interests.filter((interest) => mine.has(interest)));
      if (shared.size > 0) sharing += 1;
      for (const interest of shared) interests.set(interest, (interests.get(interest) ?? 0) + 1);
    }

    return {
      eventId,
      goingCount: going.length,
      firstTimers: firstTimers >= minCohort ? firstTimers : null,
      sharedInterestCount: sharing >= minCohort ? sharing : null,
      // One person can share several interests, so the withholding threshold is
      // people sharing any, not the sum of the rows.
      sharedInterests: sharing >= minCohort ? aggregateCounts(interests, minCohort) : null,
      ageBands: aggregateCounts(ages, minCohort),
      genders: aggregateCounts(genders, minCohort),
      minCohort,
    };
  }
}
