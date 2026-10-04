/**
 * System ▸ Experiments' actions and editor (TASK-105d · `FLAG-1`): what each
 * action sends and where it lands, that a refusal names its box before any
 * request, and — the round trip — that editing a **running** experiment sends
 * back its frozen arms and goal unchanged, which is what the service's
 * `frozen` check compares (a rebuilt share would be refused as a change).
 */

import { render } from '@testing-library/react';
import type { Experiment } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const actions = await import('@/actions/experiments.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { ExperimentForm } = await import('@/components/experiments/experiment-form');

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const RUNNING: Experiment = {
  key: 'layout_oct',
  surface: 'liked_you_layout',
  flag: 'liked_you',
  name: 'Layout, October',
  description: null,
  state: 'running',
  variants: [
    { key: 'grid', weightBps: 3333 },
    { key: 'list', weightBps: 6667 },
  ],
  control: 'grid',
  audience: { countries: ['US'] },
  trafficPct: 40,
  goal: 'match.created',
  winner: null,
  startedAt: '2026-10-01T00:00:00.000Z',
  endedAt: null,
  createdAt: '2026-09-30T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
});

const NEW_DRAFT = {
  key: 'layout_nov',
  surface: 'liked_you_layout',
  name: 'Layout, November',
  description: '',
  'weight.grid': '50',
  'weight.list': '50',
  audience: '',
  trafficPct: '100',
  goal: 'match.created',
};

describe('create', () => {
  it('posts the parsed draft and opens it', async () => {
    await expect(actions.createExperimentAction(undefined, form(NEW_DRAFT))).rejects.toThrow(
      'NEXT_REDIRECT /system/experiments/layout_nov?done=created',
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.flag.edit');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/experiments',
        body: {
          key: 'layout_nov',
          surface: 'liked_you_layout',
          name: 'Layout, November',
          description: null,
          variants: [
            { key: 'grid', weightBps: 5000 },
            { key: 'list', weightBps: 5000 },
          ],
          audience: {},
          trafficPct: 100,
          goal: 'match.created',
        },
      }),
    );
  });

  it('names the shares when they do not add up, before any request', async () => {
    const result = await actions.createExperimentAction(
      undefined,
      form({ ...NEW_DRAFT, 'weight.list': '40' }),
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.fieldErrors.map((error) => error.path)).toContain('variants');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('names a goal the surface cannot count, and an audience that is not JSON', async () => {
    const goal = await actions.createExperimentAction(
      undefined,
      form({ ...NEW_DRAFT, goal: 'event.sent' }),
    );
    expect(!goal.ok && goal.fieldErrors.map((error) => error.path)).toContain('goal');
    const audience = await actions.createExperimentAction(
      undefined,
      form({ ...NEW_DRAFT, audience: '{oops' }),
    );
    expect(!audience.ok && audience.fieldErrors.map((error) => error.path)).toEqual(['audience']);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('shows the API’s refusal, its listed paths landed on their controls', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'That is not an experiment this surface can run.',
        fieldErrors: [],
        details: { fieldErrors: [{ path: 'variants.0.key', message: 'Unknown variant.' }] },
      }),
    );
    const result = await actions.createExperimentAction(undefined, form(NEW_DRAFT));
    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        message: 'That is not an experiment this surface can run.',
        fieldErrors: [{ path: 'variants', code: 'invalid', message: 'Unknown variant.' }],
      }),
    );
    expect(redirect).not.toHaveBeenCalled();
  });

  it('does nothing past a refused guard', async () => {
    authorise.mockResolvedValueOnce({
      ok: false,
      message: 'no',
      fieldErrors: [],
      code: 'forbidden',
    });
    const result = await actions.createExperimentAction(undefined, form(NEW_DRAFT));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the editor round trip', () => {
  it('sends a running experiment’s frozen arms and goal back unchanged', async () => {
    const { container } = render(<ExperimentForm experiment={RUNNING} csrfField={null} />);
    const element = container.querySelector('form');
    if (element === null) throw new Error('no form');
    // The arms are drawn read-only: no share box can be typed into.
    expect(element.querySelectorAll('input[type="number"][name^="weight."]')).toHaveLength(0);

    const result = await actions.updateExperimentAction(undefined, new FormData(element));
    expect(result).toEqual({ ok: true, data: { key: 'layout_oct' } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: '/admin/experiments/layout_oct',
        body: {
          name: RUNNING.name,
          description: null,
          variants: RUNNING.variants,
          audience: RUNNING.audience,
          trafficPct: 40,
          goal: 'match.created',
        },
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('draws a new draft’s boxes for the surface and sends what they say', async () => {
    const { container } = render(<ExperimentForm csrfField={null} />);
    const element = container.querySelector('form');
    if (element === null) throw new Error('no form');
    const data = new FormData(element);
    data.set('key', 'bee_oct');
    data.set('name', 'Bee, October');
    await expect(actions.createExperimentAction(undefined, data)).rejects.toThrow('NEXT_REDIRECT');
    const sent = apiFetch.mock.calls[0]?.[0] as { body: { surface: string; variants: unknown } };
    expect(sent.body.surface).toBe('bee_pilot');
    expect(sent.body.variants).toEqual([
      { key: 'swipe', weightBps: 5000 },
      { key: 'bee', weightBps: 5000 },
    ]);
  });
});

describe('transitions and delete', () => {
  it('starts and lands on the outcome', async () => {
    await expect(
      actions.transitionExperimentAction(undefined, form({ key: 'layout_oct', action: 'start' })),
    ).rejects.toThrow('NEXT_REDIRECT /system/experiments/layout_oct?done=started');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/admin/experiments/layout_oct/status',
        body: { action: 'start' },
      }),
    );
  });

  it('concludes with a winner, or with none when the box is empty', async () => {
    await expect(
      actions.transitionExperimentAction(
        undefined,
        form({ key: 'layout_oct', action: 'conclude', winner: 'list' }),
      ),
    ).rejects.toThrow('?done=concluded');
    expect(apiFetch.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ body: { action: 'conclude', winner: 'list' } }),
    );
    await expect(
      actions.transitionExperimentAction(
        undefined,
        form({ key: 'layout_oct', action: 'conclude', winner: '' }),
      ),
    ).rejects.toThrow('?done=concluded');
    expect(apiFetch.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ body: { action: 'conclude' } }),
    );
  });

  it('refuses a winner on anything but conclude, and an action that does not exist', async () => {
    const winner = await actions.transitionExperimentAction(
      undefined,
      form({ key: 'layout_oct', action: 'pause', winner: 'list' }),
    );
    expect(winner.ok).toBe(false);
    const bogus = await actions.transitionExperimentAction(
      undefined,
      form({ key: 'layout_oct', action: 'restart' }),
    );
    expect(bogus.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('shows the service’s 409 as it words it', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'Another experiment already holds that surface.',
        fieldErrors: [],
      }),
    );
    const result = await actions.transitionExperimentAction(
      undefined,
      form({ key: 'layout_oct', action: 'start' }),
    );
    expect(!result.ok && result.message).toBe('Another experiment already holds that surface.');
  });

  it('deletes a draft and goes back to the list', async () => {
    await expect(
      actions.deleteExperimentAction(undefined, form({ key: 'layout_nov' })),
    ).rejects.toThrow('NEXT_REDIRECT /system/experiments?done=deleted');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'DELETE', path: '/admin/experiments/layout_nov' }),
    );
  });
});
