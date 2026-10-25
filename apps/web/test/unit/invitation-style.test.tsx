/**
 * The Invitation Style on the web (TASK-172 · `EVT-15`; PRD §12 q1272).
 *
 * - The frame draws the resolved colours as CSS variables, the **computed**
 *   text colour, the template's artwork or an uploaded poster (the animated
 *   one only for people who have not asked for less motion), and an effect
 *   layer marked decorative.
 * - The editor previews a template the moment it is picked, says nothing
 *   about a text colour (it is computed), locks the custom hue and poster
 *   behind the plan, and posts exactly what the API takes.
 * - The action refuses "a preset and a hue" before calling anything.
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventInvitationStyle, InvitationTemplate } from '@jeiger/contracts';

import en from '../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/actions/style.actions', () => ({
  saveInvitationStyle: vi.fn(async () => ({ ok: true, data: null })),
}));

const { InvitationStyleFrame } = await import('@/components/events/style/invitation-style-frame');
const { InvitationStyleForm } = await import('@/components/events/style/invitation-style-form');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const BIRTHDAY: InvitationTemplate = {
  id: '6c1f2a3b-4d5e-4f60-8a1b-2c3d4e5f6a7b',
  occasion: 'birthday',
  moods: ['festive', 'playful'],
  art: 'balloons',
  palette: 'blush',
  font: 'friendly',
  effect: 'confetti',
};
const DINNER: InvitationTemplate = {
  id: '7d2e3f4a-5b6c-4d7e-9f80-1a2b3c4d5e6f',
  occasion: 'dinner',
  moods: ['elegant', 'cozy'],
  art: 'candles',
  palette: 'midnight',
  font: 'classic',
  effect: 'sparkles',
};

function intl(ui: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      {ui}
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('the frame', () => {
  it('draws the colours as variables, the computed text colour and the artwork', () => {
    intl(
      <InvitationStyleFrame
        look={{
          poster: { kind: 'art', art: 'candles' },
          background: '#1e1b4b',
          accent: '#a5b4fc',
          foreground: '#ffffff',
          font: 'classic',
          effect: 'sparkles',
        }}
        posterLabel="Poster"
      >
        <h1>Supper club</h1>
      </InvitationStyleFrame>,
    );
    const frame = screen.getByTestId('invitation-style');
    expect(frame.style.getPropertyValue('--invite-bg')).toBe('#1e1b4b');
    expect(frame.style.getPropertyValue('--invite-fg')).toBe('#ffffff');
    expect(frame.style.getPropertyValue('--invite-font')).toBe('var(--font-playfair)');
    expect(frame.dataset['effect']).toBe('sparkles');
    expect(frame.querySelector('svg[data-art="candles"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(frame.querySelector('.invite-effect')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Supper club' })).toBeTruthy();
  });

  it('offers the animated poster only to people who have not asked for less motion', () => {
    intl(
      <InvitationStyleFrame
        look={{
          poster: {
            kind: 'media',
            mediaId: EVENT,
            url: 'https://cdn.example.test/p/medium.webp',
            animatedUrl: 'https://cdn.example.test/p/animated.webp',
          },
          background: '#ffffff',
          accent: '#000000',
          foreground: '#000000',
          font: 'modern',
          effect: 'none',
        }}
        posterLabel="Poster for Supper club"
      >
        <h1>Supper club</h1>
      </InvitationStyleFrame>,
    );
    const poster = screen.getByTestId('invitation-poster');
    const source = poster.querySelector('source');
    expect(source?.getAttribute('srcset')).toBe('https://cdn.example.test/p/animated.webp');
    expect(source?.getAttribute('media')).toBe('(prefers-reduced-motion: no-preference)');
    expect(screen.getByAltText('Poster for Supper club').getAttribute('src')).toBe(
      'https://cdn.example.test/p/medium.webp',
    );
    // No effect layer at all when the effect is none.
    expect(screen.getByTestId('invitation-style').querySelector('.invite-effect')).toBeNull();
  });
});

describe('the editor', () => {
  const closedCustom: EventInvitationStyle = { open: true, custom: false, style: null };

  function drawEditor(current: EventInvitationStyle = closedCustom) {
    return intl(
      <InvitationStyleForm
        csrf="csrf-token"
        eventId={EVENT}
        title="Supper club"
        current={current}
        templates={[BIRTHDAY, DINNER]}
      />,
    );
  }

  beforeEach(() => {
    vi.stubGlobal('crypto', {
      ...crypto,
      randomUUID: () => 'f0e1d2c3-b4a5-4968-8776-655443322110',
    });
  });

  it('previews a template the moment it is picked, and posts what the API takes', () => {
    drawEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Dinner' }));
    const preview = screen.getByTestId('invitation-style');
    expect(preview.style.getPropertyValue('--invite-bg')).toBe('#1e1b4b');
    expect(preview.style.getPropertyValue('--invite-fg')).toBe('#ffffff');
    expect(preview.querySelector('svg[data-art="candles"]')).not.toBeNull();

    const form = screen.getByRole('form', { name: 'Invitation Style' }) as HTMLFormElement;
    const data = new FormData(form);
    expect(
      Object.fromEntries(
        ['templateId', 'palette', 'customHue', 'font', 'effect', 'posterMediaId'].map((k) => [
          k,
          data.get(k),
        ]),
      ),
    ).toEqual({
      templateId: DINNER.id,
      palette: 'midnight',
      customHue: '',
      font: 'classic',
      effect: 'sparkles',
      posterMediaId: '',
    });
  });

  it('narrows the library by occasion and by mood', () => {
    drawEditor();
    fireEvent.change(screen.getByLabelText('Mood'), { target: { value: 'playful' } });
    const gallery = screen.getByRole('list', { name: 'Start from a template' });
    expect(within(gallery).getAllByRole('listitem')).toHaveLength(1);
    expect(within(gallery).getByRole('button', { name: 'Birthday' })).toBeTruthy();
  });

  it('never offers a text colour, and locks the custom hue and poster without the plan', () => {
    drawEditor();
    expect(screen.queryByLabelText(/text colou?r/iu)).toBeNull();
    expect((screen.getByLabelText('Custom colour') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Upload a poster') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('A custom colour or poster isn’t included in your plan.')).toBeTruthy();
  });

  it('opens the custom hue with the plan, and a hue replaces the preset', () => {
    drawEditor({ open: true, custom: true, style: null });
    const hue = screen.getByLabelText('Custom colour') as HTMLInputElement;
    expect(hue.disabled).toBe(false);
    fireEvent.change(hue, { target: { value: '120' } });
    const data = new FormData(
      screen.getByRole('form', { name: 'Invitation Style' }) as HTMLFormElement,
    );
    expect(data.get('palette')).toBe('');
    expect(data.get('customHue')).toBe('120');
  });
});
