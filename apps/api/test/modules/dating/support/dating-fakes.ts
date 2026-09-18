/**
 * Fakes for the dating engine's unit tests — one per port the engine depends
 * on, each the size of the port and no larger.
 */

import type { Decision, FeatureKey, ProfileFieldType } from '@jeiger/contracts';

import type { EntitlementContext } from '../../../../src/modules/entitlement/can/entitlement-context.js';
import type {
  DatingProfileFacts,
  DatingProfiles,
  ViewerDatingFacts,
  MatchProfileFacts,
} from '../../../../src/modules/profile/directory/dating-profiles.port.js';
import type { ProfileFieldForCountry } from '../../../../src/modules/profile/fields/profile-field.service.js';
import type {
  SearchHit,
  SearchHits,
} from '../../../../src/modules/search/index/search-index.service.js';
import type { PeopleIndexPort } from '../../../../src/modules/search/query/people-index.port.js';
import type { SocialGraph } from '../../../../src/modules/social/blocks/social-graph.port.js';
import type { RedisKeyValue } from '../../../../src/infra/redis/redis.types.js';
import type { SwipedEvent } from '../../../../src/modules/dating/dating.events.js';
import type { DatingPreferences } from '../../../../src/modules/dating/preferences/dating-preferences.store.js';
import { DEFAULT_DATING_PREFERENCES } from '../../../../src/modules/dating/preferences/dating-preferences.store.js';

export const VIEWER = 'aaaaaaaa-0000-4000-8000-000000000001';
export const ALICE = 'bbbbbbbb-0000-4000-8000-000000000002';
export const BOB = 'cccccccc-0000-4000-8000-000000000003';
export const CARA = 'dddddddd-0000-4000-8000-000000000004';
export const DAN = 'eeeeeeee-0000-4000-8000-000000000005';
export const NOW = new Date('2026-09-17T12:00:00.000Z');
export const LONDON = { lat: 51.5074, lon: -0.1278 };

export function viewerFacts(overrides: Partial<ViewerDatingFacts> = {}): ViewerDatingFacts {
  return {
    userId: VIEWER,
    datingEnabled: true,
    ageYears: 30,
    gender: 'woman',
    seeking: ['man'],
    interests: ['hiking', 'jazz'],
    languages: ['en'],
    location: LONDON,
    country: 'GB',
    ...overrides,
  };
}

export function candidateFacts(
  overrides: Partial<DatingProfileFacts> & { userId: string },
): DatingProfileFacts {
  return {
    displayName: 'Someone',
    datingEnabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAtMs: Date.parse('2026-09-01T00:00:00.000Z'),
    location: { ...LONDON, locationId: 'loc-london' },
    country: 'GB',
    answers: [],
    verified: false,
    ...overrides,
  };
}

export class FakeDatingProfiles implements DatingProfiles {
  viewer: ViewerDatingFacts | null = viewerFacts();
  readonly candidates = new Map<string, DatingProfileFacts>();
  scanned: string[] = [];

  async candidateFactsOf(
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, DatingProfileFacts>> {
    const facts = new Map<string, DatingProfileFacts>();
    for (const id of userIds) {
      const fact = this.candidates.get(id);
      if (fact !== undefined) facts.set(id, fact);
    }
    return facts;
  }

  async viewerFactsOf(): Promise<ViewerDatingFacts | null> {
    return this.viewer;
  }

  /** P67. The first-move rule's inputs; an id not seeded here has no profile row. */
  readonly matchFacts = new Map<string, MatchProfileFacts>();
  matchFactsThrow = false;

  async matchFactsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, MatchProfileFacts>> {
    if (this.matchFactsThrow) throw new Error('profiles are down');
    const facts = new Map<string, MatchProfileFacts>();
    for (const id of userIds) {
      const fact = this.matchFacts.get(id);
      if (fact !== undefined) facts.set(id, fact);
    }
    return facts;
  }

  async scanDatingEnabled(cursor: string | null, size: number): Promise<readonly string[]> {
    const all = this.scanned.toSorted();
    const start = cursor === null ? 0 : all.indexOf(cursor) + 1;
    return all.slice(start, start + size);
  }
}

export class FakeSocialGraph implements SocialGraph {
  blocked: string[] = [];
  /** Pairs blocked either way, for the swipe write's check (P66). */
  blockedPairs: [string, string][] = [];
  throws = false;

  async isBlockedEitherWay(a: string, b: string): Promise<boolean> {
    if (this.throws) throw new Error('social is down');
    return this.blockedPairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  }

  async blockedIdsFor(): Promise<readonly string[]> {
    if (this.throws) throw new Error('social is down');
    return this.blocked;
  }

  async areFriends(): Promise<boolean> {
    return false;
  }
}

/** A hit as `people_index` returns one: the source the engine reads and the distance sort. */
export function hit(
  id: string,
  overrides: {
    distanceKm?: number;
    interests?: string[];
    verified?: boolean;
    priority?: boolean;
    updatedAt?: string;
  } = {},
): SearchHit {
  return {
    id,
    index: 'people',
    score: null,
    sort: [overrides.distanceKm ?? 1, id],
    source: {
      attributes: {
        terms: { interests: overrides.interests ?? [] },
        bool: { priority: overrides.priority ?? false },
        number: {},
      },
      verified: overrides.verified ?? false,
      updatedAt: overrides.updatedAt ?? '2026-09-01T00:00:00.000Z',
    },
    highlight: {},
  };
}

export class FakePeopleIndex implements PeopleIndexPort {
  readonly bodies: Record<string, unknown>[] = [];
  /** Answers per call, in order; the last one repeats. */
  answers: SearchHit[][] = [[]];
  throws = false;

  async search(body: Record<string, unknown>): Promise<SearchHits> {
    if (this.throws) throw new Error('cluster unreachable');
    this.bodies.push(body);
    const answer = this.answers[Math.min(this.bodies.length - 1, this.answers.length - 1)] ?? [];
    return { total: answer.length, hits: answer };
  }
}

/** The resolver, as the engine and the filters service call it. */
export class FakeResolver {
  readonly denied = new Map<FeatureKey, Decision>();
  readonly asked: { context: EntitlementContext; key: FeatureKey }[] = [];
  /** What `planIdsOf` answers (P66). */
  planIds: string[] = [];

  deny(key: FeatureKey, reason: 'plan' | 'geo' | 'flag' | 'mode' = 'plan'): void {
    this.denied.set(key, { allowed: false, reason, upgradePath: `/plans?feature=${key}` });
  }

  async can(context: EntitlementContext, key: FeatureKey): Promise<Decision> {
    this.asked.push({ context, key });
    return this.denied.get(key) ?? { allowed: true };
  }

  async planIdsOf(): Promise<readonly string[]> {
    return this.planIds;
  }
}

export class FakeRedis implements RedisKeyValue {
  readonly store = new Map<string, string>();
  readonly ttls = new Map<string, number>();
  throws = false;

  async get(key: string): Promise<string | null> {
    if (this.throws) throw new Error('redis is down');
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string, _token: 'EX', seconds: number): Promise<'OK' | null> {
    if (this.throws) throw new Error('redis is down');
    this.store.set(key, value);
    this.ttls.set(key, seconds);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    return this.store.delete(key) ? 1 : 0;
  }
}

export class FakePreferencesStore {
  readonly rows = new Map<string, DatingPreferences>();

  async find(userId: string): Promise<DatingPreferences> {
    return this.rows.get(userId) ?? DEFAULT_DATING_PREFERENCES;
  }

  async findMany(userIds: readonly string[]): Promise<ReadonlyMap<string, DatingPreferences>> {
    const found = new Map<string, DatingPreferences>();
    for (const id of userIds) {
      const row = this.rows.get(id);
      if (row !== undefined) found.set(id, row);
    }
    return found;
  }

  async saveBasic(userId: string, basic: DatingPreferences['basic']): Promise<DatingPreferences> {
    const next = { basic, advanced: this.rows.get(userId)?.advanced ?? {} };
    this.rows.set(userId, next);
    return next;
  }

  async saveAdvanced(
    userId: string,
    advanced: DatingPreferences['advanced'],
  ): Promise<DatingPreferences> {
    const next = {
      basic: this.rows.get(userId)?.basic ?? DEFAULT_DATING_PREFERENCES.basic,
      advanced,
    };
    this.rows.set(userId, next);
    return next;
  }
}

export class FakeDatingEvents {
  readonly published: string[] = [];
  readonly swipes: SwipedEvent[] = [];

  async preferencesUpdated(userId: string): Promise<void> {
    this.published.push(userId);
  }

  async swiped(event: SwipedEvent): Promise<void> {
    this.swipes.push(event);
  }
}

/** One catalogue row, as `ProfileFieldService.forCountry` answers it. */
export function field(
  key: string,
  type: ProfileFieldType,
  overrides: Partial<ProfileFieldForCountry> = {},
): ProfileFieldForCountry {
  return {
    id: `field-${key}`,
    key,
    type,
    label: key,
    sensitive: false,
    section: 'basics',
    filterable:
      type === 'single_select' || type === 'multi_select' || type === 'number' || type === 'date',
    premium: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: type === 'number' ? 'cm' : null,
    options:
      type === 'single_select' || type === 'multi_select'
        ? {
            source: 'inline',
            options: [
              { key: 'a', label: 'A', position: 0 },
              { key: 'b', label: 'B', position: 1 },
            ],
          }
        : { source: 'none' },
    regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: [] },
    position: 0,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    visible: true,
    required: false,
    ...overrides,
  };
}

export class FakeProfileFields {
  fields: ProfileFieldForCountry[] = [];

  async forCountry(): Promise<ProfileFieldForCountry[]> {
    return this.fields;
  }
}
