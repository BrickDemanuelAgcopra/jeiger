/**
 * TASK-104c · Social ▸ Calls (`lib/call-console.ts`, `lib/social-consoles.ts`).
 *
 * - The provider's status names the first thing missing, in the order an
 *   operator fixes it, and when ready names the origin the web must carry.
 * - Every end reason and medium has words; the window is one the route takes.
 * - The console explains the six `calls.*` rows and the `calls` flag, and
 *   lists `call` cases — and no read in `lib/server/calls.ts` lists calls.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import {
  CALL_END_REASONS,
  CALL_MEDIA,
  CONFIG_KEYS,
  FLAG_KEYS,
  type CallRules,
} from '@jeiger/contracts';

import {
  CALL_END_REASON_LABELS,
  CALL_MEDIA_LABELS,
  callStatsWindowOf,
  durationOf,
  percentilesOf,
  percentOf,
  providerStatus,
} from '@/lib/call-console';
import { SOCIAL_CONSOLES, SOCIAL_CONSOLE_PATHS } from '@/lib/social-consoles';

const READY: CallRules['provider'] = {
  name: 'jitsi',
  configured: true,
  domain: 'meet.jeiger.com',
  appId: 'jeiger',
  audience: 'jitsi',
};

describe('the provider status', () => {
  it('names the first thing missing, in the order it is fixed', () => {
    expect(providerStatus({ ...READY, name: 'none' })).toEqual({
      ready: false,
      missing: expect.stringContaining('calls.rtc_provider'),
    });
    expect(providerStatus({ ...READY, domain: null, configured: false })).toEqual({
      ready: false,
      missing: expect.stringContaining('calls.jitsi has no domain'),
    });
    expect(providerStatus({ ...READY, configured: false })).toEqual({
      ready: false,
      missing: expect.stringContaining('JITSI_APP_SECRET'),
    });
  });

  it('when ready, names the origin the consumer site must be deployed with', () => {
    expect(providerStatus(READY)).toEqual({ ready: true, origin: 'https://meet.jeiger.com' });
  });
});

describe('the words and numbers', () => {
  it('words every end reason and every medium', () => {
    for (const reason of CALL_END_REASONS) expect(CALL_END_REASON_LABELS[reason]).toBeTruthy();
    for (const media of CALL_MEDIA) expect(CALL_MEDIA_LABELS[media]).toBeTruthy();
  });

  it('takes only a window the stats route answers', () => {
    expect(callStatsWindowOf('7')).toBe(7);
    expect(callStatsWindowOf(['90', '7'])).toBe(90);
    for (const raw of [undefined, '', '365', '0', 'x', '30.5']) {
      expect(callStatsWindowOf(raw)).toBe(30);
    }
  });

  it('says "not measured" rather than zero', () => {
    expect(percentOf(null)).toBe('—');
    expect(percentOf(0.666)).toBe('67%');
    expect(durationOf(null)).toBe('—');
    expect(durationOf(125.4)).toBe('2:05');
    expect(durationOf(3_725)).toBe('1:02:05');
    expect(percentilesOf(null, 'ms')).toBe('—');
    expect(percentilesOf({ p50: 80, p95: 212.25 }, 'ms')).toBe('80 / 212.3 ms');
  });
});

describe('the console', () => {
  it('explains every calls.* row and the calls flag, and lists call cases', () => {
    const calls = SOCIAL_CONSOLES.calls;
    const catalogued = CONFIG_KEYS.map((entry) => entry.key)
      .filter((key) => key.startsWith('calls.'))
      .toSorted();
    expect([...calls.keys].toSorted()).toEqual(catalogued);
    expect(calls.flags).toEqual(['calls']);
    expect(FLAG_KEYS.map((entry) => entry.key)).toContain('calls');
    expect(calls.cases).toEqual(['call']);
    expect(SOCIAL_CONSOLE_PATHS.calls).toBe('/social/calls');
  });

  it('reads no list of calls — only rules, counts and one call by id', () => {
    const source = readFileSync(resolve(__dirname, '../../src/lib/server/calls.ts'), 'utf8');
    const paths = [...source.matchAll(/readApi<unknown>\(\s*[`']([^`']+)[`']/gu)].map(
      (match) => match[1],
    );
    expect(paths).toEqual([
      '/admin/calls/rules',
      '/admin/calls/stats${queryString({ days })}',
      '/admin/calls/${encodeURIComponent(callId)}',
    ]);
  });
});
