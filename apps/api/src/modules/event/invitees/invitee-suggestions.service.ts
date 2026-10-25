/**
 * The invitee picker's one read (TASK-170 · `EVT-11`; PRD §12 q1266).
 *
 * `GET /events/:eventId/invitee-suggestions?q=` for an editor of the event:
 * the people `InviteeSourceRegistry`'s owners name, merged by account, with
 * the caller, anybody blocked either way and anybody already on the list
 * left out, named through `PROFILE_NAMES` (an account with no display name is
 * not suggested — the form would have nothing to show), narrowed by the typed
 * words, ranked by how many sources name them and then by name, and capped by
 * `event.invitee_suggestions_max`.
 *
 * - **The flag is asked here** (`event_invitee_picker`, no gated key: a read
 *   carries no `@Requires`). Off, the answer is `{ open: false }` and the form
 *   keeps typed entry only.
 * - **A Date Event is closed** (`open: false`): its invitee is a match, which
 *   `date_event.require_match` decides and the match list already offers
 *   (DATE-6); a picker of friends would offer people that rule refuses.
 * - **Blocks fail closed**: if the block list cannot be read, nobody is
 *   suggested — showing somebody a person who blocked them cannot be taken
 *   back, while an empty picker leaves the typed entry beside it.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  INVITEE_SOURCES,
  type FlagContext,
  type InviteeSource,
  type InviteeSuggestion,
  type InviteeSuggestionList,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventStore } from '../event.store.js';
import { InviteeSourceRegistry } from './invitee-source.registry.js';

/** How many of the organizer's other events a source keyed on events is told about. */
export const ORGANIZED_EVENTS_LOOKBACK = 100;

/** How many ids each source is asked for before the merge narrows them. */
export const PER_SOURCE_LIMIT = 200;

export interface InviteeSuggestionRequest {
  readonly userId: string;
  readonly eventId: string;
  readonly query?: string | undefined;
  /** The request's, for the flag's targeting and the region's config. */
  readonly entitlement: EntitlementContext;
}

@Injectable()
export class InviteeSuggestionsService {
  private readonly logger = new Logger(InviteeSuggestionsService.name);

  constructor(
    private readonly access: EventAccess,
    private readonly store: EventStore,
    private readonly registry: InviteeSourceRegistry,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    @Optional() @Inject(SOCIAL_GRAPH) private readonly graph?: SocialGraph,
  ) {}

  async suggest(request: InviteeSuggestionRequest): Promise<InviteeSuggestionList> {
    // A stranger's 404 before anything else: the list is the organizer's.
    const event = await this.access.loadEditable(request.userId, request.eventId);
    const flags = flagContextOf(request.userId, request.entitlement);
    if (!(await this.flags.isOn('event_invitee_picker', flags))) return { open: false, items: [] };
    if (event.type === 'date') return { open: false, items: [] };

    const { country } = request.entitlement;
    const max = await this.config.get(
      'event.invitee_suggestions_max',
      country === undefined ? {} : { region: country },
    );
    const [organizedEventIds, participants] = await Promise.all([
      this.store.organizedEventIds(request.userId, request.eventId, ORGANIZED_EVENTS_LOOKBACK),
      this.store.participantsFor(request.eventId),
    ]);
    const answers = await this.registry.collect({
      userId: request.userId,
      eventId: request.eventId,
      organizedEventIds,
      flags,
      limit: PER_SOURCE_LIMIT,
    });

    const sourcesOf = new Map<string, Set<InviteeSource>>();
    for (const answer of answers) {
      for (const id of answer.ids) {
        const sources = sourcesOf.get(id) ?? new Set<InviteeSource>();
        sources.add(answer.source);
        sourcesOf.set(id, sources);
      }
    }

    const excluded = new Set<string>([request.userId]);
    for (const participant of participants) {
      if (participant.userId !== null) excluded.add(participant.userId);
    }
    const blocked = await this.blockedIdsOf(request.userId);
    if (blocked === undefined) return { open: true, items: [] };
    for (const id of blocked) excluded.add(id);

    const candidates = [...sourcesOf.keys()].filter((id) => !excluded.has(id));
    if (candidates.length === 0) return { open: true, items: [] };
    const named = await this.names.displayNamesOf(candidates);

    const needle = normalise(request.query ?? '');
    const items: InviteeSuggestion[] = [];
    for (const id of candidates) {
      const displayName = named.get(id);
      if (displayName === undefined || displayName.trim().length === 0) continue;
      if (needle.length > 0 && !normalise(displayName).includes(needle)) continue;
      const sources = sourcesOf.get(id) ?? new Set<InviteeSource>();
      items.push({ userId: id, displayName: displayName.slice(0, 120), sources: ordered(sources) });
    }
    items.sort(
      (a, b) =>
        b.sources.length - a.sources.length ||
        a.displayName.localeCompare(b.displayName, 'en') ||
        a.userId.localeCompare(b.userId),
    );
    return { open: true, items: items.slice(0, max) };
  }

  /**
   * TASK-171 · `EVT-14`: would the picker's sources offer `targetId` to this
   * organizer — a friend, a past guest or a fellow group member, and not
   * blocked either way? The co-host invitation's "people you know" rule, with
   * the sources' own caps, so it agrees with what the picker can show. Being
   * on this event's guest list does not disqualify anybody here, and an
   * unreadable block list answers no. Asks no flag: the caller's feature does.
   */
  async knows(
    userId: string,
    eventId: string,
    targetId: string,
    entitlement: EntitlementContext,
  ): Promise<boolean> {
    if (targetId === userId) return false;
    const organizedEventIds = await this.store.organizedEventIds(
      userId,
      eventId,
      ORGANIZED_EVENTS_LOOKBACK,
    );
    const answers = await this.registry.collect({
      userId,
      eventId,
      organizedEventIds,
      flags: flagContextOf(userId, entitlement),
      limit: PER_SOURCE_LIMIT,
    });
    if (!answers.some((answer) => answer.ids.includes(targetId))) return false;
    const blocked = await this.blockedIdsOf(userId);
    return blocked !== undefined && !blocked.includes(targetId);
  }

  /** `undefined` when the block list cannot be read — the caller then suggests nobody. */
  private async blockedIdsOf(userId: string): Promise<readonly string[] | undefined> {
    if (this.graph === undefined) return [];
    try {
      return await this.graph.blockedIdsFor(userId);
    } catch (error) {
      this.logger.warn(
        `blocks for ${userId} could not be read; suggesting nobody: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return undefined;
    }
  }
}

function flagContextOf(userId: string, entitlement: EntitlementContext): FlagContext {
  const { audience, country, city } = entitlement;
  return {
    userId,
    ...(audience === undefined ? {} : { userType: audience }),
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}

/** In the catalogue's order, so the picker explains them the same way every time. */
function ordered(sources: ReadonlySet<InviteeSource>): InviteeSource[] {
  return INVITEE_SOURCES.filter((source) => sources.has(source));
}

/** Case- and accent-insensitive, so "jose" finds "José". */
function normalise(text: string): string {
  return text
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}
