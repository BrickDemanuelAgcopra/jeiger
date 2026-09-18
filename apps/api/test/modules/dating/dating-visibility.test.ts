/**
 * Snooze and Incognito (`DATE-7`; feature map §15; P71 · TASK-071; ADR-079):
 * `DatingVisibilityService` and the registrations beside it.
 *
 * - A snooze takes one of `snooze.durations` and an Away status from the
 *   `snooze_statuses` catalogue, behind `snooze_mode`; it pauses the timers
 *   (`'snooze'`), announces `dating.visibility_changed` and schedules its end.
 * - Waking — early, or at `snooze_until` — is never gated, resumes, and a
 *   `snooze-end` job for a snooze that changed since does nothing.
 * - Incognito is on under `@Requires` (the route), off always, and turned off
 *   when a plan change leaves `can('dating.incognito')` refusing.
 * - The `'snooze'` index contributor, the leaderboard contributor and the Note
 *   review contributor answer what their registries ask.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CandidateVisibilityRegistry } from '../../../src/modules/dating/index/candidate-visibility.registry.js';
import { NoteReviewRegistry } from '../../../src/modules/dating/consumables/note-review.registry.js';
import { DatingVisibilityService } from '../../../src/modules/dating/visibility/dating-visibility.service.js';
import { SnoozeVisibilityContributor } from '../../../src/modules/dating/visibility/snooze-visibility.contributor.js';
import {
  IncognitoLeaderboardContributor,
  IncognitoPlanListener,
  NoteReviewContributor,
} from '../../../src/modules/dating/visibility/visibility-contributors.js';
import { LeaderboardVisibilityRegistry } from '../../../src/modules/profile/privacy/leaderboard-visibility.registry.js';
import type { DatingActor } from '../../../src/modules/dating/dating.types.js';
import { FakeConfig } from '../identity/support/fakes.js';
import {
  ALICE,
  BOB,
  FakeDatingProfiles,
  FakeVisibilityStore,
  NOW,
} from './support/dating-fakes.js';

const actor: DatingActor = {
  userId: ALICE,
  entitlement: { userId: ALICE, audience: 'consumer', country: 'GB' },
};
const HOUR = 3_600_000;

let store: FakeVisibilityStore;
let matches: { pauseFor: ReturnType<typeof vi.fn>; resumeFor: ReturnType<typeof vi.fn> };
let events: { visibilityChanged: ReturnType<typeof vi.fn> };
let flagOn: boolean;
let allowed: boolean;
let queued: { name: string; data: unknown; options: Record<string, unknown> }[];
let service: DatingVisibilityService;

beforeEach(() => {
  store = new FakeVisibilityStore();
  matches = { pauseFor: vi.fn(async () => 1), resumeFor: vi.fn(async () => 1) };
  events = { visibilityChanged: vi.fn(async () => undefined) };
  flagOn = true;
  allowed = true;
  queued = [];
  const profiles = new FakeDatingProfiles();
  service = new DatingVisibilityService(
    store as never,
    matches as never,
    events as never,
    new FakeConfig() as never,
    { isOn: async () => flagOn } as never,
    { can: async () => ({ allowed }) } as never,
    { items: async () => [{ key: 'travelling', label: 'Travelling' }] } as never,
    {
      add: async (
        _queue: string,
        name: string,
        data: unknown,
        options: Record<string, unknown>,
      ) => {
        queued.push({ name, data, options });
      },
    } as never,
    profiles,
  );
});

describe('snooze', () => {
  it('takes an offered length and a catalogue status, pauses, announces and schedules the end', async () => {
    const view = await service.snooze(actor, { durationHours: 72, statusKey: 'travelling' }, NOW);
    const until = new Date(NOW.getTime() + 72 * HOUR).toISOString();
    expect(view.snooze).toEqual({ since: NOW.toISOString(), until, statusKey: 'travelling' });
    expect(view.durations).toEqual([24, 72, 168, null]);
    expect(matches.pauseFor).toHaveBeenCalledWith(ALICE, NOW, 'snooze');
    expect(events.visibilityChanged).toHaveBeenCalledWith(ALICE, 'snoozed');
    expect(queued).toEqual([
      {
        name: 'snooze-end',
        data: { userId: ALICE, until },
        options: { delay: 72 * HOUR, idempotencyKey: `snooze-end:${ALICE}:${until}` },
      },
    ]);
  });

  it('schedules nothing for an indefinite snooze', async () => {
    const view = await service.snooze(actor, { durationHours: null }, NOW);
    expect(view.snooze?.until).toBeNull();
    expect(queued).toHaveLength(0);
  });

  it('refuses a length not offered, an unknown status, and anything with the flag off', async () => {
    await expect(service.snooze(actor, { durationHours: 48 }, NOW)).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(
      service.snooze(actor, { durationHours: 24, statusKey: 'on_mars' }, NOW),
    ).rejects.toMatchObject({ reason: 'invalid' });
    flagOn = false;
    await expect(service.snooze(actor, { durationHours: 24 }, NOW)).rejects.toMatchObject({
      reason: 'capability',
    });
    expect(matches.pauseFor).not.toHaveBeenCalled();
  });

  it('wakes early, idempotently, and never behind the flag', async () => {
    await service.snooze(actor, { durationHours: 24 }, NOW);
    flagOn = false;
    const view = await service.unsnooze(actor, NOW);
    expect(view.snooze).toBeNull();
    expect(matches.resumeFor).toHaveBeenCalledWith(ALICE, NOW);
    expect(events.visibilityChanged).toHaveBeenLastCalledWith(ALICE, 'unsnoozed');

    await service.unsnooze(actor, NOW);
    expect(matches.resumeFor).toHaveBeenCalledTimes(1);
  });

  it('lapses at snooze_until, and a job for a snooze that changed since does nothing', async () => {
    await service.snooze(actor, { durationHours: 24 }, NOW);
    const until = new Date(NOW.getTime() + 24 * HOUR);
    const job = { userId: ALICE, until: until.toISOString() };

    expect(await service.lapse(job, new Date(until.getTime() - 1))).toBe('skipped_stale');
    // Re-snoozed for longer: yesterday's job is stale.
    await service.snooze(actor, { durationHours: 72 }, NOW);
    expect(await service.lapse(job, until)).toBe('skipped_stale');
    expect(matches.resumeFor).not.toHaveBeenCalled();

    const later = { userId: ALICE, until: new Date(NOW.getTime() + 72 * HOUR).toISOString() };
    expect(await service.lapse(later, new Date(later.until))).toBe('lapsed');
    expect(matches.resumeFor).toHaveBeenCalledTimes(1);
    expect((await service.view(actor, new Date(later.until))).snooze).toBeNull();
  });

  it('keeps the snooze when the timers cannot be paused — the row is the record', async () => {
    matches.pauseFor.mockRejectedValueOnce(new Error('postgres blinked'));
    const view = await service.snooze(actor, { durationHours: 24 }, NOW);
    expect(view.snooze).not.toBeNull();
  });
});

describe('incognito', () => {
  it('turns on and off idempotently, announcing only a change', async () => {
    expect((await service.setIncognito(actor, true, NOW)).incognito).toBe(true);
    await service.setIncognito(actor, true, NOW);
    expect((await service.setIncognito(actor, false, NOW)).incognito).toBe(false);
    expect(events.visibilityChanged.mock.calls.map((call) => call[1])).toEqual([
      'incognito_on',
      'incognito_off',
    ]);
  });

  it('turns off when a plan change leaves dating.incognito refused, now and after the cache TTL', async () => {
    store.incognito(ALICE);
    await service.onPlanChanged(ALICE, 'evt-1');
    expect(store.rows.get(ALICE)?.incognito).toBe(true);
    expect(queued[0]).toMatchObject({
      name: 'incognito-recheck',
      data: { userId: ALICE },
      options: { delay: 65_000, idempotencyKey: `incognito-recheck:${ALICE}:evt-1` },
    });

    allowed = false;
    expect(await service.recheckIncognito({ userId: ALICE })).toBe('turned_off');
    expect(store.rows.get(ALICE)?.incognito).toBe(false);
    expect(await service.recheckIncognito({ userId: ALICE })).toBe('off');
  });

  it('the plan listener reads the account from the subject or the payload', async () => {
    const onPlanChanged = vi.fn(async () => undefined);
    const listener = new IncognitoPlanListener({ onPlanChanged } as never);
    const base = { id: 'e', name: 'subscription.changed', occurredAt: NOW.toISOString() };
    await listener.onSubscriptionChanged({
      ...base,
      subject: { type: 'user', id: ALICE },
      payload: {},
    } as never);
    await listener.onSubscriptionChanged({
      ...base,
      subject: { type: 'subscription', id: 's' },
      payload: { userId: BOB },
    } as never);
    expect(onPlanChanged.mock.calls).toEqual([
      [ALICE, 'e'],
      [BOB, 'e'],
    ]);
  });
});

describe('the registrations', () => {
  it('hides a snoozed person from the index, and only while the snooze is in force', async () => {
    const registry = new CandidateVisibilityRegistry();
    const contributor = new SnoozeVisibilityContributor(registry, store as never);
    contributor.onModuleInit();
    expect(registry.claimed()).toEqual(['snooze']);

    store.snooze(ALICE, NOW, new Date(NOW.getTime() + HOUR));
    store.incognito(BOB);
    expect([...(await contributor.hiddenAmong([ALICE, BOB], NOW))]).toEqual([ALICE]);
    expect([...(await contributor.hiddenAmong([ALICE], new Date(NOW.getTime() + HOUR)))]).toEqual(
      [],
    );
  });

  it('keeps an incognito person off the leaderboards, and a snoozed one on them', async () => {
    const registry = new LeaderboardVisibilityRegistry();
    new IncognitoLeaderboardContributor(registry, store as never).onModuleInit();
    store.incognito(ALICE);
    store.snooze(BOB, NOW, null);
    expect([...(await registry.hiddenAmong([ALICE, BOB]))]).toEqual([ALICE]);
  });

  it('judges a Note with the same review as a chat message, and a refusal wins', async () => {
    const registry = new NoteReviewRegistry();
    const review = vi.fn(async () => ({
      outcome: 'require_edit' as const,
      skipped: null,
      score: 0.8,
    }));
    new NoteReviewContributor(registry, { review } as never).onModuleInit();
    const verdict = await registry.review({
      senderId: ALICE,
      targetId: BOB,
      text: 'hey',
      anchorKind: null,
      country: 'GB',
    });
    expect(verdict.outcome).toBe('require_edit');
    expect(review).toHaveBeenCalledWith({
      text: 'hey',
      senderId: ALICE,
      country: 'GB',
      audience: 'consumer',
      surface: 'note',
    });
  });
});
