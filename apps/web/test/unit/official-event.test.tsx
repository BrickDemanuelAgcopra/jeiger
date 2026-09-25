/**
 * An official event on the consumer surface (P88f · `SOC-4`; PRD §12 q703).
 *
 * Three things this app decided about the `community` kind, now that it is the
 * platform's own (P88c):
 *
 * - it is **labelled Official** wherever the kind is named;
 * - the organizer controls a Community Manager sees on it offer **no Publish
 *   and no Copy**, because `EventService` refuses the kind through every
 *   consumer door — the staff console publishes it;
 * - the create page does not offer it (nor `template`, which no event row may
 *   be), because a plan granting either key offered a choice every submit of
 *   which was refused.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONSUMER_CREATABLE_EVENT_TYPES,
  CREATABLE_EVENT_TYPES,
  OFFICIAL_EVENT_TYPE,
} from '@jeiger/contracts';

import messages from '../../messages/en.json';
import es from '../../messages/es.json';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/event.actions', () => ({
  cancelEvent: vi.fn(),
  copyEvent: vi.fn(),
  deleteDraft: vi.fn(),
  publishEvent: vi.fn(),
  sendInvitations: vi.fn(),
}));

const { OrganizerActions } = await import('@/components/events/organizer-actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

afterEach(cleanup);

function draw(type: 'community' | 'standard'): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <OrganizerActions csrf="token" eventId={EVENT} type={type} status="draft" />
    </NextIntlClientProvider>,
  );
}

describe('an official event', () => {
  it('is labelled Official in both locales', () => {
    expect(messages.events.new.type.community).toBe('Official event');
    expect(es.events.new.type.community).toBe('Evento oficial');
    expect(messages.events.page.officialHost).toBe('Run by JEIGER Community');
  });

  it('offers its editors no Publish and no Copy, and says where those happen', () => {
    draw('community');
    expect(screen.queryByTestId('publish-event')).toBeNull();
    expect(screen.queryByRole('button', { name: messages.events.organizer.copy })).toBeNull();
    expect(screen.getByTestId('official-event-note').textContent).toBe(
      messages.events.organizer.officialNote,
    );
    // Deleting a draft stays: `EventService.delete` admits any editor.
    expect(screen.getByRole('button', { name: messages.events.organizer.delete })).toBeTruthy();
  });

  it('leaves every other kind’s controls as they were', () => {
    draw('standard');
    expect(screen.getByTestId('publish-event')).toBeTruthy();
    expect(screen.getByRole('button', { name: messages.events.organizer.copy })).toBeTruthy();
    expect(screen.queryByTestId('official-event-note')).toBeNull();
  });

  it('is not a kind the create page offers', () => {
    expect(CONSUMER_CREATABLE_EVENT_TYPES).not.toContain(OFFICIAL_EVENT_TYPE);
    expect([...CONSUMER_CREATABLE_EVENT_TYPES, OFFICIAL_EVENT_TYPE].toSorted()).toEqual(
      [...CREATABLE_EVENT_TYPES].toSorted(),
    );
    const page = readFileSync(
      join(process.cwd(), 'src', 'app', '(consumer)', 'events', 'new', 'page.tsx'),
      'utf8',
    );
    expect(page).toMatch(/const KINDS: readonly EventType\[\] = CONSUMER_CREATABLE_EVENT_TYPES;/u);
  });
});
