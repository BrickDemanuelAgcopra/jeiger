/**
 * "Which topics has this person shown up for?" — `modules/event`'s answer to
 * `SRCH-4`'s `interest` term (P83c; ADR-093).
 *
 * `EventSearchContributor`'s sibling on the other contributor seam
 * `modules/search` exposes. The argument for it being here rather than there is
 * the same one, and it is the module rule: `event_participants` is this
 * module's table and `search` may not read it, and what is *attended* is the
 * cleanest statement of interest the platform holds — somebody who has been to
 * four pottery evenings is interested in pottery in a way no stated preference
 * proves.
 *
 * ## Two sources, because attendance is recorded in two places
 *
 * A participant row is this module's (`EVT-6`'s invitation list, and the
 * cost-share parties). An RSVP is `modules/rsvp`'s, which this module may not
 * read either — so it arrives through `EventAttendanceRegistry`, the registry
 * P48 built for exactly this and which this module already owns. Using it here
 * rather than a second read is what keeps "an event somebody is going to" one
 * definition.
 *
 * ## Topics only, and that is a real limit
 *
 * `topic_assignments` covers events and groups; a business and a product carry
 * `categoryIds` instead, and no module can today say which categories a person
 * has shown interest in — the reads that would answer it (a saved collection, a
 * review, a product like) each sit in a module that does not own the
 * categories. So the `interest` term does more for a group or event search than
 * for a business one until a category contributor exists (PRD §12 q573), and
 * saying so is better than inventing a bridge from the profile's `interests`
 * catalogue, which is a third vocabulary that has never been mapped to either.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import {
  ViewerAffinityRegistry,
  type ViewerAffinity,
} from '../../search/ranking/viewer-affinity.registry.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import { EventAttendanceRegistry } from '../calendar/event-attendance.registry.js';
import { EventStore } from '../event.store.js';

/**
 * How many events one person's affinity is read from.
 *
 * A bound on the *query*, not a product rule, and the caller caps the topics it
 * gets back at sixty anyway. Newest first, so forty is the recent diary rather
 * than an arbitrary slice of a decade.
 */
const AFFINITY_EVENT_LIMIT = 40;

@Injectable()
export class EventAffinityContributor implements OnModuleInit {
  constructor(
    private readonly affinity: ViewerAffinityRegistry,
    private readonly attendance: EventAttendanceRegistry,
    private readonly store: EventStore,
    private readonly topics: TopicService,
  ) {}

  onModuleInit(): void {
    this.affinity.register({
      name: 'event',
      affinityOf: async (userId) => this.affinityOf(userId),
    });
  }

  async affinityOf(userId: string): Promise<ViewerAffinity> {
    const [participated, attending] = await Promise.all([
      this.store.participatedEventIds(userId, AFFINITY_EVENT_LIMIT),
      this.attendance.eventIdsFor(userId),
    ]);

    const eventIds = [...new Set([...participated, ...attending])].slice(0, AFFINITY_EVENT_LIMIT);
    if (eventIds.length === 0) return { categoryIds: [], topicIds: [] };

    const assigned = await this.topics.assignedToMany('event', eventIds);
    const topicIds = new Set<string>();
    for (const topics of assigned.values()) {
      for (const topic of topics) topicIds.add(topic.id);
    }

    // No categories: see the header. An event's `categoryId` is the *kind* of
    // event rather than a subject, and weighting it would rank a search by how
    // many meetups somebody has been to.
    return { categoryIds: [], topicIds: [...topicIds] };
  }
}
