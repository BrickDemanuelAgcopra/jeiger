/**
 * `app/+native-intent.tsx` — every OS-opened link through `pathFromDeepLink`
 * (TASK-109a2, MASVS-PLATFORM-1). The site origin here is `test-env.js`'s.
 */

import { redirectSystemPath } from '../app/+native-intent';

const open = (path: string): string => redirectSystemPath({ path, initial: true });

describe('redirectSystemPath', () => {
  it('routes our own links to their path, query kept', () => {
    expect(open('jeiger://events/1')).toBe('/events/1');
    expect(open('https://jeiger.test/i/abc?t=token')).toBe('/i/abc?t=token');
    expect(open('/groups/2')).toBe('/groups/2');
  });

  it('leaves the sign-in screen where it is when a provider answers it (TASK-306)', () => {
    const answer = 'jeiger://auth?code=c&state=app.s';
    expect(redirectSystemPath({ path: answer, initial: false })).toBe('');
    // Nothing is waiting for it after a cold start, and it is never a route.
    expect(open(answer)).not.toContain('code=');
    expect(redirectSystemPath({ path: 'jeiger://authors', initial: false })).not.toBe('');
  });

  it('sends a foreign or malformed link home instead of routing it', () => {
    expect(open('https://evil.example/events/1')).toBe('/');
    expect(open('jeiger://events/../admin')).toBe('/');
    expect(open('   ')).toBe('/');
  });
});
