/**
 * The phone's own dating logic (P73 · TASK-073): the swipe gesture's decision,
 * the copy tables over the contracts' enums, the push → refresh filter and the
 * once-per-session GPS fix.
 *
 * None of these decides what the API decides; each decides something only the
 * phone has — what a finger meant, which sentence to draw, whether a push is
 * about dating, when to ask the GPS.
 */

import {
  DENY_REASONS,
  FIRST_MOVE_KEYS,
  ID_DOCUMENT_TYPES,
  MATCH_CHAT_LOCK_REASONS,
  MATCH_STATUSES,
  PERSON_VERIFICATION_STATUSES,
  VERIFICATION_BLOCKED_REASONS,
  LIKED_YOU_DEEP_LINK,
  VERIFICATION_DEEP_LINK,
} from '@jeiger/contracts';

import {
  BUY_MORE_PLACEHOLDER,
  FIRST_MOVE_COPY,
  ID_DOCUMENT_COPY,
  LOCK_COPY,
  MATCH_STATUS_COPY,
  VERIFICATION_BLOCKED_COPY,
  VERIFICATION_STATUS_COPY,
  creditsSentence,
  likesSentence,
  upgradeSentence,
} from '@/lib/dating/copy';
import {
  reportFixOnce,
  resetLocationReport,
  type LocationPort,
} from '@/lib/dating/location-report';
import { announceDatingChanged, datingPathOf, onDatingChanged } from '@/lib/dating/refresh';
import {
  SWIPE_DISTANCE_RATIO,
  SWIPE_FLICK_MIN_DISTANCE,
  SWIPE_FLICK_VELOCITY,
  swipeIntent,
  swipeRotation,
} from '@/lib/dating/swipe-gesture';

describe('swipeIntent', () => {
  const width = 400;
  const far = width * SWIPE_DISTANCE_RATIO;

  it('likes a drag right past the distance and passes one left', () => {
    expect(swipeIntent(far, 0, width)).toBe('like');
    expect(swipeIntent(-far, 0, width)).toBe('pass');
  });

  it('springs back a short, slow drag', () => {
    expect(swipeIntent(far - 1, 0, width)).toBeNull();
    expect(swipeIntent(-(far - 1), -100, width)).toBeNull();
    expect(swipeIntent(0, 0, width)).toBeNull();
  });

  it('commits a fast flick over a short distance, in its own direction', () => {
    expect(swipeIntent(SWIPE_FLICK_MIN_DISTANCE, SWIPE_FLICK_VELOCITY, width)).toBe('like');
    expect(swipeIntent(-SWIPE_FLICK_MIN_DISTANCE, -SWIPE_FLICK_VELOCITY, width)).toBe('pass');
  });

  it('never likes a tap’s jitter, however fast', () => {
    expect(swipeIntent(SWIPE_FLICK_MIN_DISTANCE - 1, SWIPE_FLICK_VELOCITY * 3, width)).toBeNull();
  });

  it('sends the card home when the finger reverses — even past the distance', () => {
    expect(swipeIntent(far + 50, -SWIPE_FLICK_VELOCITY, width)).toBeNull();
    expect(swipeIntent(-(far + 50), SWIPE_FLICK_VELOCITY, width)).toBeNull();
  });

  it('refuses nonsense input rather than guessing', () => {
    expect(swipeIntent(Number.NaN, 0, width)).toBeNull();
    expect(swipeIntent(far, Number.POSITIVE_INFINITY, width)).toBeNull();
    expect(swipeIntent(far, 0, 0)).toBeNull();
  });

  it('is symmetric: a mirrored drag gives the mirrored answer, over a sweep', () => {
    for (let dx = -600; dx <= 600; dx += 7) {
      for (const vx of [-2000, -900, -300, 0, 300, 900, 2000]) {
        const right = swipeIntent(dx, vx, width);
        const left = swipeIntent(-dx, -vx, width);
        const mirrored = right === 'like' ? 'pass' : right === 'pass' ? 'like' : null;
        expect(left).toBe(mirrored);
      }
    }
  });

  it('tilts at most 12° either way', () => {
    expect(swipeRotation(width * 5, width)).toBe(12);
    expect(swipeRotation(-width * 5, width)).toBe(-12);
    expect(swipeRotation(0, width)).toBe(0);
    expect(swipeRotation(100, 0)).toBe(0);
  });
});

describe('copy tables over the contracts enums', () => {
  it('has a first-move sentence for every key, naming the other person where it should', () => {
    for (const key of FIRST_MOVE_KEYS) expect(FIRST_MOVE_COPY[key]('Ben')).toMatch(/\S/u);
    expect(FIRST_MOVE_COPY.them('Ben')).toBe('Ben makes the first move.');
  });

  it('has a lock sentence for every lock reason and a label for every status', () => {
    for (const reason of MATCH_CHAT_LOCK_REASONS) expect(LOCK_COPY[reason]('Ben')).toMatch(/\S/u);
    for (const status of MATCH_STATUSES) expect(MATCH_STATUS_COPY[status]).toMatch(/\S/u);
  });

  it('words every verification status, blocked reason and document', () => {
    for (const status of PERSON_VERIFICATION_STATUSES) {
      expect(VERIFICATION_STATUS_COPY[status]).toMatch(/\S/u);
    }
    for (const reason of VERIFICATION_BLOCKED_REASONS) {
      if (reason === 'already_verified') continue; // drawn as "Verified." instead
      expect(VERIFICATION_BLOCKED_COPY[reason]).toMatch(/\S/u);
    }
    for (const type of ID_DOCUMENT_TYPES) expect(ID_DOCUMENT_COPY[type]).toMatch(/\S/u);
  });

  it('words every pipeline step, and an unknown reason, without naming a plan', () => {
    const sentences = [...DENY_REASONS, 'something_else', undefined].map((reason) =>
      upgradeSentence('Backtrack', reason),
    );
    for (const sentence of sentences) expect(sentence).toMatch(/^.*Backtrack.*\.$/u);
    // The notice names the step, never a tier to buy.
    for (const sentence of [...sentences, BUY_MORE_PLACEHOLDER]) {
      expect(sentence).not.toMatch(/\b(premium|gold|plus|platinum|pro)\b/iu);
    }
  });

  it('says credits and likes as the API answered them', () => {
    expect(creditsSentence(null)).toBe('balance unavailable');
    expect(creditsSentence(Number.POSITIVE_INFINITY)).toBe('unlimited');
    expect(creditsSentence(0)).toBe('none left');
    expect(creditsSentence(3)).toBe('3 left');
    expect(likesSentence({ unlimited: true, limit: null, remaining: null })).toBe(
      'Unlimited likes.',
    );
    expect(likesSentence({ unlimited: false, limit: null, remaining: null })).toMatch(
      /still pass/u,
    );
    expect(likesSentence({ unlimited: false, limit: 25, remaining: 1 })).toBe('1 like left today.');
    expect(likesSentence({ unlimited: false, limit: 25, remaining: 0 })).toBe(
      'No likes left today.',
    );
  });
});

describe('a dating push nudges the open screens', () => {
  it('recognises the paths the dating templates deep-link to', () => {
    expect(datingPathOf({ deepLink: 'jeiger://messages/c-1' })).toBe('/messages/c-1');
    expect(datingPathOf({ deepLink: LIKED_YOU_DEEP_LINK })).toBe('/dating/liked-you');
    expect(datingPathOf({ deepLink: VERIFICATION_DEEP_LINK })).toBe('/settings/verification');
    expect(datingPathOf({ deepLink: '/dating' })).toBe('/dating');
  });

  it('ignores anything else: another feature, another origin, no link at all', () => {
    expect(datingPathOf({ deepLink: '/events/e-1' })).toBeNull();
    expect(datingPathOf({ deepLink: 'https://evil.example/dating' })).toBeNull();
    expect(datingPathOf({ deepLink: '/dating/../settings' })).toBeNull();
    expect(datingPathOf({})).toBeNull();
    expect(datingPathOf(null)).toBeNull();
  });

  it('calls every listener, and a removed one no more', () => {
    const heard: string[] = [];
    const off = onDatingChanged((path) => heard.push(`a:${path}`));
    const offB = onDatingChanged((path) => heard.push(`b:${path}`));
    announceDatingChanged('/dating/matches');
    off();
    announceDatingChanged('/messages/c-1');
    offB();
    expect(heard).toEqual(['a:/dating/matches', 'b:/dating/matches', 'b:/messages/c-1']);
  });
});

/** A location port that grants or refuses, and answers `fix`. */
const port = (
  granted: boolean,
  fix: LocationPort['currentFix'] = async () => ({
    latitude: 51.5,
    longitude: -0.12,
    accuracyM: 30,
  }),
): LocationPort => ({ requestPermission: async () => granted, currentFix: fix });

describe('the session’s one GPS fix', () => {
  beforeEach(() => resetLocationReport());

  it('reports one fix, once, with permission', async () => {
    const report = jest.fn(async () => undefined);
    await expect(reportFixOnce(port(true), report)).resolves.toBe(true);
    await expect(reportFixOnce(port(true), report)).resolves.toBe(false);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ latitude: 51.5, longitude: -0.12, accuracyM: 30 });
  });

  it('reports nothing without permission, and does not ask again this session', async () => {
    const report = jest.fn(async () => undefined);
    const denied = port(false);
    const ask = jest.spyOn(denied, 'requestPermission');
    await expect(reportFixOnce(denied, report)).resolves.toBe(false);
    await expect(reportFixOnce(denied, report)).resolves.toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });

  it('swallows a GPS or network failure — nothing a dater sees depends on it', async () => {
    await expect(
      reportFixOnce(
        port(true, async () => Promise.reject(new Error('no fix'))),
        jest.fn(),
      ),
    ).resolves.toBe(false);
    resetLocationReport();
    await expect(
      reportFixOnce(port(true), async () => Promise.reject(new Error('offline'))),
    ).resolves.toBe(false);
  });

  it('two screens mounting together ask once', async () => {
    const report = jest.fn(async () => undefined);
    const results = await Promise.all([
      reportFixOnce(port(true), report),
      reportFixOnce(port(true), report),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(report).toHaveBeenCalledTimes(1);
  });
});
