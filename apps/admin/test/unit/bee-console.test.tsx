/**
 * Dating ▸ Bee/Experiments' actions and editor (TASK-105d · `DATE-7`): the
 * questionnaire's writes ask `permission.catalog.edit` and the cohort's
 * `permission.flag.edit`; editing a **live** question sends back its kind and
 * every option — a language the editor has no box for included — which is
 * what the service's "keeps every option" check compares.
 */

import { render } from '@testing-library/react';
import type { BeeQuestion } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/bee.actions');
const { BeeQuestionForm } = await import('@/components/bee/question-form');

const ALICE = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const LIVE: BeeQuestion = {
  key: 'weekend',
  kind: 'multi',
  prompt: { en: 'Your weekend?', fr: 'Ton week-end ?' },
  options: [
    { key: 'outdoors', labels: { en: 'Outdoors', es: 'Al aire libre', fr: 'Dehors' } },
    { key: 'home', labels: { en: 'At home' } },
  ],
  required: false,
  position: 20,
  state: 'live',
  publishedAt: '2026-10-04T00:00:00.000Z',
  retiredAt: null,
  createdAt: '2026-10-04T00:00:00.000Z',
  updatedAt: '2026-10-04T00:00:00.000Z',
};

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({ members: [] });
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
});

describe('the questionnaire', () => {
  it('sends a live question back with its kind and every option, extra languages included', async () => {
    const { container } = render(<BeeQuestionForm question={LIVE} csrfField={null} />);
    const element = container.querySelector('form');
    if (element === null) throw new Error('no form');
    // The kind is fixed for a live question: no select can change it.
    expect(element.querySelector('select[name="kind"]')).toBeNull();

    const result = await actions.updateBeeQuestionAction(undefined, new FormData(element));
    expect(result).toEqual({ ok: true, data: { key: 'weekend' } });
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.catalog.edit');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: '/admin/dating/bee/questions/weekend',
        body: {
          kind: 'multi',
          prompt: LIVE.prompt,
          options: LIVE.options,
          required: false,
          position: 20,
        },
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('writes a scale draft with no options and opens it', async () => {
    await expect(
      actions.createBeeQuestionAction(
        undefined,
        form({
          key: 'energy',
          kind: 'scale',
          'prompt.en': 'Energy?',
          options: '',
          position: '5',
          required: 'on',
        }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT /dating/bee-experiments/questions/energy?done=created');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        body: {
          key: 'energy',
          kind: 'scale',
          prompt: { en: 'Energy?' },
          options: [],
          required: true,
          position: 5,
        },
      }),
    );
  });

  it('names a bad option by its line, before any request', async () => {
    const result = await actions.createBeeQuestionAction(
      undefined,
      form({
        key: 'pace',
        kind: 'single',
        'prompt.en': 'Pace?',
        options: 'slow | Slow\nFast | Fast',
        position: '0',
      }),
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.fieldErrors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'options', message: expect.stringMatching(/^Line 2/u) }),
      ]),
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('publishes and retires through the transition route, landing on the outcome', async () => {
    await expect(
      actions.transitionBeeQuestionAction(undefined, form({ key: 'weekend', action: 'retire' })),
    ).rejects.toThrow('NEXT_REDIRECT /dating/bee-experiments/questions/weekend?done=retired');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/admin/dating/bee/questions/weekend/status',
        body: { action: 'retire' },
      }),
    );
    const bogus = await actions.transitionBeeQuestionAction(
      undefined,
      form({ key: 'weekend', action: 'revive' }),
    );
    expect(bogus.ok).toBe(false);
  });

  it('deletes a draft and goes back to the list', async () => {
    await expect(actions.deleteBeeQuestionAction(undefined, form({ key: 'pace' }))).rejects.toThrow(
      'NEXT_REDIRECT /dating/bee-experiments/questions?done=deleted',
    );
  });
});

describe('the cohort', () => {
  it('invites pasted ids once each, as a flag write', async () => {
    apiFetch.mockResolvedValueOnce({ members: [{}, {}] });
    const result = await actions.inviteToBeeAction(
      undefined,
      form({ userIds: `${ALICE}\n${BEN}, ${ALICE}` }),
    );
    expect(result).toEqual({ ok: true, data: { members: 2 } });
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.flag.edit');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/dating/bee/cohort/members',
        body: { userIds: [ALICE, BEN] },
      }),
    );
  });

  it('refuses a non-id on its entry, before any request', async () => {
    const result = await actions.inviteToBeeAction(
      undefined,
      form({ userIds: `${ALICE} alice@example.com` }),
    );
    expect(!result.ok && result.fieldErrors[0]).toEqual(
      expect.objectContaining({ path: 'userIds', message: expect.stringMatching(/^Entry 2/u) }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sets countries upper-cased, empty meaning no restriction, and names a repeat', async () => {
    await actions.setBeeCountriesAction(undefined, form({ countries: 'us, gb' }));
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'PUT', body: { countries: ['US', 'GB'] } }),
    );
    await actions.setBeeCountriesAction(undefined, form({ countries: '' }));
    expect(apiFetch).toHaveBeenLastCalledWith(expect.objectContaining({ body: { countries: [] } }));
    const repeat = await actions.setBeeCountriesAction(undefined, form({ countries: 'US us' }));
    expect(!repeat.ok && repeat.fieldErrors[0]?.path).toBe('countries');
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('takes one person off the list by id', async () => {
    await actions.uninviteFromBeeAction(undefined, form({ userId: BEN }));
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        path: `/admin/dating/bee/cohort/members/${BEN}`,
      }),
    );
    const bad = await actions.uninviteFromBeeAction(undefined, form({ userId: '../flags' }));
    expect(bad.ok).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
