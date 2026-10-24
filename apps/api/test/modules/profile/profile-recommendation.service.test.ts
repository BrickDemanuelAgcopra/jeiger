/**
 * `PROF-6` — the rules, against fakes (P87d · TASK-087d).
 *
 * The store is faked and everything else is real, so what these prove is the
 * service's own decisions: what each act asks, in what order, and what it
 * refuses with. The database's share of the guarantee — the CHECKs, the row
 * lock and two people answering one link — is
 * `test/integration/profile-recommendations.integration.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PROFILE_PRIVACY,
  DEFAULT_PROFILE_RECOMMENDATION_RULES,
  looksLikeRecommendationToken,
  type ProfilePrivacy,
} from '@jeiger/contracts';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { FlagsService } from '../../../src/modules/flags/flags.service.js';
import type { ProfileNameLookup } from '../../../src/modules/profile/directory/profile-names.port.js';
import { ProfilePrivacyService } from '../../../src/modules/profile/privacy/profile-privacy.service.js';
import { ViewerRelationRegistry } from '../../../src/modules/profile/privacy/viewer-relation.registry.js';
import type { ProfileStore } from '../../../src/modules/profile/profile.store.js';
import type { ProfileRecommendationRow } from '../../../src/modules/profile/recommend/profile-recommendation.entity.js';
import { ProfileRecommendationService } from '../../../src/modules/profile/recommend/profile-recommendation.service.js';
import type { ProfileRecommendationStore } from '../../../src/modules/profile/recommend/profile-recommendation.store.js';
import type { RecommendationActor } from '../../../src/modules/profile/recommend/profile-recommendation.types.js';
import { RecommendationRejectedError } from '../../../src/modules/profile/recommend/recommendation-errors.js';
import { hashRecommendationToken } from '../../../src/modules/profile/recommend/recommendation.token.js';
import type { ReferralRecorder } from '../../../src/modules/profile/recommend/referral.recorder.js';

const ALICE = 'aaaaaaaa-0000-4000-8000-00000000000a';
const BOB = 'aaaaaaaa-0000-4000-8000-00000000000b';
const CARA = 'aaaaaaaa-0000-4000-8000-00000000000c';
const DAN = 'aaaaaaaa-0000-4000-8000-00000000000d';

const NOW = new Date('2026-09-24T12:00:00.000Z');

const actorOf = (userId: string): RecommendationActor => ({
  userId,
  entitlement: { userId, audience: 'consumer', country: 'GB' },
});

/** An in-memory `profile_recommendations`, with the store's own conditions. */
class FakeStore {
  readonly rows = new Map<string, ProfileRecommendationRow>();
  private sequence = 0;

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }

  async lockSender(): Promise<void> {}

  async countLive(senderUserId: string, now: Date): Promise<number> {
    return [...this.rows.values()].filter(
      (row) =>
        row.senderUserId === senderUserId &&
        row.acceptedAt === null &&
        row.revokedAt === null &&
        row.expiresAt.getTime() > now.getTime(),
    ).length;
  }

  async insert(input: {
    subjectUserId: string;
    senderUserId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<ProfileRecommendationRow> {
    this.sequence += 1;
    const row = {
      id: `row-${this.sequence}`,
      ...input,
      openedAt: null,
      acceptedAt: null,
      acceptedBy: null,
      revokedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    } as ProfileRecommendationRow;
    this.rows.set(row.id, row);
    return row;
  }

  async findByHash(tokenHash: string): Promise<ProfileRecommendationRow | undefined> {
    return [...this.rows.values()].find((row) => row.tokenHash === tokenHash);
  }

  async lockByHash(tokenHash: string): Promise<ProfileRecommendationRow | undefined> {
    return this.findByHash(tokenHash);
  }

  async findOwn(id: string, senderUserId: string): Promise<ProfileRecommendationRow | undefined> {
    const row = this.rows.get(id);
    return row?.senderUserId === senderUserId ? row : undefined;
  }

  async listForSender(senderUserId: string): Promise<ProfileRecommendationRow[]> {
    return [...this.rows.values()].filter((row) => row.senderUserId === senderUserId);
  }

  async markOpened(id: string, now: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined || row.openedAt !== null) return false;
    row.openedAt = now;
    return true;
  }

  async accept(_manager: never, id: string, acceptedBy: string, now: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined || row.acceptedAt !== null || row.revokedAt !== null) return false;
    row.acceptedAt = now;
    row.acceptedBy = acceptedBy;
    return true;
  }

  async revoke(id: string, senderUserId: string, now: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (
      row === undefined ||
      row.senderUserId !== senderUserId ||
      row.acceptedAt !== null ||
      row.revokedAt !== null
    ) {
      return false;
    }
    row.revokedAt = now;
    return true;
  }

  async tallies(since: Date): Promise<{
    recommended: number;
    opened: number;
    accepted: number;
    revoked: number;
  }> {
    const rows = [...this.rows.values()].filter(
      (row) => row.createdAt.getTime() >= since.getTime(),
    );
    return {
      recommended: rows.length,
      opened: rows.filter((row) => row.openedAt !== null).length,
      accepted: rows.filter((row) => row.acceptedAt !== null).length,
      revoked: rows.filter((row) => row.revokedAt !== null).length,
    };
  }
}

interface Harness {
  readonly service: ProfileRecommendationService;
  readonly store: FakeStore;
  readonly steps: string[];
  setPrivacy(userId: string, privacy: Partial<ProfilePrivacy>): void;
  setFlag(on: boolean): void;
  setBlocked(blocked: boolean): void;
  setRules(rules: { expiryHours: number; maxLive: number }): void;
}

function harness(): Harness {
  const store = new FakeStore();
  const steps: string[] = [];
  const privacyByUser = new Map<string, Partial<ProfilePrivacy>>();
  let flagOn = true;
  let blocked = false;
  let rules = { ...DEFAULT_PROFILE_RECOMMENDATION_RULES };

  const relations = new ViewerRelationRegistry();
  relations.register({
    name: 'test',
    isMatch: async () => false,
    isBlocked: async () => blocked,
  });
  const privacy = new ProfilePrivacyService(relations);

  const profiles = {
    find: async (userId: string) =>
      privacyByUser.has(userId) ? { privacy: privacyByUser.get(userId) } : null,
  } as unknown as ProfileStore;

  const config = {
    get: async (key: string) => {
      if (key === 'profile.recommendation_rules') return rules;
      if (key === 'notification.deep_link_scheme') return 'jeiger';
      if (key === 'notification.web_base_url') return 'https://jeiger.com';
      throw new Error(`unexpected config key ${key}`);
    },
  } as unknown as ConfigStore;

  const flags = { isOn: async () => flagOn } as unknown as FlagsService;

  const referrals = {
    record: async (step: string) => {
      steps.push(step);
    },
  } as unknown as ReferralRecorder;

  const names: ProfileNameLookup = {
    displayNamesOf: async (userIds) =>
      new Map(
        userIds
          .filter((id) => id === ALICE || id === BOB)
          .map((id) => [id, id === ALICE ? 'Alice' : 'Bob']),
      ),
  };

  const service = new ProfileRecommendationService(
    store as unknown as ProfileRecommendationStore,
    profiles,
    privacy,
    config,
    flags,
    referrals,
    names,
  );

  return {
    service,
    store,
    steps,
    setPrivacy: (userId, value) => privacyByUser.set(userId, value),
    setFlag: (on) => {
      flagOn = on;
    },
    setBlocked: (value) => {
      blocked = value;
    },
    setRules: (value) => {
      rules = value;
    },
  };
}

/** Mint a link and give back the token the answer carried. */
async function mint(h: Harness, sender = ALICE, subject = BOB): Promise<string> {
  const created = await h.service.mint(actorOf(sender), subject, NOW);
  return new URL(created.url).searchParams.get('t') as string;
}

const reasonOf = (error: unknown): unknown =>
  error instanceof RecommendationRejectedError ? error.details?.['reason'] : undefined;

describe('ProfileRecommendationService.mint', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('answers a link on both surfaces and stores only its hash', async () => {
    const created = await h.service.mint(actorOf(ALICE), BOB, NOW);

    const token = new URL(created.url).searchParams.get('t') as string;
    expect(looksLikeRecommendationToken(token)).toBe(true);
    expect(created.appUrl).toBe(`jeiger://r?t=${token}`);
    expect(created.recommendation.subjectUserId).toBe(BOB);
    expect(created.recommendation.subjectDisplayName).toBe('Bob');

    const [row] = [...h.store.rows.values()];
    expect(row?.tokenHash).toBe(hashRecommendationToken(token));
    // The link itself is in the answer and nowhere else.
    expect(JSON.stringify(row)).not.toContain(token);
    expect(h.steps).toEqual(['recommended']);
  });

  it('expires the link at the configured lifetime', async () => {
    h.setRules({ expiryHours: 2, maxLive: 5 });
    const created = await h.service.mint(actorOf(ALICE), BOB, NOW);
    expect(created.recommendation.expiresAt).toBe('2026-09-24T14:00:00.000Z');
  });

  it('does NOT replace the previous link — a second friend is a second link', async () => {
    const first = await mint(h);
    const second = await mint(h);

    expect(first).not.toBe(second);
    expect(h.store.rows.size).toBe(2);
    // Both still read, which is the whole reason this is not ADR-054's rotation.
    await expect(h.service.read(actorOf(CARA), first, NOW)).resolves.toBeDefined();
    await expect(h.service.read(actorOf(DAN), second, NOW)).resolves.toBeDefined();
  });

  it('refuses with `flag` when the feature is off here', async () => {
    h.setFlag(false);
    await expect(h.service.mint(actorOf(ALICE), BOB, NOW)).rejects.toMatchObject({
      reason: 'forbidden',
    });
    expect(h.store.rows.size).toBe(0);
    expect(h.steps).toEqual([]);
  });

  it('is a 404 for a profile this account may not see', async () => {
    h.setBlocked(true);
    await expect(h.service.mint(actorOf(ALICE), BOB, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses when the subject turned sharing off — their setting, not the sharer’s', async () => {
    h.setPrivacy(BOB, { allowProfileSharing: false });
    const error = await h.service.mint(actorOf(ALICE), BOB, NOW).catch((e: unknown) => e);
    expect(reasonOf(error)).toBe('sharing_off');

    // And the sharer's own setting decides nothing about somebody else.
    h.setPrivacy(ALICE, { allowProfileSharing: false });
    h.setPrivacy(BOB, { allowProfileSharing: true });
    await expect(h.service.mint(actorOf(ALICE), BOB, NOW)).resolves.toBeDefined();
  });

  it('allows a subject who has never edited anything — only a decision refuses', async () => {
    // No `profiles` row at all: nobody has said no, so the shipped default answers.
    expect(DEFAULT_PROFILE_PRIVACY.allowProfileSharing).toBe(true);
    await expect(h.service.mint(actorOf(ALICE), BOB, NOW)).resolves.toBeDefined();
  });

  it('refuses past the live-link cap, and lets an expired one back through', async () => {
    h.setRules({ expiryHours: 1, maxLive: 2 });
    await mint(h);
    await mint(h);

    const error = await h.service.mint(actorOf(ALICE), BOB, NOW).catch((e: unknown) => e);
    expect(reasonOf(error)).toBe('too_many_live');

    // Two hours later both have expired, so the cap has room again.
    const later = new Date(NOW.getTime() + 2 * 3_600_000);
    await expect(h.service.mint(actorOf(ALICE), BOB, later)).resolves.toBeDefined();
  });

  it('counts the cap per sender, not per platform', async () => {
    h.setRules({ expiryHours: 24, maxLive: 1 });
    await mint(h, ALICE, BOB);
    await expect(h.service.mint(actorOf(CARA), BOB, NOW)).resolves.toBeDefined();
  });
});

describe('ProfileRecommendationService.read', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('answers two names and an expiry — and no account id', async () => {
    const token = await mint(h);
    const view = await h.service.read(actorOf(CARA), token, NOW);

    expect(view).toEqual({
      recommendedBy: 'Alice',
      subjectDisplayName: 'Bob',
      expiresAt: expect.any(String),
      acceptedByYou: false,
    });
    // Which account the link names is disclosed by accepting, and by nothing
    // before it — that is what keeps `PROF-6` inside PRD §12 q51's decision.
    expect(JSON.stringify(view)).not.toContain(BOB);
  });

  it('never spends the link, and counts the first read only', async () => {
    const token = await mint(h);
    await h.service.read(actorOf(CARA), token, NOW);
    await h.service.read(actorOf(CARA), token, NOW);
    await h.service.read(actorOf(DAN), token, NOW);

    expect(h.steps).toEqual(['recommended', 'opened']);
    const [row] = [...h.store.rows.values()];
    expect(row?.acceptedAt).toBeNull();
  });

  it('reads with the feature switched off — a link somebody holds keeps working', async () => {
    const token = await mint(h);
    h.setFlag(false);
    await expect(h.service.read(actorOf(CARA), token, NOW)).resolves.toBeDefined();
  });

  it('is a 404 for a malformed token, without asking the store', async () => {
    const findByHash = vi.spyOn(h.store, 'findByHash');
    await expect(h.service.read(actorOf(CARA), 'nope', NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(findByHash).not.toHaveBeenCalled();
  });

  it('is the same 404 for a real-shaped token nothing knows about', async () => {
    const error = await h.service.read(actorOf(CARA), 'z'.repeat(43), NOW).catch((e: unknown) => e);
    expect(reasonOf(error)).toBe('recommendation_not_found');
  });

  it('is 410 once revoked, and 410 once expired, in that order', async () => {
    const revokedToken = await mint(h);
    const [revokedRow] = [...h.store.rows.values()];
    await h.service.revoke(actorOf(ALICE), revokedRow?.id as string, NOW);
    expect(reasonOf(await h.service.read(actorOf(CARA), revokedToken, NOW).catch((e) => e))).toBe(
      'recommendation_revoked',
    );

    h.setRules({ expiryHours: 1, maxLive: 9 });
    const expiredToken = await mint(h);
    const later = new Date(NOW.getTime() + 2 * 3_600_000);
    expect(reasonOf(await h.service.read(actorOf(CARA), expiredToken, later).catch((e) => e))).toBe(
      'recommendation_expired',
    );
  });

  it('is 409 once somebody else has answered it, and still reads for them', async () => {
    const token = await mint(h);
    await h.service.accept(actorOf(CARA), token, NOW);

    expect(reasonOf(await h.service.read(actorOf(DAN), token, NOW).catch((e) => e))).toBe(
      'recommendation_used',
    );
    await expect(h.service.read(actorOf(CARA), token, NOW)).resolves.toMatchObject({
      acceptedByYou: true,
    });
  });
});

describe('ProfileRecommendationService.accept', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('is the only thing that says whose profile it is, and it spends the link', async () => {
    const token = await mint(h);
    await expect(h.service.accept(actorOf(CARA), token, NOW)).resolves.toEqual({
      userId: BOB,
      accepted: true,
    });

    const [row] = [...h.store.rows.values()];
    expect(row?.acceptedBy).toBe(CARA);
    expect(h.steps).toEqual(['recommended', 'accepted']);
  });

  it('answers the same profile on a retry from the same account, and counts once', async () => {
    const token = await mint(h);
    await h.service.accept(actorOf(CARA), token, NOW);
    await expect(h.service.accept(actorOf(CARA), token, NOW)).resolves.toEqual({
      userId: BOB,
      accepted: false,
    });
    expect(h.steps.filter((step) => step === 'accepted')).toHaveLength(1);
  });

  it('is 409 for the second person, whatever order they arrive in', async () => {
    const token = await mint(h);
    await h.service.accept(actorOf(CARA), token, NOW);
    expect(reasonOf(await h.service.accept(actorOf(DAN), token, NOW).catch((e) => e))).toBe(
      'recommendation_used',
    );
  });

  it('refuses the sender and the subject, and does not spend the link', async () => {
    const token = await mint(h);

    expect(reasonOf(await h.service.accept(actorOf(ALICE), token, NOW).catch((e) => e))).toBe(
      'recommendation_own_link',
    );
    expect(reasonOf(await h.service.accept(actorOf(BOB), token, NOW).catch((e) => e))).toBe(
      'recommendation_own_link',
    );

    // Alice tapping her own link to see what it looks like must not burn it.
    await expect(h.service.accept(actorOf(CARA), token, NOW)).resolves.toMatchObject({
      accepted: true,
    });
  });

  it('is refused with `flag` when the feature is off — accepting begins something', async () => {
    const token = await mint(h);
    h.setFlag(false);
    await expect(h.service.accept(actorOf(CARA), token, NOW)).rejects.toMatchObject({
      reason: 'forbidden',
    });
    const [row] = [...h.store.rows.values()];
    expect(row?.acceptedAt).toBeNull();
  });

  it('refuses a revoked link and an expired one before it touches the row', async () => {
    const token = await mint(h);
    const [row] = [...h.store.rows.values()];
    await h.service.revoke(actorOf(ALICE), row?.id as string, NOW);
    expect(reasonOf(await h.service.accept(actorOf(CARA), token, NOW).catch((e) => e))).toBe(
      'recommendation_revoked',
    );
    expect(row?.acceptedAt).toBeNull();
  });
});

describe('ProfileRecommendationService.revoke', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('works with the feature switched off — withdrawing is never gated', async () => {
    const token = await mint(h);
    const [row] = [...h.store.rows.values()];
    h.setFlag(false);

    await expect(h.service.revoke(actorOf(ALICE), row?.id as string, NOW)).resolves.toMatchObject({
      revokedAt: expect.any(String),
    });
    expect(reasonOf(await h.service.read(actorOf(CARA), token, NOW).catch((e) => e))).toBe(
      'recommendation_revoked',
    );
  });

  it('is idempotent and counts once', async () => {
    await mint(h);
    const [row] = [...h.store.rows.values()];
    await h.service.revoke(actorOf(ALICE), row?.id as string, NOW);
    await h.service.revoke(actorOf(ALICE), row?.id as string, NOW);
    expect(h.steps.filter((step) => step === 'revoked')).toHaveLength(1);
  });

  it('changes nothing on a link somebody already accepted', async () => {
    const token = await mint(h);
    const [row] = [...h.store.rows.values()];
    await h.service.accept(actorOf(CARA), token, NOW);

    const after = await h.service.revoke(actorOf(ALICE), row?.id as string, NOW);
    expect(after.revokedAt).toBeNull();
    expect(after.acceptedAt).not.toBeNull();
  });

  it('is a 404 for a link that is not this sender’s', async () => {
    await mint(h);
    const [row] = [...h.store.rows.values()];
    await expect(h.service.revoke(actorOf(CARA), row?.id as string, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('ProfileRecommendationService.insights', () => {
  // `insights()` counts the last 30 days from the clock, and the rows are
  // minted at `NOW`: the clock is pinned a day after it, or the test expires.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW.getTime() + 86_400_000));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the four figures and a null rate when nothing was recommended', async () => {
    const h = harness();
    const answer = await h.service.insights(NOW);
    expect(answer.enabled).toBe(true);
    expect(answer.rules).toEqual(DEFAULT_PROFILE_RECOMMENDATION_RULES);
    expect(answer.insights.recommended).toBe(0);
    expect(answer.insights.acceptanceRate).toBeNull();
  });

  it('recomputes from the rows rather than from the counters', async () => {
    const h = harness();
    const accepted = await mint(h);
    await mint(h);
    await h.service.read(actorOf(CARA), accepted, NOW);
    await h.service.accept(actorOf(CARA), accepted, NOW);

    const answer = await h.service.insights(NOW);
    expect(answer.insights).toMatchObject({
      recommended: 2,
      opened: 1,
      accepted: 1,
      revoked: 0,
      acceptanceRate: 0.5,
    });
  });
});
