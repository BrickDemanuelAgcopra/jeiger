/**
 * CSRF — the signed double-submit token.
 *
 * The cryptography lives in `lib/security/csrf-token.ts`, which imports nothing
 * from Next and is therefore testable directly. That split exists because the
 * token is **minted in `proxy.ts`** (the only place in this app that may set a
 * cookie on an arbitrary request) and **verified in Server Actions and route
 * handlers** — two runtimes, one implementation.
 *
 * The property worth protecting is the one a bare double-submit does not have:
 * an attacker who can *write* the cookie still cannot forge a token, because
 * the signature is over a secret that never leaves the server.
 */

import { describe, expect, it } from 'vitest';

import {
  csrfMatches,
  mintCsrfToken,
  verifyCsrfSignature,
} from '@/lib/security/csrf-token';

const SECRET = 'a-secret-that-never-leaves-the-server';
const OTHER_SECRET = 'a-different-deployments-secret';

describe('mintCsrfToken', () => {
  it('produces a `<random>.<hmac>` pair', () => {
    expect(mintCsrfToken(SECRET)).toMatch(/^[\w-]+\.[\w-]+$/u);
  });

  it('never repeats, so one token cannot be replayed as another', () => {
    const tokens = new Set(Array.from({ length: 500 }, () => mintCsrfToken(SECRET)));
    expect(tokens.size).toBe(500);
  });
});

describe('verifyCsrfSignature', () => {
  it('accepts a token this server minted', () => {
    expect(verifyCsrfSignature(mintCsrfToken(SECRET), SECRET)).toBe(true);
  });

  it('rejects a token minted with another secret', () => {
    // Deployment isolation: a staging token is not a production one.
    expect(verifyCsrfSignature(mintCsrfToken(OTHER_SECRET), SECRET)).toBe(false);
  });

  it('rejects an unsigned or malformed value', () => {
    for (const value of ['', 'nodot', '.onlysignature', 'onlynonce.', undefined]) {
      expect(verifyCsrfSignature(value, SECRET), String(value)).toBe(false);
    }
  });

  it('rejects a token whose payload was edited but whose signature was kept', () => {
    const token = mintCsrfToken(SECRET);
    const signature = token.slice(token.indexOf('.'));

    expect(verifyCsrfSignature(`tampered${signature}`, SECRET)).toBe(false);
  });
});

describe('csrfMatches', () => {
  it('accepts the field and cookie agreeing on a signed token', () => {
    const token = mintCsrfToken(SECRET);
    expect(csrfMatches(token, token, SECRET)).toBe(true);
  });

  it('refuses a missing field or a missing cookie', () => {
    const token = mintCsrfToken(SECRET);

    expect(csrfMatches(null, token, SECRET)).toBe(false);
    expect(csrfMatches(undefined, token, SECRET)).toBe(false);
    expect(csrfMatches('', token, SECRET)).toBe(false);
    expect(csrfMatches(token, undefined, SECRET)).toBe(false);
    expect(csrfMatches(token, '', SECRET)).toBe(false);
  });

  it('refuses a field that does not match the cookie', () => {
    expect(csrfMatches(mintCsrfToken(SECRET), mintCsrfToken(SECRET), SECRET)).toBe(false);
  });

  it('refuses a forged pair that agrees with itself', () => {
    /*
     * The property a bare double-submit does not have, and the reason the token
     * is signed at all. An attacker who can write the cookie on a sibling
     * subdomain can make the field and the cookie match — and it still fails.
     */
    expect(csrfMatches('attacker.controlled', 'attacker.controlled', SECRET)).toBe(false);
  });

  it('refuses a matching pair signed by another deployment', () => {
    const foreign = mintCsrfToken(OTHER_SECRET);
    expect(csrfMatches(foreign, foreign, SECRET)).toBe(false);
  });
});
