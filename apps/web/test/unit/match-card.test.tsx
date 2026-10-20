/**
 * `<MatchCard>`'s avatar (TASK-117l · feature map §15, matching).
 *
 * The card draws the kit's `Avatar`: the photo, else initials, and the verified
 * ring. A photo the server marked sensitive is **never handed to it** — an
 * avatar has no room for the cover's reveal and report, so it drops the picture
 * rather than drawing it unasked (q633), and the initials stand in.
 *
 * `Avatar` is replaced by a stand-in that writes down the props it was given:
 * jsdom never loads an image, so the real one (Radix) never renders an `<img>`
 * and a test of the DOM would pass whatever URL the card handed it. Initials
 * and the ring are the kit's own tests'.
 */

import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { DatingMatch } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import type { PersonCard } from '@/lib/dating-view';

vi.mock('@/actions/dating.actions', () => ({
  extendMatch: vi.fn(),
  rematch: vi.fn(),
  unmatch: vi.fn(),
  askToVerify: vi.fn(),
  suggestDate: vi.fn(),
}));

vi.mock('@jeiger/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@jeiger/ui')>()),
  Avatar: (props: { name: string; src?: string; verified?: boolean; size?: string }) => (
    <span
      data-testid="avatar"
      data-name={props.name}
      data-src={props.src ?? ''}
      data-verified={String(props.verified ?? false)}
      data-size={props.size ?? ''}
    />
  ),
}));

const { MatchCard } = await import('@/components/dating/match-card');

const MATCH: DatingMatch = {
  id: '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11',
  otherUserId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
  status: 'active',
  conversationId: null,
  firstMove: { mover: 'either', bypass: false, madeAt: null },
  expiresAt: '2026-10-21T12:00:00.000Z',
  pausedAt: null,
  extend: { count: 0, limit: 1, hours: 24, allowed: true },
  rematch: { count: 0, allowed: false },
  chat: { writable: true, lock: null },
  counterpartAway: null,
  origin: 'mutual_like',
  originEventId: null,
  createdAt: '2026-10-20T11:00:00.000Z',
};

const PHOTO = {
  mediaId: '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
  url: 'https://cdn.test/ava-640.webp',
  srcSet: 'https://cdn.test/ava-640.webp 640w',
  previewUrl: 'https://cdn.test/ava-64.webp',
};

function person(photo: PersonCard['photo'], verified = false): PersonCard {
  return {
    userId: MATCH.otherUserId,
    name: 'Ava Reyes',
    bio: null,
    badges: [],
    verified,
    photo,
    distanceKm: null,
    relaxed: false,
    openingMoves: [],
  };
}

function avatarOf(who: PersonCard | null): HTMLElement {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <MatchCard
        match={MATCH}
        person={who}
        awayLabel={null}
        reportReasons={[]}
        csrf="csrf"
        now="2026-10-20T12:00:00.000Z"
        suggestable={false}
      />
    </NextIntlClientProvider>,
  );
  // This render's own avatar: one test renders twice.
  const avatar = container.querySelector<HTMLElement>('[data-testid="avatar"]');
  if (avatar === null) throw new Error('no avatar drawn');
  return avatar;
}

describe('MatchCard — the kit’s avatar', () => {
  it('hands the avatar the photo, the name and the verified ring', () => {
    const avatar = avatarOf(person({ ...PHOTO, sensitive: false }, true));
    expect(avatar).toHaveAttribute('data-src', PHOTO.url);
    expect(avatar).toHaveAttribute('data-name', 'Ava Reyes');
    expect(avatar).toHaveAttribute('data-verified', 'true');
    expect(avatar).toHaveAttribute('data-size', 'lg');
  });

  it('never hands it a photo the server marked sensitive, nor its preview — initials stand in', () => {
    const avatar = avatarOf(person({ ...PHOTO, sensitive: true }));
    expect(avatar).toHaveAttribute('data-src', '');
    expect(document.body.innerHTML).not.toContain(PHOTO.url);
    expect(document.body.innerHTML).not.toContain(PHOTO.previewUrl);
  });

  it('still draws an avatar for somebody with no photo, or whose profile did not resolve', () => {
    expect(avatarOf(person(null))).toHaveAttribute('data-src', '');
    const unresolved = avatarOf(null);
    expect(unresolved).toHaveAttribute('data-name', messages.dating.matches.someone);
    expect(unresolved).toHaveAttribute('data-verified', 'false');
  });
});
