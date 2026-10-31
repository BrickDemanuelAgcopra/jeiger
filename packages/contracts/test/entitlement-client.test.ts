import { describe, expect, it, vi } from 'vitest';
import {
  createEntitlementClient,
  gateOutcome,
  hiddenBecause,
  parseDecision,
  type EntitlementFetch,
} from '../src/entitlement-client.js';
import { allow, deny, type Decision } from '../src/entitlement.js';
import type { FeatureKey } from '../src/feature-keys.js';

/**
 * A fetch that answers from a fixed decision map and records every URL it saw.
 *
 * The whole SDK is a pure function of the transport, so nothing here needs a
 * server, a port or a timer.
 */
function stubFetch(decisions: Partial<Record<FeatureKey, Decision>>) {
  const urls: string[] = [];
  const doFetch: EntitlementFetch = (url) => {
    urls.push(url);
    const asked = [...new URL(url, 'https://example.test').searchParams.getAll('keys')];
    const answered: Record<string, Decision> = {};
    for (const key of asked) {
      const decision = decisions[key as FeatureKey];
      if (decision !== undefined) answered[key] = decision;
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ decisions: answered }),
    });
  };
  return { doFetch, urls };
}

const OPTIONS = { baseUrl: 'https://api.jeiger.test/api/v1' };

/** A transport that never reaches the API. */
const OFFLINE: EntitlementFetch = () => Promise.reject(new Error('offline'));

/** A transport the caller is not authenticated against. */
const UNAUTHORISED: EntitlementFetch = () =>
  Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });

/** A transport whose body does not satisfy `CanResponseSchema`. */
const NONSENSE: EntitlementFetch = () =>
  Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ decisions: { 'gift.send': { allowed: 'yes' } } }),
  });

describe('gateOutcome', () => {
  it('allows an allow', () => {
    expect(gateOutcome(allow())).toBe('allow');
  });

  it('offers an upgrade for the two reasons a user can act on', () => {
    expect(gateOutcome(deny('plan', { upgradePath: 'premium' }))).toBe('upgrade');
    expect(gateOutcome(deny('quota', { resetsAt: '2026-09-14T00:00:00Z' }))).toBe('upgrade');
  });

  it('hides for the four reasons no user action changes', () => {
    for (const reason of ['flag', 'geo', 'mode', 'role'] as const) {
      expect(gateOutcome(deny(reason))).toBe('hide');
    }
  });
});

describe('hiddenBecause (TASK-200, q1254)', () => {
  it('names the reason for each of the four that hide', () => {
    for (const reason of ['flag', 'geo', 'mode', 'role'] as const) {
      expect(hiddenBecause(deny(reason))).toBe(reason);
    }
  });

  it('is undefined for an allow and for the two an upgrade reaches', () => {
    expect(hiddenBecause(allow())).toBeUndefined();
    expect(hiddenBecause(deny('plan', { upgradePath: 'premium' }))).toBeUndefined();
    expect(hiddenBecause(deny('quota', { resetsAt: '2026-09-14T00:00:00Z' }))).toBeUndefined();
  });
});

describe('createEntitlementClient', () => {
  it('asks the server and returns its decision', async () => {
    const upgrade = deny('plan', { upgradePath: 'plus' });
    const { doFetch, urls } = stubFetch({ 'event.create.date': upgrade });
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch });

    expect(await client.can('event.create.date')).toEqual(upgrade);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/api/v1/me/can?keys=event.create.date');
  });

  it('names the business it answers for on every request (ADR-176)', async () => {
    const { doFetch, urls } = stubFetch({});
    const client = createEntitlementClient({
      ...OPTIONS,
      fetch: doFetch,
      businessId: '0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f',
    });

    await client.can('reservations');
    expect(urls[0]).toContain(
      '/api/v1/me/can?keys=reservations&businessId=0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f',
    );
  });

  it('sends the group or network it was built for (ADR-177)', async () => {
    const id = '0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';
    const group = stubFetch({});
    await createEntitlementClient({ ...OPTIONS, fetch: group.doFetch, groupId: id }).can(
      'branding',
    );
    expect(group.urls[0]).toContain(`/api/v1/me/can?keys=branding&groupId=${id}`);

    const network = stubFetch({});
    await createEntitlementClient({ ...OPTIONS, fetch: network.doFetch, networkId: id }).can(
      'sponsors',
    );
    expect(network.urls[0]).toContain(`/api/v1/me/can?keys=sponsors&networkId=${id}`);
  });

  it('names no business when it was not given one', async () => {
    const { doFetch, urls } = stubFetch({});
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch });

    await client.can('reservations');
    expect(urls[0]).not.toContain('businessId');
  });

  it('trims a trailing slash from the base URL rather than doubling it', async () => {
    const { doFetch, urls } = stubFetch({});
    const client = createEntitlementClient({
      ...OPTIONS,
      baseUrl: 'https://api.jeiger.test/api/v1///',
      fetch: doFetch,
    });

    await client.can('gift.send');
    expect(urls[0]).toContain('https://api.jeiger.test/api/v1/me/can?');
  });

  it('batches everything asked for in one tick into a single request', async () => {
    const { doFetch, urls } = stubFetch({
      'gift.send': allow(),
      'rps.challenge': deny('flag'),
      'event.create.date': allow(),
    });
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch });

    const [gift, rps, date] = await Promise.all([
      client.can('gift.send'),
      client.can('rps.challenge'),
      client.can('event.create.date'),
    ]);

    expect(urls).toHaveLength(1);
    expect(gift.allowed).toBe(true);
    expect(rps).toEqual(deny('flag'));
    expect(date.allowed).toBe(true);
  });

  it('answers canAll in one request', async () => {
    const { doFetch, urls } = stubFetch({ 'gift.send': allow(), badges: deny('plan') });
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch });

    const decisions = await client.canAll(['gift.send', 'badges']);
    expect(urls).toHaveLength(1);
    expect(decisions['gift.send']?.allowed).toBe(true);
    expect(decisions.badges).toEqual(deny('plan'));
  });

  it('memoises within the TTL and asks again after it', async () => {
    let clock = 1_000;
    const { doFetch, urls } = stubFetch({ 'gift.send': allow() });
    const client = createEntitlementClient({
      ...OPTIONS,
      fetch: doFetch,
      ttlMs: 30_000,
      now: () => clock,
    });

    await client.can('gift.send');
    await client.can('gift.send');
    expect(urls).toHaveLength(1);

    clock += 30_001;
    await client.can('gift.send');
    expect(urls).toHaveLength(2);
  });

  it('serves a memoised key without a request even inside a mixed batch', async () => {
    const { doFetch, urls } = stubFetch({ 'gift.send': allow(), badges: allow() });
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch });

    await client.can('gift.send');
    expect(urls).toHaveLength(1);

    await client.canAll(['gift.send', 'badges']);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('keys=badges');
    expect(urls[1]).not.toContain('keys=gift.send');
  });

  it('invalidate() drops the memo, which is what a purchase calls', async () => {
    const { doFetch, urls } = stubFetch({ 'gift.send': allow() });
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch });

    await client.can('gift.send');
    client.invalidate();
    await client.can('gift.send');
    expect(urls).toHaveLength(2);
  });

  it('does not memoise when ttlMs is zero', async () => {
    const { doFetch, urls } = stubFetch({ 'gift.send': allow() });
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch, ttlMs: 0 });

    await client.can('gift.send');
    await client.can('gift.send');
    expect(urls).toHaveLength(2);
  });

  it('hides a control when the transport throws', async () => {
    const client = createEntitlementClient({ ...OPTIONS, fetch: OFFLINE });

    expect(await client.gate('event.create.date')).toBe('hide');
  });

  it('hides a control on a non-2xx response', async () => {
    const client = createEntitlementClient({ ...OPTIONS, fetch: UNAUTHORISED });

    expect(await client.can('gift.send')).toEqual(deny('flag'));
  });

  it('does not memoise a failure — one dropped request must not hide a control for 30s', async () => {
    let fail = true;
    const urls: string[] = [];
    const flaky: EntitlementFetch = (url) => {
      urls.push(url);
      if (fail) return Promise.reject(new Error('offline'));
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ decisions: { 'gift.send': allow() } }),
      });
    };
    const client = createEntitlementClient({ ...OPTIONS, fetch: flaky });

    expect((await client.can('gift.send')).allowed).toBe(false);
    fail = false;
    expect((await client.can('gift.send')).allowed).toBe(true);
    expect(urls).toHaveLength(2);
  });

  it('hides a control the server did not answer for', async () => {
    const { doFetch } = stubFetch({});
    const client = createEntitlementClient({ ...OPTIONS, fetch: doFetch });

    expect(await client.gate('dating.incognito')).toBe('hide');
  });

  it('refuses a response it cannot parse rather than trusting it', async () => {
    const client = createEntitlementClient({ ...OPTIONS, fetch: NONSENSE });

    expect((await client.can('gift.send')).allowed).toBe(false);
  });

  it('sends the caller-supplied headers, resolved at call time', async () => {
    const seen: (Record<string, string> | undefined)[] = [];
    const recording: EntitlementFetch = (_url, init) => {
      seen.push(init?.headers);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ decisions: {} }),
      });
    };
    const headers = vi.fn(() => ({ Authorization: 'Bearer t' }));
    const client = createEntitlementClient({ ...OPTIONS, fetch: recording, headers });

    await client.can('gift.send');
    expect(headers).toHaveBeenCalledTimes(1);
    expect(seen[0]).toMatchObject({ Authorization: 'Bearer t', Accept: 'application/json' });
  });

  it('splits a batch larger than the endpoint accepts', async () => {
    // `CanQuerySchema` caps a request at 50 keys, so 60 must become two.
    const keys = Array.from({ length: 60 }, (_, index) => `k${index}`) as unknown as FeatureKey[];
    const urls: string[] = [];
    const counting: EntitlementFetch = (url) => {
      urls.push(url);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ decisions: {} }),
      });
    };
    const client = createEntitlementClient({ ...OPTIONS, fetch: counting });

    await client.canAll(keys);
    expect(urls).toHaveLength(2);
    expect(urls[0]?.match(/keys=/gu)).toHaveLength(50);
    expect(urls[1]?.match(/keys=/gu)).toHaveLength(10);
  });
});

describe('parseDecision', () => {
  it('narrows a valid decision', () => {
    expect(parseDecision({ allowed: true })).toEqual({ allowed: true });
  });

  it('returns undefined rather than throwing on anything else', () => {
    expect(parseDecision({ allowed: false })).toBeUndefined();
    expect(parseDecision(null)).toBeUndefined();
  });
});
