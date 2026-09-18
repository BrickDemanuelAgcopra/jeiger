/**
 * The seams the match binds (P67): `'matches'` in the candidate exclusion
 * registry (every counterpart, whatever the status), `isMatch` in profile's
 * `ViewerRelationRegistry` and event's `DateEventMatchRegistry` (active
 * only — and the Date Event check that refused everyone until now allows a
 * matched pair) — and the `dating-match` worker, which fails a job name it
 * does not know.
 */

import { describe, expect, it, vi } from 'vitest';

import { CandidateExclusionRegistry } from '../../../src/modules/dating/candidates/candidate-exclusion.registry.js';
import { DatingMatchProcessor } from '../../../src/modules/dating/matches/dating-match-jobs.module.js';
import {
  MatchExclusionContributor,
  MatchRelationContributor,
} from '../../../src/modules/dating/matches/match-contributors.js';
import { DateEventMatchRegistry } from '../../../src/modules/event/participants/date-event-match.registry.js';
import { ViewerRelationRegistry } from '../../../src/modules/profile/privacy/viewer-relation.registry.js';
import { ALICE, BOB, CARA } from './support/dating-fakes.js';
import { FakeMatchStore, matchRow } from './support/match-fakes.js';
import { FakeScopedConfig } from './support/swipe-fakes.js';

const NOW = new Date('2026-09-17T12:00:00.000Z');

describe('the exclusion contributor', () => {
  it('claims "matches" and excludes every counterpart, active, expired or unmatched', async () => {
    const store = new FakeMatchStore();
    store.seed(matchRow({ id: '99999999-0000-4000-8000-000000000051' }));
    store.seed(
      matchRow({ id: '99999999-0000-4000-8000-000000000052', userB: CARA, status: 'expired' }),
    );
    const registry = new CandidateExclusionRegistry();
    new MatchExclusionContributor(registry, store as never).onModuleInit();

    expect(registry.claimed()).toEqual(['matches']);
    expect([...(await registry.excludedIdsFor(ALICE))].toSorted()).toEqual([BOB, CARA].toSorted());
    expect([...(await registry.excludedIdsFor(BOB))]).toEqual([ALICE]);
  });
});

function buildRelation() {
  const store = new FakeMatchStore();
  const relations = new ViewerRelationRegistry();
  const config = new FakeScopedConfig();
  const dateEvents = new DateEventMatchRegistry(config as never);
  new MatchRelationContributor(relations, dateEvents, store as never).onModuleInit();
  return { store, relations, dateEvents };
}

describe('the relation contributor', () => {
  it('answers isMatch for an active match only, in both registries', async () => {
    const { store, relations, dateEvents } = buildRelation();
    expect(relations.claimed()).toEqual(['dating']);

    store.seed(matchRow());
    expect(await relations.isMatch(ALICE, BOB)).toBe(true);
    expect(await relations.isMatch(BOB, ALICE)).toBe(true);
    expect(await relations.isMatch(ALICE, CARA)).toBe(false);
    expect(await dateEvents.decide({ organizerUserId: ALICE, inviteeUserId: BOB })).toEqual({
      allowed: true,
    });

    store.seed(matchRow({ status: 'expired' }));
    expect(await relations.isMatch(ALICE, BOB)).toBe(false);
    expect(await dateEvents.decide({ organizerUserId: ALICE, inviteeUserId: BOB })).toEqual({
      allowed: false,
      reason: 'not_a_match',
    });
  });

  it('names the other seat of an active match for Suggest a Date, and nobody otherwise (P69)', async () => {
    const { store, dateEvents } = buildRelation();
    const row = matchRow();
    store.seed(row);

    expect(await dateEvents.counterpartOf(ALICE, row.id)).toBe(BOB);
    expect(await dateEvents.counterpartOf(BOB, row.id)).toBe(ALICE);
    // Somebody else's match is the same answer as no match.
    expect(await dateEvents.counterpartOf(CARA, row.id)).toBeNull();

    store.seed(matchRow({ status: 'unmatched' }));
    expect(await dateEvents.counterpartOf(ALICE, row.id)).toBeNull();
  });

  it('date_event.require_match no longer refuses for want of a check (PRD §12 q346)', async () => {
    const { dateEvents } = buildRelation();
    expect(await dateEvents.decide({ organizerUserId: ALICE, inviteeUserId: CARA })).toEqual({
      allowed: false,
      reason: 'not_a_match',
    });
  });
});

function buildProcessor() {
  const expire = vi.fn(async () => 'done');
  const remindExpiring = vi.fn(async () => 'sent');
  const lapse = vi.fn(async () => 'lapsed');
  const recheckIncognito = vi.fn(async () => 'kept');
  const processor = new DatingMatchProcessor(
    {} as never,
    { expire, remindExpiring } as never,
    { lapse, recheckIncognito } as never,
  );
  const run = (name: string, data: unknown) =>
    (processor as unknown as { handle(job: unknown): Promise<void> }).handle({
      name,
      data,
      id: 'j1',
      attemptsMade: 0,
      opts: { attempts: 1 },
    });
  return { expire, remindExpiring, lapse, recheckIncognito, run };
}

describe('the dating-match worker', () => {
  it('routes the two job names to the service', async () => {
    const { expire, remindExpiring, run } = buildProcessor();
    const expiresAt = NOW.toISOString();
    await run('match-expire', { matchId: 'm1', expiresAt });
    await run('match-expiring', { matchId: 'm1', expiresAt, userId: ALICE });
    expect(expire).toHaveBeenCalledWith({ matchId: 'm1', expiresAt });
    expect(remindExpiring).toHaveBeenCalledWith({ matchId: 'm1', expiresAt, userId: ALICE });
  });

  it('routes P71’s snooze-end and incognito-recheck to the visibility service', async () => {
    const { lapse, recheckIncognito, run } = buildProcessor();
    await run('snooze-end', { userId: ALICE, until: NOW.toISOString() });
    await run('incognito-recheck', { userId: ALICE });
    expect(lapse).toHaveBeenCalledWith({ userId: ALICE, until: NOW.toISOString() });
    expect(recheckIncognito).toHaveBeenCalledWith({ userId: ALICE });
  });

  it('fails a job name it does not know rather than completing it', async () => {
    const { run } = buildProcessor();
    await expect(run('match-something-else', {})).rejects.toThrow(/unknown job name/u);
  });
});
