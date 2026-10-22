/**
 * TASK-135 · `EVT-5` — the Theme box searches as it is typed.
 *
 * On prod the owner typed into the box and nothing came back: only the Search
 * button or Enter asked (no `GET /products/search` in the session). From two
 * characters a search now runs after a short pause, and an answer to an older
 * query never overwrites the one for what is in the box.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({ setEventThemes: vi.fn() }));

const { ThemePicker } = await import('@/components/events/theme-picker');

function product(id: string, name: string) {
  return {
    id,
    name,
    businessName: 'Corner Bakery',
    priceMinor: 250,
    currency: 'USD',
  };
}

const ok = (items: unknown[]) => new Response(JSON.stringify({ items }), { status: 200 });

function draw(): HTMLElement {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ThemePicker
        csrf="x"
        eventId="5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11"
        theme={[]}
        max={10}
        locale="en"
        locked={false}
      />
    </NextIntlClientProvider>,
  );
  return screen.getByLabelText(messages.events.theme.searchLabel);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the Theme box (TASK-135)', () => {
  it('searches once typing pauses, from two characters, without pressing Search', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => ok([product('a', 'Coffee beans')]));
    vi.stubGlobal('fetch', fetch);
    const box = draw();

    fireEvent.change(box, { target: { value: 'c' } });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: 'co' } });
    fireEvent.change(box, { target: { value: 'cof' } });
    await act(async () => vi.advanceTimersByTimeAsync(299));
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0]?.[0])).toContain('q=cof');
    expect(screen.getByText('Coffee beans')).toBeTruthy();
  });

  it('drops an older answer that arrives after a newer one', async () => {
    let releaseOld: (response: Response) => void = () => undefined;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (releaseOld = resolve)))
      .mockImplementationOnce(async () => ok([product('b', 'Croissant')]));
    vi.stubGlobal('fetch', fetch);
    const box = draw();

    fireEvent.change(box, { target: { value: 'co' } });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    fireEvent.change(box, { target: { value: 'cro' } });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText('Croissant')).toBeTruthy();

    await act(async () => releaseOld(ok([product('a', 'Coffee beans')])));
    expect(screen.queryByText('Coffee beans')).toBeNull();
    expect(screen.getByText('Croissant')).toBeTruthy();
  });

  it('clears the results, and drops a late answer, once the box drops below two characters', async () => {
    let releaseLate: (response: Response) => void = () => undefined;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => ok([product('a', 'Coffee beans')]))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (releaseLate = resolve)));
    vi.stubGlobal('fetch', fetch);
    const box = draw();

    fireEvent.change(box, { target: { value: 'co' } });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText('Coffee beans')).toBeTruthy();

    fireEvent.change(box, { target: { value: 'cro' } });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    fireEvent.change(box, { target: { value: 'c' } });
    expect(screen.queryByText('Coffee beans')).toBeNull();

    await act(async () => releaseLate(ok([product('b', 'Croissant')])));
    expect(screen.queryByText('Croissant')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('still searches on Enter for a single character', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => ok([]));
    vi.stubGlobal('fetch', fetch);
    const box = draw();
    fireEvent.change(box, { target: { value: 'x' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
});
