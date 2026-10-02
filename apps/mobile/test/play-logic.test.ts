/**
 * The pure parts of the Play screen (P63 · TASK-063).
 *
 * Each of these is a function whose failure would be invisible on a device:
 * a Play link that routed to the home screen still *opens* the app, a
 * `next` that sent somebody elsewhere still *signs them in*, a scene that lit
 * the wrong hand still *draws*, and a feedback board that played through the
 * mute still *works*. The room, the crypto and the arena have their own
 * suites; this one is the glue.
 */

import { RPS_PLAY_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';
import type { HandPose, RpsViewState, ScenePose } from '@jeiger/contracts';

import { describeScene } from '@/components/play/PlayArena';
import { handPaint, handTarget, ringFor, shapeFor } from '@/components/play/RpsScene';
import { APP_SCHEME, pathFromDeepLink } from '@/lib/deep-links';
import { createFeedback, SOUND_ASSETS, type PlayerLike, type SoundCue } from '@/lib/game/feedback';
import { presentationFor, stakeOf } from '@/lib/game/presentation';
import { arenaCosmeticsOf, arenaPalette } from '@/lib/game/cosmetics';
import { pathFromNotification } from '@/lib/push/handlers';
import { HOME_PATH, returnPath } from '@/lib/return-path';
import { makeTheme } from '@jeiger/ui-native';

jest.mock('@react-three/fiber/native', () => ({
  Canvas: () => null,
  useFrame: () => null,
  useThree: () => () => undefined,
}));
jest.mock('expo-haptics', () => ({
  selectionAsync: async () => undefined,
  impactAsync: async () => undefined,
  notificationAsync: async () => undefined,
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-audio', () => ({
  createAudioPlayer: () => ({
    play: () => undefined,
    seekTo: async () => undefined,
    remove: () => undefined,
  }),
  setAudioModeAsync: async () => undefined,
}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { HEX: 'hex' },
  digestStringAsync: async () => '0'.repeat(64),
  getRandomBytes: (count: number) => new Uint8Array(count),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() } }));

const mockApi = {
  event: jest.fn(),
  costShare: jest.fn(),
  participants: jest.fn(),
  myInvitation: jest.fn(),
  myProfile: jest.fn(),
};
jest.mock('@/lib/api/events', () => ({
  event: (...args: unknown[]) => mockApi.event(...args),
  costShare: (...args: unknown[]) => mockApi.costShare(...args),
  participants: (...args: unknown[]) => mockApi.participants(...args),
}));
jest.mock('@/lib/api/invitations', () => ({
  myInvitation: (...args: unknown[]) => mockApi.myInvitation(...args),
}));
jest.mock('@/lib/api/profile', () => ({ myProfile: () => mockApi.myProfile() }));

const SITE = 'https://jeiger.test';
const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const EVENT = '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10';

/* ---------------------------------------------------------- the Play link */

describe('the Play link', () => {
  const rendered = RPS_PLAY_DEEP_LINK_TEMPLATE.replace('{{gameId}}', GAME);

  it('is the contracts’ template, and routes through both surfaces', () => {
    expect(rendered).toBe(`/play/${GAME}`);
    expect(pathFromDeepLink(`${APP_SCHEME}://play/${GAME}`, SITE)).toBe(rendered);
    expect(pathFromDeepLink(`${SITE}/play/${GAME}`, SITE)).toBe(rendered);
  });

  it('routes from a push payload the way push.processor.ts sends it', () => {
    expect(pathFromNotification({ deepLink: `${APP_SCHEME}://play/${GAME}` })).toBe(rendered);
  });
});

describe('returnPath', () => {
  it('returns to a path of ours, and to the home screen for anything else', () => {
    expect(returnPath(`/play/${GAME}`)).toBe(`/play/${GAME}`);
    expect(returnPath([`/play/${GAME}`])).toBe(`/play/${GAME}`);
    expect(returnPath(undefined)).toBe(HOME_PATH);
    expect(returnPath('')).toBe(HOME_PATH);
    expect(returnPath('https://evil.example/play/x')).toBe(HOME_PATH);
    expect(returnPath('/../admin')).toBe(HOME_PATH);
  });
});

/* ---------------------------------------------------------- the scene */

const theme = makeTheme('dark');
const PHOBOS = {
  sku: 'phobos',
  kind: 'arena_theme',
  name: 'Phobos',
  assets: { floor: '#140b0b', grid: '#3d1f1f', accent: '#f59e0b' },
} as const;
const EMBER = { sku: 'ember', kind: 'skin', name: 'Ember', assets: { glow: '#ff3d5a' } } as const;
const { lookup } = arenaCosmeticsOf([PHOBOS, EMBER], null);
const palette = arenaPalette(lookup, { arena: 'default' }, theme);

describe('the scene’s pure parts', () => {
  const idle: HandPose = { kind: null, sealed: false, shown: false, lit: 'none' };

  it('shows a fist for nothing known, the pick only when it may be seen', () => {
    expect(shapeFor(idle)).toBe('fist');
    expect(shapeFor({ ...idle, kind: 'paper' })).toBe('paper');
    // Sealed and unshown: the pick stays behind the seal, even on this device.
    expect(shapeFor({ ...idle, kind: 'paper', sealed: true })).toBe('fist');
    expect(shapeFor({ ...idle, kind: 'paper', sealed: true, shown: true })).toBe('paper');
  });

  it('raises and lights the winner, lowers and dims the loser, from the pose alone', () => {
    expect(handTarget({ ...idle, lit: 'win' }).y).toBeGreaterThan(handTarget(idle).y);
    expect(handTarget({ ...idle, lit: 'loss' }).y).toBeLessThan(handTarget(idle).y);
    expect(handPaint({ ...idle, lit: 'win' }, palette).color).toBe(palette.glow);
    expect(handPaint({ ...idle, lit: 'win' }, palette, '#ff3d5a').color).toBe('#ff3d5a');
    expect(handPaint({ ...idle, lit: 'loss' }, palette).color).toBe(palette.dim);
    expect(handPaint(idle, palette).color).toBe(palette.hand);
  });

  it('draws the ring as the server’s fraction, full while waiting, danger in the last tenth', () => {
    const base: ScenePose = {
      me: idle,
      opponent: idle,
      ring: 0.5,
      urgent: false,
      mood: 'commit',
      skin: 'default',
      glow: { me: null, opponent: null },
    };
    expect(ringFor(base, palette)).toStrictEqual({
      arc: Math.PI,
      color: palette.glow,
      visible: true,
    });
    expect(ringFor({ ...base, ring: 0.05, urgent: true }, palette).color).toBe(palette.danger);
    expect(ringFor({ ...base, ring: null, mood: 'waiting' }, palette)).toMatchObject({
      color: palette.accent,
      visible: true,
    });
    expect(ringFor({ ...base, ring: null, mood: 'over' }, palette).visible).toBe(false);
  });

  it('draws the default arena and glow in theme tokens, and an unknown SKU as the default (P102c)', () => {
    const colours = Object.values(theme.colors);
    for (const skins of [
      { arena: 'default' },
      { arena: 'ultra_rare_2099', glow: { me: 'gone', opponent: null } },
    ]) {
      const p = arenaPalette(lookup, skins, theme);
      const { hands, ...flat } = p;
      for (const value of [...Object.values(flat), hands.me, hands.opponent]) {
        expect(colours).toContain(value);
      }
    }
  });

  it('paints an equipped arena and each seat’s skin in the catalogue’s colours (PRD §12 q1023)', () => {
    const p = arenaPalette(
      lookup,
      { arena: 'phobos', glow: { me: null, opponent: 'ember' } },
      theme,
    );
    expect(p).toMatchObject({ floor: '#140b0b', grid: '#3d1f1f', accent: '#f59e0b' });
    expect(p.glow).toBe(theme.colors.brand);
    expect(p.hands).toStrictEqual({ me: theme.colors.brand, opponent: '#ff3d5a' });
  });

  it('offers the four free emotes without a catalogue, the viewer’s own with one', () => {
    expect(arenaCosmeticsOf(null, null).emotes.map((e) => e.id)).toStrictEqual([
      'wave',
      'gg',
      'nice',
      'hurry',
    ]);
    const party = { sku: 'party', kind: 'emote', name: 'Party', assets: { glyph: '🎉' } } as const;
    const mine = arenaCosmeticsOf([party], ['party', 'wave', 'taunt_2099']);
    expect(mine.emotes.map((e) => e.id)).toStrictEqual(['party', 'wave']);
    expect(mine.lookup.emote('taunt_2099')).toBeUndefined();
  });
});

describe('describeScene', () => {
  const view: RpsViewState = {
    gameId: GAME,
    eventId: EVENT,
    eventTitle: 'Ramen',
    phase: 'commit',
    cycleNo: 2,
    bestOf: 3,
    closesAt: null,
    scores: { me: 1, opponent: 0 },
    myCommit: 'none',
    opponentConnected: true,
    opponentCommitted: false,
    me: { name: 'Ava' },
    opponent: { name: 'Ravi' },
    cycles: [],
    renderMode: '3d',
    skins: { arena: 'default' },
  };

  it('names the phase, the cycle and the score, in words', () => {
    expect(describeScene(view)).toBe('Cycle 2: pick your signal. You 1, Ravi 0.');
    expect(describeScene({ ...view, phase: 'waiting' })).toContain('Waiting for Ravi');
    expect(describeScene({ ...view, phase: 'match_result' })).toContain('Match over');
  });
});

/* ---------------------------------------------------------- feedback */

function board(muted: boolean) {
  const haptics: SoundCue[] = [];
  const plays: number[] = [];
  const removed: number[] = [];
  const feedback = createFeedback({
    haptic: async (cue) => {
      haptics.push(cue);
    },
    createPlayer: (asset): PlayerLike => ({
      play: () => plays.push(asset),
      seekTo: async () => undefined,
      remove: () => removed.push(asset),
    }),
    isMuted: () => muted,
  });
  return { feedback, haptics, plays, removed };
}

describe('createFeedback', () => {
  it('taps for every cue and plays the cue’s own asset unless muted', async () => {
    const live = board(false);
    live.feedback.cue('commit');
    live.feedback.cue('win');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(live.haptics).toStrictEqual(['commit', 'win']);
    expect(live.plays).toStrictEqual([SOUND_ASSETS.commit, SOUND_ASSETS.win]);

    const quiet = board(true);
    quiet.feedback.cue('loss');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(quiet.haptics).toStrictEqual(['loss']);
    expect(quiet.plays).toStrictEqual([]);
  });

  it('keeps one player per cue and removes them all on dispose', async () => {
    const live = board(false);
    live.feedback.cue('select');
    live.feedback.cue('select');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(live.plays).toHaveLength(2);
    live.feedback.dispose();
    expect(live.removed).toStrictEqual([SOUND_ASSETS.select]);
  });

  it('names an asset for every cue the board can play', () => {
    // Jest maps every asset require to one stub, so identity is not testable
    // here; `test/sounds.test.ts` proves the seven files are distinct bytes.
    expect(Object.keys(SOUND_ASSETS).toSorted()).toStrictEqual([
      'commit',
      'draw',
      'emote',
      'loss',
      'reveal',
      'select',
      'win',
    ]);
  });
});

/* ---------------------------------------------------------- presentation */

describe('presentationFor', () => {
  const game = {
    id: GAME,
    eventId: EVENT,
    state: 'InProgress',
    seat: 'challenger',
    bestOf: 3,
    myScore: 0,
    opponentScore: 0,
    rules: { renderMode: '3d', reminders: [10, 1], outageGraceMinutes: 60 },
  } as const;

  beforeEach(() => {
    for (const fn of Object.values(mockApi)) fn.mockReset();
  });

  it('composes the organizer’s side from the event, the cost share and the accepted participant', async () => {
    mockApi.myProfile.mockResolvedValue({ displayName: ' Ava ' });
    mockApi.event.mockResolvedValue({ title: 'Ramen' });
    mockApi.costShare.mockResolvedValue({ estimate: { effectiveMinor: 7_200, currency: 'USD' } });
    mockApi.participants.mockResolvedValue([
      { userId: null, name: 'Nobody', status: 'Invited' },
      { userId: 'u2', name: 'Riley', status: 'Accepted' },
    ]);
    expect(await presentationFor(game)).toStrictEqual({
      seat: 'challenger',
      me: { name: 'Ava' },
      opponent: { name: 'Riley' },
      eventTitle: 'Ramen',
      stake: { amount: 7_200, currency: 'USD' },
    });
    expect(mockApi.myInvitation).not.toHaveBeenCalled();
  });

  it('composes the invitee’s side from the invitation, and never reads the participant list', async () => {
    mockApi.myProfile.mockResolvedValue({ displayName: null });
    mockApi.myInvitation.mockResolvedValue({
      organizerName: 'Ava',
      title: null,
      estimate: { effectiveMinor: 0, currency: 'USD' },
    });
    expect(await presentationFor({ ...game, seat: 'challengee' })).toStrictEqual({
      seat: 'challengee',
      me: { name: 'You' },
      opponent: { name: 'Ava' },
      eventTitle: 'Your date',
    });
    expect(mockApi.participants).not.toHaveBeenCalled();
  });

  it('degrades every failed read to a placeholder rather than a broken arena', async () => {
    mockApi.myProfile.mockRejectedValue(new Error('offline'));
    mockApi.event.mockRejectedValue(new Error('offline'));
    mockApi.costShare.mockRejectedValue(new Error('offline'));
    mockApi.participants.mockRejectedValue(new Error('offline'));
    expect(await presentationFor(game)).toStrictEqual({
      seat: 'challenger',
      me: { name: 'You' },
      opponent: { name: 'Player' },
      eventTitle: 'Your date',
    });
  });

  it('stakeOf leaves a zero or missing estimate off the arena', () => {
    expect(stakeOf(undefined)).toStrictEqual({});
    expect(stakeOf({ effectiveMinor: 0, currency: 'USD' })).toStrictEqual({});
    expect(stakeOf({ effectiveMinor: 1, currency: 'JPY' })).toStrictEqual({
      stake: { amount: 1, currency: 'JPY' },
    });
  });
});
