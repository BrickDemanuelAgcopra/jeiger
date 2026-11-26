/**
 * TASK-246a · `TRN-6` (q1384): the organizer console's shared-floor editor.
 *
 * - The boxes are read with the contracts' `TournamentCourtGroupsSchema`: an
 *   empty box is no group, a box of one court or a court twice is named by its
 *   position on screen.
 * - The editor opens on the stored groups, Add and Remove change the boxes, and
 *   Save posts every box in order with the tournament; a refusal keeps the text
 *   and names the wrong box; both languages word it.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { CSRF_FIELD } from '@/lib/csrf-field';
import {
  COURT_GROUP_FIELD,
  courtGroupsFromBoxes,
  courtGroupText,
  courtLabelsOf,
} from '@/lib/tournament-court-groups';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { saveCourtGroups } = vi.hoisted(() => ({ saveCourtGroups: vi.fn() }));
vi.mock('@/actions/tournament.actions', () => ({ saveCourtGroups }));

const { CourtGroupsEditor } = await import('@/components/tournaments/court-groups-editor');

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000010';

afterEach(() => {
  cleanup();
  saveCourtGroups.mockReset();
  router.refresh.mockReset();
});

function editor(groups: string[][], locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      <CourtGroupsEditor csrf="csrf-token" tournamentId={TOURNAMENT} groups={groups} />
    </NextIntlClientProvider>,
  );
}

describe('court groups as boxes', () => {
  it('splits a box on commas and drops blanks', () => {
    expect(courtLabelsOf(' Court 1 ,, Court 2 , ')).toEqual(['Court 1', 'Court 2']);
    expect(courtGroupText(['Court 1', 'Court 2'])).toBe('Court 1, Court 2');
  });

  it('reads the boxes into groups, an empty box being no group', () => {
    expect(courtGroupsFromBoxes(['Court 1, Court 2', '  ', 'A, B, C'])).toEqual({
      ok: true,
      groups: [
        ['Court 1', 'Court 2'],
        ['A', 'B', 'C'],
      ],
    });
    expect(courtGroupsFromBoxes([])).toEqual({ ok: true, groups: [] });
  });

  it('names the box of one court and the box naming a court twice, by position on screen', () => {
    expect(courtGroupsFromBoxes(['', 'Court 1', 'A, B'])).toEqual({
      ok: false,
      paths: [`${COURT_GROUP_FIELD}.1`],
    });
    expect(courtGroupsFromBoxes(['A, B', 'Court 1, court 1'])).toEqual({
      ok: false,
      paths: [`${COURT_GROUP_FIELD}.1`],
    });
    expect(courtGroupsFromBoxes([`A, ${'x'.repeat(61)}`])).toEqual({
      ok: false,
      paths: [`${COURT_GROUP_FIELD}.0`],
    });
  });
});

describe('<CourtGroupsEditor>', () => {
  it('opens on the stored groups, adds and removes boxes, and saves every box in order', async () => {
    saveCourtGroups.mockResolvedValue({ ok: true, data: null });
    editor([['Court 1', 'Court 2']]);
    const form = screen.getByRole('form', { name: 'Shared floors' });
    expect((within(form).getByLabelText('Floor 1') as HTMLInputElement).value).toBe(
      'Court 1, Court 2',
    );

    fireEvent.click(within(form).getByRole('button', { name: 'Add a floor' }));
    fireEvent.change(within(form).getByLabelText('Floor 2'), {
      target: { value: 'Court 3, Court 4' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Add a floor' }));
    fireEvent.change(within(form).getByLabelText('Floor 3'), {
      target: { value: 'Court 5, Court 6' },
    });
    // Removing the first floor keeps the others' text (rows keyed on an id, not the index).
    fireEvent.click(within(form).getByRole('button', { name: 'Remove floor 1' }));
    expect((within(form).getByLabelText('Floor 1') as HTMLInputElement).value).toBe(
      'Court 3, Court 4',
    );
    expect((within(form).getByLabelText('Floor 2') as HTMLInputElement).value).toBe(
      'Court 5, Court 6',
    );

    fireEvent.click(within(form).getByRole('button', { name: 'Save shared floors' }));
    await waitFor(() => expect(saveCourtGroups).toHaveBeenCalledTimes(1));
    const sent = saveCourtGroups.mock.calls[0]?.[1] as FormData;
    expect(sent.getAll(COURT_GROUP_FIELD)).toEqual(['Court 3, Court 4', 'Court 5, Court 6']);
    expect(sent.get('tournamentId')).toBe(TOURNAMENT);
    expect(sent.get(CSRF_FIELD)).toBe('csrf-token');
    expect(await screen.findByText('Shared floors saved.')).toBeTruthy();
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it('opens with one empty box when nothing is stored', () => {
    editor([]);
    const form = screen.getByRole('form', { name: 'Shared floors' });
    expect((within(form).getByLabelText('Floor 1') as HTMLInputElement).value).toBe('');
    expect(within(form).queryByLabelText('Floor 2')).toBeNull();
  });

  it('keeps the text on a refusal and names the wrong box', async () => {
    saveCourtGroups.mockResolvedValue({
      ok: false,
      message: 'List at least two different courts, separated by commas.',
      fieldErrors: [
        {
          path: `${COURT_GROUP_FIELD}.0`,
          code: 'invalid',
          message: 'List at least two different courts, separated by commas.',
        },
      ],
      code: 'validation_failed',
    });
    editor([]);
    const form = screen.getByRole('form', { name: 'Shared floors' });
    const box = within(form).getByLabelText('Floor 1') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'Court 1' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save shared floors' }));
    await waitFor(() => expect(saveCourtGroups).toHaveBeenCalledTimes(1));
    expect(
      await within(form).findByText(
        'List at least two different courts, separated by commas, each up to 60 characters.',
      ),
    ).toBeTruthy();
    expect(box.value).toBe('Court 1');
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('words the editor in Spanish', () => {
    editor([['Pista 1', 'Pista 2']], 'es');
    const form = screen.getByRole('form', { name: 'Pistas que comparten suelo' });
    expect(within(form).getByLabelText('Suelo 1')).toBeTruthy();
    expect(
      within(form).getByRole('button', { name: 'Guardar los suelos compartidos' }),
    ).toBeTruthy();
  });
});
