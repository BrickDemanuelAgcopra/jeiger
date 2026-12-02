/**
 * The route table and the return-to validator.
 *
 * `safeReturnTo` gets most of the attention here because it is the app's
 * open-redirect boundary. Every one of the cases below is a real technique:
 * a protocol-relative URL, a backslash a browser normalises to a slash, a
 * scheme a browser will happily navigate to.
 */

import { describe, expect, it } from 'vitest';

import { AFTER_SIGN_IN, isAuthPath, isPublicPath, isUnguarded, safeReturnTo } from '@/lib/routes';

describe('isPublicPath', () => {
  it('lets a signed-out visitor reach the home feed', () => {
    // The reason `/flags/evaluate` is `@Public()` on the API: the masonry feed
    // is the landing page for signed-out visitors.
    expect(isPublicPath('/')).toBe(true);
  });

  it('lets them reach every auth page', () => {
    for (const path of [
      '/login',
      '/register',
      '/register/phone',
      '/verify-email',
      '/password/forgot',
      '/password/reset',
      '/mfa',
    ]) {
      expect(isPublicPath(path), path).toBe(true);
    }
  });

  it('lets a trusted contact open a Share Date link without an account (P75)', () => {
    expect(isPublicPath('/share/date')).toBe(true);
  });

  it('lets a waitlist status link work with no account, and keeps /waitlist private (P81b)', () => {
    /*
     * The narrower prefix is the whole point. `/waitlist/status?t=` is for
     * somebody a host added at the door who has no JEIGER account — the token
     * is the credential. `/waitlist/:partyId` is an account's **own** place in
     * line, and a prefix of `/waitlist` would have made it public with it.
     */
    expect(isPublicPath('/waitlist/status')).toBe(true);
    expect(isPublicPath('/waitlist/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11')).toBe(false);
    expect(isPublicPath('/waitlist')).toBe(false);
  });

  it('lets a restaurant’s booking link resolve with no account (P81b)', () => {
    expect(isPublicPath('/book/ABC123XYZ9')).toBe(true);
  });

  it('keeps a guest’s own bookings behind a session (P81b)', () => {
    expect(isPublicPath('/reservations')).toBe(false);
    expect(isPublicPath('/reservations/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11')).toBe(false);
  });

  it('does not let them reach an account page', () => {
    expect(isPublicPath('/settings')).toBe(false);
    expect(isPublicPath('/events/new')).toBe(false);
  });

  it('lets a visitor open an event page, and nothing else under /events (P52)', () => {
    expect(isPublicPath('/events/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11')).toBe(true);
    for (const path of [
      '/events',
      '/events/new',
      '/events/calendar',
      '/events/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11/edit',
      '/events/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11/invitation',
      '/events/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11/responses',
      '/events/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11x',
      '/events/not-an-id',
    ]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });

  it('lets a visitor open a tournament page, the open list and an invitation link (TASK-244e, 244i)', () => {
    for (const path of [
      '/tournaments',
      '/tournaments/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11',
      '/tournaments/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11/join',
    ]) {
      expect(isPublicPath(path), path).toBe(true);
    }
    for (const path of [
      '/tournaments/new',
      '/tournaments/not-an-id/join',
      '/tournaments/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11/manage',
      '/tournaments/not-an-id',
    ]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });

  it('lets a visitor open an invitation link and its answered page (P53)', () => {
    expect(isPublicPath('/i/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11')).toBe(true);
    expect(isPublicPath('/i/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11/answered')).toBe(true);
  });

  it('lets a visitor read the Talk forum and reach its composer page (P88e)', () => {
    expect(isPublicPath('/talk')).toBe(true);
    expect(isPublicPath('/talk/new')).toBe(true);
    expect(isPublicPath('/talk/5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11')).toBe(true);
    expect(isPublicPath('/talkative')).toBe(false);
  });

  it('lets a merchant read /for-business before any account exists (TASK-252, q1480)', () => {
    expect(isPublicPath('/for-business')).toBe(true);
    expect(isPublicPath('/for-businesses')).toBe(false);
  });

  it('lets a visitor read how to reach support (owner, 2026-11-01)', () => {
    expect(isPublicPath('/support')).toBe(true);
    expect(isPublicPath('/supporters')).toBe(false);
    // Filing a request is a member's, and stays behind the session.
    expect(isPublicPath('/settings/support')).toBe(false);
  });

  it('lets a visitor read the plans and follow an ad to a listing or a product (TASK-094a)', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(isPublicPath('/plans')).toBe(true);
    expect(isPublicPath(`/businesses/${id}`)).toBe(true);
    expect(isPublicPath(`/products/${id}`)).toBe(true);
    // Only the id shape: nothing else under either prefix becomes public.
    expect(isPublicPath('/businesses/new')).toBe(false);
    expect(isPublicPath(`/products/${id}/edit`)).toBe(false);
  });

  it('matches on whole segments, so `/logging` is not under `/log`', () => {
    // A prefix match that ignored segment boundaries is how a route becomes
    // unexpectedly public.
    expect(isPublicPath('/loginhijack')).toBe(false);
    expect(isPublicPath('/registerify')).toBe(false);
  });
});

describe('isAuthPath', () => {
  it('names the pages a signed-in visitor has no use for', () => {
    expect(isAuthPath('/login')).toBe(true);
    expect(isAuthPath('/register/phone')).toBe(true);
    expect(isAuthPath('/mfa')).toBe(true);
  });

  it('excludes verify-email, which a signed-in user does need', () => {
    // Somebody who registered and has not clicked the link yet is signed in
    // and must still be able to reach this page.
    expect(isAuthPath('/verify-email')).toBe(false);
  });
});

describe('isUnguarded', () => {
  it('never redirects the API, the app-link files or Next assets', () => {
    // A redirect on `/.well-known` is an app-link association that silently
    // never happens.
    for (const path of [
      '/api/auth/login',
      '/.well-known/assetlinks.json',
      '/_next/static/chunk.js',
      '/favicon.ico',
      '/robots.txt',
    ]) {
      expect(isUnguarded(path), path).toBe(true);
    }
  });

  it('guards an ordinary page', () => {
    expect(isUnguarded('/settings')).toBe(false);
  });
});

describe('safeReturnTo — the open-redirect boundary', () => {
  it('keeps a same-origin absolute path', () => {
    expect(safeReturnTo('/settings')).toBe('/settings');
    expect(safeReturnTo('/events/abc?tab=guests')).toBe('/events/abc?tab=guests');
  });

  it('refuses a protocol-relative URL', () => {
    // `//evil.test` is a URL to another host, and is the whole of this bug class.
    expect(safeReturnTo('//evil.test')).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo('//evil.test/path')).toBe(AFTER_SIGN_IN);
  });

  it('refuses an absolute URL of any scheme', () => {
    for (const value of [
      'https://evil.test',
      'http://evil.test',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
    ]) {
      expect(safeReturnTo(value), value).toBe(AFTER_SIGN_IN);
    }
  });

  it('refuses a backslash, which some browsers normalise to a slash', () => {
    expect(safeReturnTo('/\\evil.test')).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo('\\\\evil.test')).toBe(AFTER_SIGN_IN);
  });

  it('falls back rather than throwing on absent or empty input', () => {
    // A bad `next` is not worth an error page in the middle of signing in.
    expect(safeReturnTo(undefined)).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo(null)).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo('')).toBe(AFTER_SIGN_IN);
  });
});
