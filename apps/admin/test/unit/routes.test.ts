/**
 * The console's route table.
 *
 * The interesting property is the one that differs from the consumer app's:
 * **the default is guarded**. `apps/web` enumerates what is public because most
 * of a directory is; here exactly one path is, and a path that does not exist
 * is guarded too. A section added to `lib/nav.ts` next month is therefore
 * behind the session gate the moment it is added, with nobody having to
 * remember to list it.
 */

import { describe, expect, it } from 'vitest';

import { NAV_NODES } from '../../src/lib/nav';
import {
  AFTER_SIGN_IN,
  isAuthPath,
  isPublicPath,
  isUnguarded,
  RETURN_TO_PARAM,
  safeReturnTo,
  SIGN_IN_PATH,
} from '../../src/lib/routes';

describe('what is public', () => {
  it('is the sign-in page, and nothing else', () => {
    expect(isPublicPath(SIGN_IN_PATH)).toBe(true);
    expect(isPublicPath('/')).toBe(false);
    expect(isPublicPath('/users')).toBe(false);
    expect(isPublicPath('/system/feature-flags')).toBe(false);
  });

  it('guards a path that does not exist', () => {
    // The 404 page would otherwise be the one route anybody could reach, and it
    // is rendered inside the console shell.
    expect(isPublicPath('/nope')).toBe(false);
    expect(isPublicPath('/system/nope')).toBe(false);
  });

  it('guards every node in the §40 catalogue', () => {
    for (const node of NAV_NODES) {
      expect(isPublicPath(node.path), `${node.path} is reachable signed out`).toBe(false);
    }
  });

  it('matches on segments, so a longer name is not accidentally public', () => {
    expect(isPublicPath('/login')).toBe(true);
    expect(isPublicPath('/login/callback')).toBe(true);
    expect(isPublicPath('/loginlike')).toBe(false);
  });
});

describe('what is never redirected', () => {
  it('is the API routes and Next assets', () => {
    // A route handler sets its own headers and answers its own failures; a
    // redirect there would break a BFF call mid-flight.
    expect(isUnguarded('/api/health')).toBe(true);
    expect(isUnguarded('/api/csp-report')).toBe(true);
    expect(isUnguarded('/_next/static/chunk.js')).toBe(true);
    expect(isUnguarded('/favicon.ico')).toBe(true);
  });

  it('is not a console path', () => {
    expect(isUnguarded('/system')).toBe(false);
    expect(isUnguarded('/')).toBe(false);
  });
});

describe('the sign-in page', () => {
  it('is the only auth path, so a signed-in operator is bounced from it alone', () => {
    expect(isAuthPath(SIGN_IN_PATH)).toBe(true);
    expect(isAuthPath('/system')).toBe(false);
    expect(isAuthPath(AFTER_SIGN_IN)).toBe(false);
  });

  it('sends a signed-in operator to the dashboard', () => {
    expect(AFTER_SIGN_IN).toBe('/');
  });

  it('names the return parameter the proxy sets', () => {
    expect(RETURN_TO_PARAM).toBe('next');
  });
});

describe('safeReturnTo', () => {
  it('keeps a same-origin absolute path', () => {
    expect(safeReturnTo('/system/audit-logs?actorId=1')).toBe('/system/audit-logs?actorId=1');
  });

  it('refuses everything that could leave the origin', () => {
    // The whole of the open-redirect bug class, in four lines.
    expect(safeReturnTo('//evil.example')).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo('https://evil.example')).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo('/\\evil.example')).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo('javascript:alert(1)')).toBe(AFTER_SIGN_IN);
  });

  it('falls back rather than failing on an absent value', () => {
    // A bad `next` is not worth an error page in the middle of signing in.
    expect(safeReturnTo(undefined)).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo(null)).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo('')).toBe(AFTER_SIGN_IN);
  });
});
