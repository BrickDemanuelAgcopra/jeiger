/**
 * `useCan` and `<Gate>` — PDD §6's client half (`PLAN-2`).
 *
 * The two properties that matter, and neither is about rendering:
 *
 * 1. **It fails closed.** Before the first answer arrives, and when the request
 *    fails, a gated control is *hidden*. Starting optimistic would flash a
 *    control the user may not have and let them click it before the decision
 *    lands.
 * 2. **It splits `upgrade` from `hide` the way the SDK does.** `plan` and
 *    `quota` are denials a user can act on; `flag`, `geo`, `mode` and `role`
 *    are not, and a disabled button with no explanation advertises an
 *    unreleased feature or names a country restriction.
 */

import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Decision, FeatureKey } from '@jeiger/contracts';
import type { ReactNode } from 'react';

import { CanProvider } from '@/components/can/can-provider';
import { Gate } from '@/components/can/gate';

/** A provider whose SDK is driven by a stubbed `fetch`. */
function withProvider(children: ReactNode): React.JSX.Element {
  return <CanProvider>{children}</CanProvider>;
}

/** Stub `/api/v1/me/can` with a fixed decision map. */
function stubCan(decisions: Partial<Record<FeatureKey, Decision>>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ decisions }),
    })),
  );
}

const KEY = 'event.create.date' as FeatureKey;

describe('<Gate>', () => {
  it('renders the control when the capability is allowed', async () => {
    stubCan({ [KEY]: { allowed: true } as Decision });

    render(
      withProvider(
        <Gate feature={KEY}>
          <button type="button">Create a Date Event</button>
        </Gate>,
      ),
    );

    expect(await screen.findByRole('button', { name: 'Create a Date Event' })).toBeInTheDocument();
  });

  it('renders nothing before the first answer arrives', () => {
    // Never resolves, so the component stays pending.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );

    render(
      withProvider(
        <Gate feature={KEY}>
          <button type="button">Create a Date Event</button>
        </Gate>,
      ),
    );

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders the upgrade prompt for a plan denial', async () => {
    stubCan({ [KEY]: { allowed: false, reason: 'plan' } as Decision });

    render(
      withProvider(
        <Gate feature={KEY} upgrade={<a href="/upgrade">Upgrade</a>}>
          <button type="button">Create a Date Event</button>
        </Gate>,
      ),
    );

    expect(await screen.findByRole('link', { name: 'Upgrade' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders the upgrade prompt for a quota denial', async () => {
    stubCan({ [KEY]: { allowed: false, reason: 'quota' } as Decision });

    render(
      withProvider(
        <Gate feature={KEY} upgrade={<a href="/upgrade">Upgrade</a>}>
          <button type="button">Go</button>
        </Gate>,
      ),
    );

    expect(await screen.findByRole('link', { name: 'Upgrade' })).toBeInTheDocument();
  });

  it.each(['flag', 'geo', 'mode', 'role'])(
    'renders nothing at all for a %s denial, prompt or no prompt',
    async (reason) => {
      stubCan({ [KEY]: { allowed: false, reason } as Decision });

      const { container } = render(
        withProvider(
          <Gate feature={KEY} upgrade={<a href="/upgrade">Upgrade</a>}>
            <button type="button">Go</button>
          </Gate>,
        ),
      );

      await waitFor(() => {
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
      });
      // Not even the upgrade prompt: no action by this user changes the answer.
      expect(container.textContent).toBe('');
    },
  );

  it('hides the control when the endpoint cannot be reached', async () => {
    // The SDK's documented `UNREACHABLE` posture: fail in the direction where
    // a capability does not leak.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })),
    );

    render(
      withProvider(
        <Gate feature={KEY}>
          <button type="button">Go</button>
        </Gate>,
      ),
    );

    await waitFor(() => {
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
  });

  it('uses a server-resolved decision with no request at all', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    render(
      withProvider(
        <Gate feature={KEY} initial={{ allowed: true } as Decision}>
          <button type="button">Go</button>
        </Gate>,
      ),
    );

    // Correct on first paint, which is the pattern P29 and P30 copy.
    expect(screen.getByRole('button', { name: 'Go' })).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends the session cookie, because the token is HttpOnly', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ decisions: { [KEY]: { allowed: true } } }),
    }));
    vi.stubGlobal('fetch', fetchSpy);

    render(
      withProvider(
        <Gate feature={KEY}>
          <button type="button">Go</button>
        </Gate>,
      ),
    );

    await screen.findByRole('button', { name: 'Go' });

    const call = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    const [url, init] = call;
    // The BFF route, not the API directly — the browser cannot read the token.
    expect(url).toContain('/api/v1/me/can');
    expect(init.credentials).toBe('same-origin');
  });
});
