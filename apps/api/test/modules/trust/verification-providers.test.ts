/**
 * The ID provider seam and the Veriff webhook (P70 · `VER-1`; ADR-078), and
 * the location spoof intake (`GEO-3`, `TS-3`).
 *
 * Veriff's contract as its API reference states it: a session is
 * `POST {base}/v1/sessions` with `X-AUTH-CLIENT` and no signature; a decision
 * webhook carries `X-HMAC-SIGNATURE`, the lowercase hex HMAC-SHA256 of the raw
 * body under the shared secret. The adapter is exercised against a fake
 * `fetch`, and the signature against `node:crypto` computing it independently.
 */

import { createHmac } from 'node:crypto';

import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { LocationFixService } from '../../../src/modules/trust/location/location-fix.service.js';
import { VeriffWebhookController } from '../../../src/modules/trust/verification/veriff-webhook.controller.js';
import {
  IdProviderError,
  IdVerificationProviders,
  VeriffAdapter,
  VERIFF_DEFAULT_BASE_URL,
} from '../../../src/modules/trust/verification/providers/id-verification.js';
import {
  FaceCompareService,
  NoFaceCompare,
} from '../../../src/modules/trust/verification/providers/face-compare.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { InMemoryVerificationStore, USER } from './verification-support.js';

const SECRET = 'shared-secret-from-veriff';

function env(values: Record<string, string | undefined>) {
  return { optional: (key: string) => values[key] } as never;
}

function sign(body: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe('VeriffAdapter', () => {
  const configured = env({ VERIFF_API_KEY: 'api-key', VERIFF_SHARED_SECRET: SECRET });

  it('is unconfigured without both secrets, and the registry then offers nothing', () => {
    expect(new VeriffAdapter(env({ VERIFF_API_KEY: 'k' })).configured()).toBe(false);
    expect(new VeriffAdapter(env({ VERIFF_SHARED_SECRET: SECRET })).configured()).toBe(false);
    const providers = new IdVerificationProviders(new VeriffAdapter(env({})));
    expect(providers.usable('veriff')).toBeNull();
    expect(providers.usable('none')).toBeNull();
    expect(
      new IdVerificationProviders(new VeriffAdapter(configured)).usable('veriff'),
    ).not.toBeNull();
  });

  it('opens a session as the API reference describes, telling Veriff only the attempt id', async () => {
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({
        status: 'success',
        verification: {
          id: 'f04bdb47-d3be-4b28-b028',
          url: 'https://alchemy.veriff.com/v/token',
          status: 'created',
        },
      }),
    }));
    const adapter = new VeriffAdapter(configured, fetcher as never);

    const session = await adapter.createSession({
      vendorData: 'attempt-1',
      documentType: 'PASSPORT',
      country: 'DE',
    });

    expect(session).toEqual({
      sessionId: 'f04bdb47-d3be-4b28-b028',
      url: 'https://alchemy.veriff.com/v/token',
    });
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      { method: string; headers: Record<string, string>; body: string },
    ];
    expect(url).toBe(`${VERIFF_DEFAULT_BASE_URL}/v1/sessions`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-AUTH-CLIENT': 'api-key',
    });
    expect(JSON.parse(init.body)).toEqual({
      verification: { vendorData: 'attempt-1', document: { type: 'PASSPORT', country: 'DE' } },
    });
  });

  it('turns a refusal, a network failure and an unexpected shape into IdProviderError', async () => {
    const refusing = new VeriffAdapter(configured, (async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
    })) as never);
    await expect(
      refusing.createSession({ vendorData: 'a', documentType: 'PASSPORT', country: null }),
    ).rejects.toBeInstanceOf(IdProviderError);
    const down = new VeriffAdapter(configured, (async () =>
      Promise.reject(new Error('ECONNRESET'))) as never);
    await expect(
      down.createSession({ vendorData: 'a', documentType: 'PASSPORT', country: null }),
    ).rejects.toMatchObject({
      status: 0,
    });
    const odd = new VeriffAdapter(configured, (async () => ({
      ok: true,
      status: 201,
      json: async () => ({ status: 'success' }),
    })) as never);
    await expect(
      odd.createSession({ vendorData: 'a', documentType: 'PASSPORT', country: null }),
    ).rejects.toBeInstanceOf(IdProviderError);
  });

  it('accepts only a signature over the raw body with the shared secret', () => {
    const adapter = new VeriffAdapter(configured);
    const body = '{"status":"success","verification":{"id":"s","status":"approved"}}';
    const raw = Buffer.from(body);

    expect(adapter.verifyWebhook(raw, { 'x-hmac-signature': sign(body) })).toBe(true);
    expect(adapter.verifyWebhook(raw, { 'x-hmac-signature': sign(body).toUpperCase() })).toBe(true);
    expect(adapter.verifyWebhook(raw, { 'x-hmac-signature': `sha256=${sign(body)}` })).toBe(true);
    expect(adapter.verifyWebhook(raw, { 'x-hmac-signature': sign(body, 'another-secret') })).toBe(
      false,
    );
    expect(adapter.verifyWebhook(Buffer.from(`${body} `), { 'x-hmac-signature': sign(body) })).toBe(
      false,
    );
    expect(adapter.verifyWebhook(raw, {})).toBe(false);
    expect(adapter.verifyWebhook(raw, { 'x-hmac-signature': 'not-hex' })).toBe(false);
    expect(
      new VeriffAdapter(env({ VERIFF_API_KEY: 'k' })).verifyWebhook(raw, {
        'x-hmac-signature': sign(body),
      }),
    ).toBe(false);
  });

  it('reads a decision down to what JEIGER keeps, tolerating fields Veriff adds', () => {
    const adapter = new VeriffAdapter(configured);
    expect(
      adapter.parseDecision({
        status: 'success',
        verification: {
          id: 'session-1',
          status: 'approved',
          code: 9001,
          person: { firstName: 'A', lastName: 'B', dateOfBirth: '1990-04-01', idNumber: 'X1' },
          document: {
            type: 'DRIVERS_LICENSE',
            country: 'de',
            number: 'B072RRE2I55',
            validUntil: '2030-01-01',
          },
          somethingNew: true,
        },
        technicalData: { ip: '203.0.113.9' },
      }),
    ).toEqual({
      sessionId: 'session-1',
      status: 'approved',
      dateOfBirth: '1990-04-01',
      documentType: 'DRIVERS_LICENSE',
      documentCountry: 'DE',
    });
    // A document type outside the port's vocabulary is kept as unknown, not guessed.
    expect(
      adapter.parseDecision({
        status: 'success',
        verification: { id: 's', status: 'declined', document: { type: 'VISA' } },
      }),
    ).toMatchObject({ documentType: null, documentCountry: null, dateOfBirth: null });
    // Veriff's event webhooks are not decisions.
    expect(
      adapter.parseDecision({ id: 's', action: 'submitted', feature: 'selfid', code: 7002 }),
    ).toBeNull();
  });
});

describe('POST /webhooks/veriff', () => {
  const body = JSON.stringify({
    status: 'success',
    verification: { id: 'session-1', status: 'approved' },
  });

  function controller(configured = true) {
    const adapter = new VeriffAdapter(
      env(configured ? { VERIFF_API_KEY: 'k', VERIFF_SHARED_SECRET: SECRET } : {}),
    );
    const providerDecision = vi.fn(async () => 'approved');
    return {
      controller: new VeriffWebhookController(new IdVerificationProviders(adapter), {
        providerDecision,
      } as never),
      providerDecision,
    };
  }

  it('refuses a bad signature with 401 and applies nothing', async () => {
    const { controller: webhook, providerDecision } = controller();
    await expect(
      webhook.veriff({
        rawBody: Buffer.from(body),
        body: JSON.parse(body),
        headers: { 'x-hmac-signature': sign('{}') },
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(providerDecision).not.toHaveBeenCalled();
  });

  it('is 503 on a deployment without the secrets', async () => {
    await expect(
      controller(false).controller.veriff({ rawBody: Buffer.from(body), body: {}, headers: {} }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('applies a signed decision and acknowledges an event webhook without acting', async () => {
    const { controller: webhook, providerDecision } = controller();
    await expect(
      webhook.veriff({
        rawBody: Buffer.from(body),
        body: JSON.parse(body),
        headers: { 'x-hmac-signature': sign(body) },
      }),
    ).resolves.toEqual({ received: true, status: 'approved' });
    expect(providerDecision).toHaveBeenCalledWith(
      'veriff',
      expect.objectContaining({ sessionId: 'session-1' }),
    );

    const event = JSON.stringify({ id: 'session-1', action: 'started', code: 7001 });
    await expect(
      webhook.veriff({
        rawBody: Buffer.from(event),
        body: JSON.parse(event),
        headers: { 'x-hmac-signature': sign(event) },
      }),
    ).resolves.toEqual({ received: true, status: 'ignored' });
    expect(providerDecision).toHaveBeenCalledTimes(1);
  });
});

describe('FaceCompareService', () => {
  it('ships the none adapter, which compares nothing', async () => {
    expect(await new NoFaceCompare().compare()).toEqual({ available: false });
    const service = new FaceCompareService(new FakeConfig() as never);
    expect(await service.providerName()).toBe('none');
    expect(await service.compare('none', { selfieMediaId: 's', profileMediaIds: [] })).toEqual({
      available: false,
    });
  });
});

/*
 * ------------------------------------------------------------ spoof intake
 */

const BERLIN = { latitude: 52.52, longitude: 13.405 };
const NEW_YORK = { latitude: 40.7128, longitude: -74.006 };

function locationService(
  options: { lawful?: boolean; previous?: string | null; ipCountry?: string | null } = {},
) {
  const store = new InMemoryVerificationStore();
  const config = new FakeConfig().set(
    'privacy.location_history_lawful_basis',
    options.lawful ?? true,
  );
  const resolver = {
    resolve: vi.fn(async (input: { source: string; coordinates?: { latitude: number } }) =>
      input.source === 'gps'
        ? {
            country: (input.coordinates?.latitude ?? 0) > 45 ? 'DE' : 'US',
            coordinates: input.coordinates ?? null,
          }
        : {
            country: options.ipCountry === undefined ? 'DE' : options.ipCountry,
            coordinates: null,
          },
    ),
  };
  const cache = {
    value: options.previous ?? null,
    get: vi.fn(async function (this: { value: string | null }) {
      return this.value;
    }),
    set: vi.fn(async function (this: { value: string | null }, _key: string, value: string) {
      this.value = value;
      return 'OK' as const;
    }),
    del: vi.fn(async () => 1),
  };
  const detections = {
    open: vi.fn(async () => ({ caseId: 'cccccccc-0000-4000-8000-00000000000f', opened: true })),
  };
  const service = new LocationFixService(
    config as never,
    resolver as never,
    store as never,
    cache as never,
    detections as never,
  );
  return { service, store, cache, detections };
}

describe('LocationFixService (GEO-3 spoof detection)', () => {
  it('flags Berlin → New York in ten minutes: one finding, one case, a factual note', async () => {
    const now = new Date('2026-09-18T12:00:00Z');
    const previous = JSON.stringify({
      ...BERLIN,
      at: new Date(now.getTime() - 600_000).toISOString(),
    });
    const { service, store, detections } = locationService({ previous, ipCountry: 'US' });

    const result = await service.report(USER, NEW_YORK, {}, now);

    expect(result.flagged).toBe(true);
    expect(store.findings).toEqual([
      expect.objectContaining({
        userId: USER,
        findingDay: '2026-09-18',
        signals: ['impossible_velocity'],
        caseId: expect.any(String),
      }),
    ]);
    expect(detections.open).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'user',
        entityId: USER,
        reason: 'location_spoofing',
        detector: 'geo.spoof_check',
      }),
    );
    const note = (detections.open.mock.calls[0] as unknown as [{ note: string }])[0].note;
    expect(note).toMatch(/impossible_velocity/u);
    expect(note).not.toMatch(/40\.71|52\.52/u);
  });

  it('opens one case a day however often the device reports', async () => {
    const now = new Date('2026-09-18T12:00:00Z');
    const previous = JSON.stringify({
      ...BERLIN,
      at: new Date(now.getTime() - 60_000).toISOString(),
    });
    const { service, detections, cache } = locationService({ previous, ipCountry: 'US' });

    await service.report(USER, NEW_YORK, {}, now);
    cache.value = previous;
    await service.report(USER, NEW_YORK, {}, new Date(now.getTime() + 3_600_000));
    expect(detections.open).toHaveBeenCalledTimes(1);
  });

  it('never flags a VPN alone, and keeps nothing where the lawful basis is off', async () => {
    const { service, detections, cache } = locationService({ lawful: false, ipCountry: 'NL' });
    const result = await service.report(USER, BERLIN, {});
    expect(result.signals).toEqual(['ip_country_mismatch']);
    expect(result.flagged).toBe(false);
    expect(detections.open).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('keeps the last fix for fixRetentionHours where it is lawful', async () => {
    const { service, cache } = locationService();
    await service.report(USER, BERLIN, {}, new Date('2026-09-18T12:00:00Z'));
    expect(cache.set).toHaveBeenCalledWith(
      `trust:last_fix:${USER}`,
      JSON.stringify({ ...BERLIN, at: '2026-09-18T12:00:00.000Z' }),
      'EX',
      24 * 3_600,
    );
  });

  it('keeps the finding when the case cannot be filed', async () => {
    const now = new Date('2026-09-18T12:00:00Z');
    const previous = JSON.stringify({
      ...BERLIN,
      at: new Date(now.getTime() - 60_000).toISOString(),
    });
    const { service, store, detections } = locationService({ previous, ipCountry: 'US' });
    detections.open.mockRejectedValueOnce(new Error('database is down'));
    await service.report(USER, NEW_YORK, {}, now);
    expect(store.findings).toEqual([expect.objectContaining({ caseId: null })]);
  });
});
