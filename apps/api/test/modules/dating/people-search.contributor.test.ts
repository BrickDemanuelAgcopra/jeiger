/**
 * `PeopleSearchContributor` and the two registries (P65 · `DATE-2`;
 * ADR-073 §2–3): the `people` source is claimed; a load composes facts,
 * preferences, visibility and `fast_track`; a throwing visibility contributor
 * hides; a throwing exclusion contributor fails; the walk is keyset.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { PEOPLE_FIELDS } from '@jeiger/contracts';

import { CandidateExclusionRegistry } from '../../../src/modules/dating/candidates/candidate-exclusion.registry.js';
import { CandidateVisibilityRegistry } from '../../../src/modules/dating/index/candidate-visibility.registry.js';
import { PeopleSearchContributor } from '../../../src/modules/dating/index/people-search.contributor.js';
import { SearchDocumentRegistry } from '../../../src/modules/search/index/document-source.registry.js';
import { FakeConfigStore } from '../entitlement/support/fakes.js';
import {
  ALICE,
  BOB,
  CARA,
  candidateFacts,
  FakeDatingProfiles,
  FakePreferencesStore,
  FakeResolver,
} from './support/dating-fakes.js';

let registry: SearchDocumentRegistry;
let profiles: FakeDatingProfiles;
let preferences: FakePreferencesStore;
let visibility: CandidateVisibilityRegistry;
let resolver: FakeResolver;
let contributor: PeopleSearchContributor;

beforeEach(() => {
  registry = new SearchDocumentRegistry();
  profiles = new FakeDatingProfiles();
  preferences = new FakePreferencesStore();
  visibility = new CandidateVisibilityRegistry();
  resolver = new FakeResolver();
  contributor = new PeopleSearchContributor(
    registry,
    profiles,
    preferences as never,
    visibility,
    resolver as never,
    new FakeConfigStore() as never,
  );
  contributor.onModuleInit();
});

describe('PeopleSearchContributor', () => {
  it('claims the people source and walks Date-Mode-on profiles by keyset', async () => {
    expect(registry.registered()).toEqual(['people']);
    profiles.scanned = [CARA, ALICE, BOB];
    const source = registry.sourceFor('people')!;
    expect(await source.scan(null, 2)).toEqual({ ids: [ALICE, BOB], cursor: BOB });
    expect(await source.scan(BOB, 2)).toEqual({ ids: [CARA], cursor: null });
  });

  it('loads documents in the order asked, null for the unknown and the Date-Mode-off', async () => {
    profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE, country: 'GB' }));
    profiles.candidates.set(BOB, candidateFacts({ userId: BOB, datingEnabled: false }));
    resolver.deny('fast_track');

    const documents = await contributor.load([BOB, CARA, ALICE]);

    expect(documents.map((document) => document?.id ?? null)).toEqual([null, null, ALICE]);
    expect(documents[2]?.attributes.bool).toEqual({ [PEOPLE_FIELDS.priority]: false });
    // `fast_track` was asked for the live candidate only, with their country.
    expect(resolver.asked).toEqual([
      { context: { userId: ALICE, audience: 'consumer', country: 'GB' }, key: 'fast_track' },
    ]);
  });

  it('marks Premium+ priority from can(), and a candidate with no country is asked without one', async () => {
    profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE, country: null }));
    const [document] = await contributor.load([ALICE]);
    expect(document?.attributes.bool).toEqual({ [PEOPLE_FIELDS.priority]: true });
    expect(resolver.asked[0]?.context).toEqual({ userId: ALICE, audience: 'consumer' });
  });

  it('hides whom a visibility contributor names, and everyone when one throws', async () => {
    profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE }));
    profiles.candidates.set(BOB, candidateFacts({ userId: BOB }));
    visibility.register({ name: 'snooze', hiddenAmong: async () => new Set([BOB]) });

    let documents = await contributor.load([ALICE, BOB]);
    expect(documents.map((document) => document?.searchable)).toEqual([true, false]);

    visibility.register({
      name: 'incognito',
      hiddenAmong: async () => {
        throw new Error('incognito store down');
      },
    });
    documents = await contributor.load([ALICE, BOB]);
    expect(documents.map((document) => document?.searchable)).toEqual([false, false]);
    expect(visibility.claimed()).toEqual(['incognito', 'snooze']);
  });

  it('puts the candidate’s own age band on the document', async () => {
    profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE }));
    preferences.rows.set(ALICE, {
      basic: {
        ageMin: 28,
        ageMax: null,
        distanceKm: null,
        verifiedOnly: false,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: false,
      },
      advanced: {},
    });
    const [document] = await contributor.load([ALICE]);
    expect(document?.attributes.number).toEqual({ [PEOPLE_FIELDS.prefAgeMin]: 28 });
  });

  it('lets a failed facts read out, so the indexer redelivers', async () => {
    profiles.candidateFactsOf = async () => {
      throw new Error('profiles unreachable');
    };
    await expect(contributor.load([ALICE])).rejects.toThrow('profiles unreachable');
  });
});

describe('the two registries refuse a duplicate name', () => {
  it('visibility', () => {
    const visible = new CandidateVisibilityRegistry();
    visible.register({ name: 'snooze', hiddenAmong: async () => new Set() });
    expect(() => visible.register({ name: 'snooze', hiddenAmong: async () => new Set() })).toThrow(
      /already registered/u,
    );
  });

  it('exclusion, and unions its contributors', async () => {
    const excluded = new CandidateExclusionRegistry();
    excluded.register({ name: 'swipes', excludedIdsFor: async () => [ALICE] });
    excluded.register({ name: 'matches', excludedIdsFor: async () => [BOB, ALICE] });
    expect(() => excluded.register({ name: 'swipes', excludedIdsFor: async () => [] })).toThrow(
      /already registered/u,
    );
    expect([...(await excluded.excludedIdsFor(CARA))].toSorted()).toEqual([ALICE, BOB].toSorted());
    expect(excluded.claimed()).toEqual(['matches', 'swipes']);
  });
});
