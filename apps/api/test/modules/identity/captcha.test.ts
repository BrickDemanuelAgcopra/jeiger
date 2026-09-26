/**
 * The CAPTCHA abstraction (`AUTH-4`, feature map §1).
 *
 * Two things are worth proving and neither needs a network: that one adapter
 * really covers all three vendors' `siteverify` protocol, and that the service
 * **fails closed** — which is the decision this feature turns on. A check that
 * can be bypassed by making the provider unreachable is not a check.
 */

import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CAPTCHA_ACTIONS, type CaptchaAction } from '@jeiger/contracts';

import { toHttpException } from '../../../src/modules/identity/auth-error.mapper.js';
import {
  CaptchaGuard,
  RequiresCaptcha,
} from '../../../src/modules/identity/captcha/captcha.guard.js';
import { CaptchaService } from '../../../src/modules/identity/captcha/captcha.service.js';
import {
  RECAPTCHA_MIN_SCORE,
  SITEVERIFY_URLS,
  SiteVerifyCaptchaProvider,
  type FetchLike,
} from '../../../src/modules/identity/captcha/siteverify.adapter.js';
import { CaptchaRejectedError } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from './support/fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

/** The typed shape of the two arguments `CaptchaService.assertSatisfied` takes. */
type AssertArgs = [action: CaptchaAction, token: string | undefined, ip: string | undefined];

/** A `fetch` that answers one payload and records what it was asked. */
function fetchReturning(payload: unknown, ok = true) {
  const calls: { url: string; body: URLSearchParams }[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, body: init.body });
    return { ok, status: ok ? 200 : 503, json: () => Promise.resolve(payload) };
  };
  return { impl, calls };
}

const env = (secret: string | undefined) =>
  ({ optional: () => secret, get: () => secret ?? '' }) as never;

describe('the siteverify adapter', () => {
  it('posts to each vendor’s published endpoint with the same two fields', async () => {
    for (const name of ['turnstile', 'hcaptcha', 'recaptcha'] as const) {
      const { impl, calls } = fetchReturning({ success: true });
      const provider = new SiteVerifyCaptchaProvider(name, 'sekrit', impl);

      // oxlint-disable-next-line no-await-in-loop
      const verdict = await provider.verify({ token: 'tok', remoteIp: '203.0.113.5' });

      expect(verdict.ok).toBe(true);
      expect(calls[0]?.url).toBe(SITEVERIFY_URLS[name]);
      expect(calls[0]?.body.get('secret')).toBe('sekrit');
      expect(calls[0]?.body.get('response')).toBe('tok');
      expect(calls[0]?.body.get('remoteip')).toBe('203.0.113.5');
    }
  });

  it('reports the vendor’s error codes for the log, and refuses', async () => {
    const { impl } = fetchReturning({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    const verdict = await new SiteVerifyCaptchaProvider('turnstile', 's', impl).verify({
      token: 'tok',
    });

    expect(verdict).toEqual({ ok: false, errors: ['timeout-or-duplicate'] });
  });

  it('treats a v3 score below the threshold as a bot, not as a pass', async () => {
    // `success: true` on reCAPTCHA v3 means only "the token parsed".
    const low = fetchReturning({ success: true, score: RECAPTCHA_MIN_SCORE - 0.1 });
    expect(
      (await new SiteVerifyCaptchaProvider('recaptcha', 's', low.impl).verify({ token: 't' })).ok,
    ).toBe(false);

    const high = fetchReturning({ success: true, score: RECAPTCHA_MIN_SCORE });
    expect(
      (await new SiteVerifyCaptchaProvider('recaptcha', 's', high.impl).verify({ token: 't' })).ok,
    ).toBe(true);
  });

  it('treats an absent score as "this vendor does not score", not as zero', async () => {
    const { impl } = fetchReturning({ success: true });
    expect(
      (await new SiteVerifyCaptchaProvider('hcaptcha', 's', impl).verify({ token: 't' })).ok,
    ).toBe(true);
  });

  it('refuses a token minted for a different action, where the vendor echoes one', async () => {
    const { impl } = fetchReturning({ success: true, action: 'newsletter' });
    const verdict = await new SiteVerifyCaptchaProvider('turnstile', 's', impl).verify({
      token: 't',
      action: 'registration',
    });
    expect(verdict).toEqual({ ok: false, errors: ['action-mismatch'] });
  });

  it('does not require an action, because a v2 token carries none', async () => {
    const { impl } = fetchReturning({ success: true });
    expect(
      (
        await new SiteVerifyCaptchaProvider('recaptcha', 's', impl).verify({
          token: 't',
          action: 'registration',
        })
      ).ok,
    ).toBe(true);
  });

  it('treats a non-200 from the vendor as a refusal', async () => {
    const { impl } = fetchReturning({}, false);
    const verdict = await new SiteVerifyCaptchaProvider('turnstile', 's', impl).verify({
      token: 't',
    });
    expect(verdict).toEqual({ ok: false, errors: ['http-503'] });
  });

  it('is not configured without a secret', () => {
    expect(new SiteVerifyCaptchaProvider('turnstile', undefined).isConfigured()).toBe(false);
    expect(new SiteVerifyCaptchaProvider('turnstile', '').isConfigured()).toBe(false);
    expect(new SiteVerifyCaptchaProvider('turnstile', 's').isConfigured()).toBe(true);
  });
});

describe('CaptchaService', () => {
  // The secret is a required argument, not a defaulted one: passing
  // `undefined` explicitly to a defaulted parameter would take the default,
  // which is exactly the case the "secret not deployed" test needs.
  const service = (config: Partial<Record<string, unknown>>, secret?: string) =>
    new CaptchaService(
      new FakeConfig(config as never) as never,
      env(secret),
      openIntegrationGate(),
    );

  it('demands nothing at all with the shipped configuration', async () => {
    // `security.captcha_provider` defaults to `none`: a provider selected before
    // its keys are deployed would fail every registration closed.
    const captcha = service({}, 'sekrit');
    for (const action of CAPTCHA_ACTIONS) {
      // oxlint-disable-next-line no-await-in-loop
      await expect(captcha.assertSatisfied(action, undefined, undefined)).resolves.toBeUndefined();
    }
  });

  it('demands one only on the catalogued actions', async () => {
    const captcha = service(
      {
        'security.captcha_provider': 'turnstile',
        'security.captcha_required_on': ['registration'],
      },
      'sekrit',
    );

    await expect(
      captcha.assertSatisfied('registration', undefined, undefined),
    ).rejects.toBeInstanceOf(CaptchaRejectedError);
    await expect(captcha.assertSatisfied('login', undefined, undefined)).resolves.toBeUndefined();
  });

  it('behaves as "none" when the provider is selected but its secret is not deployed', async () => {
    // An ordinary ordering mistake during a rollout. Refusing every registration
    // until someone notices would be the worse answer; the log line is `error`.
    const captcha = service({
      'security.captcha_provider': 'hcaptcha',
      'security.captcha_required_on': ['registration'],
    });
    await expect(
      captcha.assertSatisfied('registration', undefined, undefined),
    ).resolves.toBeUndefined();
  });

  it('names a missing token separately from a rejected one', async () => {
    const captcha = service(
      {
        'security.captcha_provider': 'turnstile',
        'security.captcha_required_on': ['registration'],
      },
      'sekrit',
    );

    await expect(captcha.assertSatisfied('registration', '', undefined)).rejects.toMatchObject({
      reason: 'missing',
    });
  });

  it('fails closed when the vendor cannot be reached', async () => {
    // The decision this feature turns on. A CAPTCHA that can be bypassed by
    // making the provider unavailable is not a control; the escape hatch is one
    // config write setting the provider to `none`.
    const captcha = service(
      {
        'security.captcha_provider': 'turnstile',
        'security.captcha_required_on': ['registration'],
      },
      'sekrit',
    );
    const provider = await captcha.activeProvider();
    vi.spyOn(provider!, 'verify').mockRejectedValue(new Error('cloudflare is down'));

    await expect(captcha.assertSatisfied('registration', 'tok', undefined)).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it('passes the caller’s IP and the action through to the vendor', async () => {
    const captcha = service(
      {
        'security.captcha_provider': 'turnstile',
        'security.captcha_required_on': ['registration'],
      },
      'sekrit',
    );
    const provider = await captcha.activeProvider();
    const verify = vi.spyOn(provider!, 'verify').mockResolvedValue({ ok: true });

    await captcha.assertSatisfied('registration', 'tok', '203.0.113.5');
    expect(verify).toHaveBeenCalledWith({
      token: 'tok',
      remoteIp: '203.0.113.5',
      action: 'registration',
    });
  });
});

const handler = (): void => undefined;

/** Stands in for the controller class the reflector would read metadata from. */
const routeHost = { name: 'RouteHost' };

const contextFor = (body: unknown, headers: Record<string, string | string[]> = {}) =>
  ({
    getHandler: () => handler,
    getClass: () => routeHost,
    switchToHttp: () => ({ getRequest: () => ({ body, headers, ip: '203.0.113.5' }) }),
  }) as never;

const guard = (action: CaptchaAction | undefined, captcha: Partial<CaptchaService>) =>
  new CaptchaGuard({ getAllAndOverride: () => action } as never, captcha as CaptchaService);

describe('CaptchaGuard', () => {
  it('does nothing on a route that declares no action', async () => {
    const assertSatisfied = vi.fn((..._args: AssertArgs) => Promise.resolve());
    await expect(guard(undefined, { assertSatisfied }).canActivate(contextFor({}))).resolves.toBe(
      true,
    );
    expect(assertSatisfied).not.toHaveBeenCalled();
  });

  it('reads the token from the body, and from the header when there is none', async () => {
    const assertSatisfied = vi.fn((..._args: AssertArgs) => Promise.resolve());
    const subject = guard('registration', { assertSatisfied });

    await subject.canActivate(contextFor({ captchaToken: 'from-body' }));
    await subject.canActivate(contextFor({}, { 'x-captcha-token': 'from-header' }));

    expect(assertSatisfied.mock.calls.map((call) => call[1])).toEqual(['from-body', 'from-header']);
  });

  it('ignores a duplicated header rather than picking one of the two', async () => {
    // Same reasoning as `bearerToken`: choosing between two is how a proxy and
    // an application come to disagree about what was sent.
    const assertSatisfied = vi.fn((..._args: AssertArgs) => Promise.resolve());
    await guard('registration', { assertSatisfied }).canActivate(
      contextFor({}, { 'x-captcha-token': ['a', 'b'] }),
    );
    expect(assertSatisfied.mock.calls[0]?.[1]).toBeUndefined();
  });

  it('turns a refusal into the same 400-with-a-reason every identity error uses', async () => {
    const assertSatisfied = vi.fn(() => Promise.reject(new CaptchaRejectedError('invalid')));
    await expect(
      guard('registration', { assertSatisfied }).canActivate(contextFor({})),
    ).rejects.toBeInstanceOf(BadRequestException);

    const mapped = toHttpException(new CaptchaRejectedError('unavailable'));
    expect(mapped?.getStatus()).toBe(400);
    expect(mapped?.getResponse()).toMatchObject({ reason: 'unavailable' });
  });

  it('is applied by a decorator, so the requirement is visible on the route', () => {
    class Controller {
      @RequiresCaptcha('otp_resend')
      route(): void {}
    }
    expect(typeof RequiresCaptcha('otp_resend')).toBe('function');
    expect(new Controller().route()).toBeUndefined();
  });
});
