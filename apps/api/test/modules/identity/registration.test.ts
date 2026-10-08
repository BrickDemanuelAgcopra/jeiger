/**
 * The registration availability gate (feature map §1) and the request context
 * it reads from.
 *
 * The matrix below is the whole of "Enable/disable registration by country &
 * platform", and the case worth reading twice is the *unstated* one: a caller
 * who names no country or no platform. A rule that is not restricting anything
 * lets them through; the moment an administrator restricts a dimension, a
 * caller who will not answer it is refused — otherwise omitting a field is how
 * you register from a blocked country.
 */

import { describe, expect, it, vi } from 'vitest';
import { FLAG_PLATFORMS } from '@jeiger/contracts';

import {
  RegistrationClosedError,
  type RequestContext,
} from '../../../src/modules/identity/identity.types.js';
import { RegistrationAvailability } from '../../../src/modules/identity/registration-availability.service.js';
import { RegistrationService } from '../../../src/modules/identity/registration.service.js';
import {
  DEVICE_HEADER,
  PLATFORM_HEADER,
  buildRequestContext,
  platformOf,
} from '../../../src/modules/identity/request-context.js';
import { FakeConfig } from './support/fakes.js';

const context = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0',
  deviceId: 'install-1',
  platform: 'web',
  country: undefined,
  locale: undefined,
  ...overrides,
});

/**
 * A `RegistrationService` whose only live collaborator is the config store.
 *
 * Everything past the gate — the transaction, the hash, the session — is
 * exercised end-to-end in the integration suite; these tests are about the
 * three config rows and nothing else, so the gate is reached through the real
 * `register()` and the collaborators throw if the gate ever lets a case
 * through that it should not.
 */
/** Any collaborator past the gate. Reaching one means the gate allowed the request. */
const unreachable = (): never => {
  throw new Error('the gate let a refused registration through');
};

/**
 * The gate itself, over a fake config.
 *
 * P11 moved it out of `RegistrationService` into `RegistrationAvailability`,
 * because there are now two ways to create an account and a rule only one path
 * consults is a rule with a bypass. The *real* service is built here rather than
 * stubbed: these tests are about the three config rows, and asserting against a
 * stub of the thing under test would assert nothing.
 */
const availability = (config: FakeConfig): RegistrationAvailability =>
  new RegistrationAvailability(config as never);

const gateOnly = (config: FakeConfig): RegistrationService =>
  new RegistrationService(
    { transaction: unreachable } as never,
    availability(config),
    { create: unreachable } as never,
    { assertPolicy: () => Promise.resolve(), hash: unreachable } as never,
    { open: unreachable } as never,
    { build: unreachable } as never,
    { send: unreachable } as never,
    // `IdentityEvents` is fire-and-forget; these tests are about the three
    // availability config rows. `identity-events.test.ts` is where the publish
    // itself is asserted.
    { registered: () => Promise.resolve() } as never,
  );

const attempt = async (
  config: FakeConfig,
  requestContext: RequestContext,
  country?: string,
): Promise<RegistrationClosedError | undefined> => {
  try {
    await gateOnly(config).register(
      { email: 'someone@example.com', password: 'correct horse battery staple', country },
      requestContext,
    );
  } catch (error) {
    if (error instanceof RegistrationClosedError) return error;
    // Anything else means the gate passed and a collaborator threw, which is
    // this harness's way of saying "allowed".
    return undefined;
  }
  return undefined;
};

describe('the registration gate — defaults', () => {
  it('lets a fully-stated request through', async () => {
    expect(await attempt(new FakeConfig(), context(), 'US')).toBeUndefined();
  });

  it('lets a request through that states neither a country nor a platform', async () => {
    // The shipped defaults restrict nothing, so the API is usable from curl.
    expect(
      await attempt(new FakeConfig(), context({ platform: undefined, country: undefined })),
    ).toBeUndefined();
  });
});

describe('the registration gate — auth.registration_enabled', () => {
  it('refuses everything with reason `disabled` when the switch is off', async () => {
    const refusal = await attempt(
      new FakeConfig({ 'auth.registration_enabled': false }),
      context(),
      'US',
    );
    expect(refusal?.reason).toBe('disabled');
  });

  it('is checked before the country and platform rules', async () => {
    // The most useful refusal first: "registration is closed" beats "not in
    // your country" when both are true.
    const refusal = await attempt(
      new FakeConfig({
        'auth.registration_enabled': false,
        'auth.registration_countries': { mode: 'deny', countries: ['US'] },
      }),
      context(),
      'US',
    );
    expect(refusal?.reason).toBe('disabled');
  });
});

describe('the registration gate — auth.registration_countries', () => {
  const allowUs = new FakeConfig({
    'auth.registration_countries': { mode: 'allow', countries: ['US', 'CA'] },
  });
  const denyUs = new FakeConfig({
    'auth.registration_countries': { mode: 'deny', countries: ['US'] },
  });

  it('allow-list: admits a listed country and refuses an unlisted one', async () => {
    expect(await attempt(allowUs, context(), 'CA')).toBeUndefined();
    expect((await attempt(allowUs, context(), 'GB'))?.reason).toBe('country');
  });

  it('deny-list: refuses a listed country and admits an unlisted one', async () => {
    expect((await attempt(denyUs, context(), 'US'))?.reason).toBe('country');
    expect(await attempt(denyUs, context(), 'GB')).toBeUndefined();
  });

  it('refuses an unstated country under *either* kind of restriction', async () => {
    // The case worth reading twice. Under an allow-list "unknown" is simply not
    // on the list; under a deny-list, admitting it would make omitting the
    // field the way to register from a blocked country.
    expect((await attempt(allowUs, context(), undefined))?.reason).toBe('country');
    expect((await attempt(denyUs, context(), undefined))?.reason).toBe('country');
  });

  it('takes the country from the request context when the body omits one', async () => {
    expect(await attempt(allowUs, context({ country: 'US' }), undefined)).toBeUndefined();
  });

  it('prefers the body’s country over the context’s', async () => {
    expect((await attempt(allowUs, context({ country: 'US' }), 'GB'))?.reason).toBe('country');
  });
});

describe('the registration gate — auth.registration_platforms', () => {
  const iosOnly = new FakeConfig({ 'auth.registration_platforms': ['ios'] });

  it('admits a listed platform and refuses an unlisted one', async () => {
    expect(await attempt(iosOnly, context({ platform: 'ios' }), 'US')).toBeUndefined();
    expect((await attempt(iosOnly, context({ platform: 'web' }), 'US'))?.reason).toBe('platform');
  });

  it('refuses an unstated platform only once the list actually restricts', async () => {
    expect((await attempt(iosOnly, context({ platform: undefined }), 'US'))?.reason).toBe(
      'platform',
    );
    const everything = new FakeConfig({ 'auth.registration_platforms': [...FLAG_PLATFORMS] });
    expect(await attempt(everything, context({ platform: undefined }), 'US')).toBeUndefined();
  });

  it('is checked last, so a country refusal is reported in preference', async () => {
    const both = new FakeConfig({
      'auth.registration_countries': { mode: 'allow', countries: ['CA'] },
      'auth.registration_platforms': ['ios'],
    });
    expect((await attempt(both, context({ platform: 'web' }), 'US'))?.reason).toBe('country');
  });
});

describe('RegistrationClosedError', () => {
  it('names the rule and never its contents', async () => {
    // The list is the platform's rollout plan, not the caller's business.
    const refusal = await attempt(
      new FakeConfig({ 'auth.registration_countries': { mode: 'deny', countries: ['US', 'RU'] } }),
      context(),
      'US',
    );
    expect(refusal?.message).not.toContain('US');
    expect(refusal?.message).not.toContain('RU');
    expect(refusal?.reason).toBe('country');
  });
});

const httpRequest = (
  headers: Record<string, string | string[] | undefined>,
  ip = '203.0.113.7',
): { ip: string; headers: Record<string, string | string[] | undefined> } => ({ ip, headers });

describe('buildRequestContext', () => {
  it('reads the platform and device from headers', () => {
    const result = buildRequestContext(
      httpRequest({
        [PLATFORM_HEADER]: 'ios',
        [DEVICE_HEADER]: 'install-9',
        'user-agent': 'App/1.0',
      }),
    );
    expect(result).toMatchObject({
      platform: 'ios',
      deviceId: 'install-9',
      userAgent: 'App/1.0',
      ip: '203.0.113.7',
    });
  });

  it('lets the body’s device object win over the headers', () => {
    // The mobile clients send their installation id in the login body.
    const result = buildRequestContext(httpRequest({ [PLATFORM_HEADER]: 'web' }), {
      platform: 'android',
      deviceId: 'from-body',
    });
    expect(result.platform).toBe('android');
    expect(result.deviceId).toBe('from-body');
  });

  it('does not parse Accept-Language into a locale', () => {
    // It is a weighted list, and collapsing it to one BCP-47 tag is the
    // localisation layer's job rather than the auth layer's.
    const result = buildRequestContext(httpRequest({ 'accept-language': 'fr-CA,fr;q=0.9' }));
    expect(result.locale).toBeUndefined();
  });

  it('takes the IP from req.ip rather than a client-set header', () => {
    // `req.ip` respects the trust-proxy setting; the header is whatever the
    // caller typed.
    const result = buildRequestContext(
      httpRequest({ 'x-forwarded-for': '9.9.9.9' }, '203.0.113.7'),
    );
    expect(result.ip).toBe('203.0.113.7');
  });

  it('ignores a duplicated header rather than picking one', () => {
    const result = buildRequestContext(httpRequest({ [PLATFORM_HEADER]: ['web', 'ios'] }));
    expect(result.platform).toBeUndefined();
  });

  it('carries the brand the middleware resolved, and nothing a header says (TASK-107b)', () => {
    const brand = 'acacacac-0000-4000-8000-000000000001';
    // Absent while white_label is off: nothing is bound.
    expect('brand' in buildRequestContext(httpRequest({ 'x-jeiger-brand': 'acme' }))).toBe(false);
    expect(buildRequestContext({ ...httpRequest({}), brand: null }).brand).toBeNull();
    expect(buildRequestContext({ ...httpRequest({}), brand: { id: brand } }).brand).toBe(brand);
  });
});

describe('platformOf', () => {
  it('accepts the three known platforms, case-insensitively', () => {
    expect(platformOf('WEB')).toBe('web');
    expect(platformOf(' ios ')).toBe('ios');
    expect(platformOf('android')).toBe('android');
  });

  it('drops anything else rather than storing it', () => {
    // The column is CHECK-constrained to three values; a client typo must not
    // be an insert failure on a login.
    expect(platformOf('desktop')).toBeUndefined();
    expect(platformOf('')).toBeUndefined();
    expect(platformOf(undefined)).toBeUndefined();
  });
});

describe('the audience a registration produces', () => {
  it('is always `consumer`, never something the body asked for', async () => {
    // Accepting a userType from the request body would let anyone self-declare
    // as a business account.
    const create = vi.fn((_input: { userType: string }, _manager: unknown) =>
      Promise.resolve({ id: 'u1' }),
    );
    const service = new RegistrationService(
      {
        transaction: (work: (m: unknown) => unknown) =>
          work({ create: (_entity: unknown, row: unknown) => row, save: (row: unknown) => row }),
      } as never,
      availability(new FakeConfig()),
      { create } as never,
      {
        assertPolicy: () => Promise.resolve(),
        hash: () => Promise.resolve('$argon2id$x'),
      } as never,
      { open: () => Promise.resolve({ sessionId: 's1', newDevice: false }) } as never,
      { build: () => Promise.resolve({}) } as never,
      { send: () => Promise.resolve() } as never,
      { registered: () => Promise.resolve() } as never,
    );

    await service.register(
      { email: 'someone@example.com', password: 'correct horse battery staple' },
      context(),
    );
    expect(create.mock.calls[0]?.[0]?.userType).toBe('consumer');
  });
});
