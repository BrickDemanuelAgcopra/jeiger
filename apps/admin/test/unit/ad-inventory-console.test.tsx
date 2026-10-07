/**
 * Syndication and email inventory — the actions and controls (TASK-106n ·
 * `MON-3`): what each action sends and where it lands, a refusal named in a
 * sentence before any request, a draft network's adapter sent only while the
 * form draws it, a reject without its note refused, and Activate missing
 * (with the reason) for a network whose adapter is not installed.
 */

import { render, screen } from '@testing-library/react';
import type { AdNetwork } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => undefined,
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/ad-inventory.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { NetworkControls } = await import('@/components/ad-inventory/forms');

const NETWORK_ID = '22222222-2222-4222-8222-222222222222';
const SLOT_ID = '33333333-3333-4333-8333-333333333333';
const BOOKING_ID = '44444444-4444-4444-8444-444444444444';
const SYNDICATION = '/advertising/placements/syndication';
const EMAIL = '/advertising/placements/email';

const DRAFT: AdNetwork = {
  id: NETWORK_ID,
  key: 'partner_net',
  name: 'Partner Net',
  adapter: 'partner_net_v1',
  status: 'draft',
  adapterRegistered: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  activatedAt: null,
  retiredAt: null,
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
  revalidatePath.mockClear();
});

describe('networks', () => {
  it('adds a draft on permission.ad.manage and lands on its outcome', async () => {
    await expect(
      actions.createNetworkAction(
        undefined,
        form({ key: 'partner_net', name: ' Partner Net ', adapter: 'partner_net_v1' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${SYNDICATION}?done=network_added`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.ad.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/ads/networks',
        body: { key: 'partner_net', name: 'Partner Net', adapter: 'partner_net_v1' },
      }),
    );
  });

  it('names a bad key in a sentence and sends nothing', async () => {
    const result = await actions.createNetworkAction(
      undefined,
      form({ key: 'Partner Net', name: 'P', adapter: 'x' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.map((error) => [error.path, error.message])).toEqual([
      ['key', 'Lower-case letters, digits and _, 2 to 40, a letter first.'],
      ['adapter', 'The adapter’s key: lower-case letters, digits and _, a letter first.'],
    ]);
  });

  it('sends the adapter only when the form drew its box', async () => {
    await expect(
      actions.updateNetworkAction(undefined, form({ networkId: NETWORK_ID, name: 'Renamed' })),
    ).rejects.toThrow(`NEXT_REDIRECT ${SYNDICATION}?done=network_saved`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'PUT', body: { name: 'Renamed' } }),
    );
    await expect(
      actions.updateNetworkAction(
        undefined,
        form({ networkId: NETWORK_ID, name: 'Renamed', adapter: 'other_net' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { name: 'Renamed', adapter: 'other_net' } }),
    );
  });

  it('shows no_adapter as the API words it', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'No adapter "partner_net_v1" is installed, so this network cannot run campaigns.',
        fieldErrors: [],
        details: { reason: 'no_adapter' },
      }),
    );
    const result = await actions.moveNetworkAction(
      undefined,
      form({ networkId: NETWORK_ID, move: 'activate' }),
    );
    expect(result).toMatchObject({
      ok: false,
      message: 'No adapter "partner_net_v1" is installed, so this network cannot run campaigns.',
    });
  });

  it('draws no Activate for an adapter not installed, and says why', () => {
    render(<NetworkControls network={DRAFT} csrfField={null} />);
    expect(screen.queryByRole('button', { name: 'Activate Partner Net' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retire Partner Net' })).toBeTruthy();
    expect(
      screen.getByText(/Activate appears once the adapter “partner_net_v1” is installed/u),
    ).toBeTruthy();
    expect(screen.getByLabelText('Adapter')).toBeTruthy();
  });

  it('draws Activate once installed, and no adapter box for an active network', () => {
    const view = render(
      <NetworkControls network={{ ...DRAFT, adapterRegistered: true }} csrfField={null} />,
    );
    expect(screen.getByRole('button', { name: 'Activate Partner Net' })).toBeTruthy();
    view.unmount();
    render(
      <NetworkControls
        network={{ ...DRAFT, status: 'active', adapterRegistered: true }}
        csrfField={null}
      />,
    );
    expect(screen.queryByLabelText('Adapter')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Activate Partner Net' })).toBeNull();
  });
});

describe('slots', () => {
  it('closes a slot by writing its status', async () => {
    await expect(
      actions.moveSlotAction(undefined, form({ slotId: SLOT_ID, move: 'close' })),
    ).rejects.toThrow(`NEXT_REDIRECT ${EMAIL}?done=slot_closed`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/admin/ads/email/slots/${SLOT_ID}`,
        body: { status: 'closed' },
      }),
    );
  });

  it('refuses a move the page does not offer', async () => {
    const result = await actions.moveSlotAction(
      undefined,
      form({ slotId: SLOT_ID, move: 'draft' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('bookings', () => {
  it('approves with no note', async () => {
    await expect(
      actions.decideBookingAction(undefined, form({ bookingId: BOOKING_ID, decision: 'approve' })),
    ).rejects.toThrow(`NEXT_REDIRECT ${EMAIL}?done=approved`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/ads/email/bookings/${BOOKING_ID}/approve`,
        body: {},
      }),
    );
  });

  it('refuses a rejection without its note before any request', async () => {
    const result = await actions.decideBookingAction(
      undefined,
      form({ bookingId: BOOKING_ID, decision: 'reject', note: '  ' }),
    );
    expect(result).toMatchObject({
      ok: false,
      message: 'To reject a booking, write the note the business reads.',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('rejects with the note', async () => {
    await expect(
      actions.decideBookingAction(
        undefined,
        form({ bookingId: BOOKING_ID, decision: 'reject', note: 'Names a competitor.' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${EMAIL}?done=rejected`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ body: { note: 'Names a competitor.' } }),
    );
  });
});
