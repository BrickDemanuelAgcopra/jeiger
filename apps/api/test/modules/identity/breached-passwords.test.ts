/**
 * The breached-password check (ASVS 2.1.7, PRD §12 q180 — HIBP k-anonymity,
 * failing open; TASK-109a2). `fetch` is stubbed: nothing here reaches the
 * network, and the assertions are on what would have been sent.
 */

import { createHash } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import { toHttpException } from '../../../src/modules/identity/auth-error.mapper.js';
import {
  PwnedPasswordsChecker,
  rangeNamesSuffix,
  type BreachedPasswordCheck,
} from '../../../src/modules/identity/crypto/breached-passwords.js';
import {
  BreachedPasswordError,
  PasswordHasher,
  PasswordPolicyError,
} from '../../../src/modules/identity/crypto/password-hasher.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';

const PASSWORD = 'correct horse battery staple';
const DIGEST = createHash('sha1').update(PASSWORD).digest('hex').toUpperCase();
const PREFIX = DIGEST.slice(0, 5);
const SUFFIX = DIGEST.slice(5);

function envWith(url: string | undefined): EnvService {
  return { optional: () => url } as unknown as EnvService;
}

function answering(status: number, body: string): ReturnType<typeof vi.fn> {
  return vi.fn(async () => new Response(body, { status }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('rangeNamesSuffix', () => {
  it('finds the suffix with a count, in either case', () => {
    expect(rangeNamesSuffix(`AAAA:3\r\n${SUFFIX}:12\r\nBBBB:1`, SUFFIX)).toBe(true);
    expect(rangeNamesSuffix(`${SUFFIX.toLowerCase()}:1`, SUFFIX)).toBe(true);
  });

  it('does not count a padding line (count 0) or another suffix', () => {
    expect(rangeNamesSuffix(`${SUFFIX}:0\nAAAA:9`, SUFFIX)).toBe(false);
    expect(rangeNamesSuffix('', SUFFIX)).toBe(false);
  });
});

describe('PwnedPasswordsChecker', () => {
  it('sends nothing when no URL is configured — local runs, CI and tests', async () => {
    const fetch = answering(200, '');
    vi.stubGlobal('fetch', fetch);

    expect(await new PwnedPasswordsChecker(envWith(undefined)).isBreached(PASSWORD)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the first five hex characters only, padded', async () => {
    const fetch = answering(200, `${SUFFIX}:42`);
    vi.stubGlobal('fetch', fetch);

    expect(
      await new PwnedPasswordsChecker(envWith('https://pwned.example/')).isBreached(PASSWORD),
    ).toBe(true);

    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://pwned.example/range/${PREFIX}`);
    expect(url).not.toContain(SUFFIX);
    expect(url).not.toContain(PASSWORD);
    expect((init.headers as Record<string, string>)['Add-Padding']).toBe('true');
  });

  it('answers false when the range does not name it', async () => {
    vi.stubGlobal('fetch', answering(200, 'AAAAAAAAAA:5'));
    expect(
      await new PwnedPasswordsChecker(envWith('https://pwned.example')).isBreached(PASSWORD),
    ).toBe(false);
  });

  it('fails open: a non-200 or a thrown lookup is unknown, never true', async () => {
    vi.stubGlobal('fetch', answering(503, ''));
    expect(
      await new PwnedPasswordsChecker(envWith('https://pwned.example')).isBreached(PASSWORD),
    ).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('timed out', 'TimeoutError');
      }),
    );
    expect(
      await new PwnedPasswordsChecker(envWith('https://pwned.example')).isBreached(PASSWORD),
    ).toBeNull();
  });
});

function answer(value: boolean | null): BreachedPasswordCheck & { calls: number } {
  const check = {
    calls: 0,
    async isBreached(): Promise<boolean | null> {
      check.calls += 1;
      return value;
    },
  };
  return check;
}

describe('PasswordHasher with the check', () => {
  const config = { get: async () => 12 } as unknown as ConfigStore;
  it('refuses a breached password', async () => {
    await expect(
      new PasswordHasher(config, answer(true)).assertPolicy(PASSWORD),
    ).rejects.toBeInstanceOf(BreachedPasswordError);
  });

  it('accepts one the lookup did not find, and one it could not answer for (fail open)', async () => {
    await expect(
      new PasswordHasher(config, answer(false)).assertPolicy(PASSWORD),
    ).resolves.toBeUndefined();
    await expect(
      new PasswordHasher(config, answer(null)).assertPolicy(PASSWORD),
    ).resolves.toBeUndefined();
  });

  it('judges length first, and does not look up a password it already refused', async () => {
    const check = answer(true);
    await expect(new PasswordHasher(config, check).assertPolicy('short')).rejects.toBeInstanceOf(
      PasswordPolicyError,
    );
    expect(check.calls).toBe(0);
  });

  it('keeps the length rule alone when built without the check', async () => {
    await expect(new PasswordHasher(config).assertPolicy(PASSWORD)).resolves.toBeUndefined();
  });

  it('maps to a 400 that names the reason', () => {
    const mapped = toHttpException(new BreachedPasswordError());
    expect(mapped).toBeInstanceOf(BadRequestException);
    expect((mapped as BadRequestException).getResponse()).toMatchObject({
      reason: 'breached_password',
    });
  });
});
