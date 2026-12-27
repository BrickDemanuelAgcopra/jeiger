import { describe, expect, it } from 'vitest';

import { dashboardRedirect } from '@/lib/dashboard-redirect';

const PATH = '/b/44444444-2222-4333-8444-555555555555/inbox/c1';

describe('jeiger.com/b/… (TASK-309)', () => {
  it('forwards to the same path on the dashboard', () => {
    expect(dashboardRedirect(PATH, 'https://business.jeiger.test')).toBe(
      `https://business.jeiger.test${PATH}`,
    );
  });

  it('forwards nothing else, and nothing when no dashboard is configured', () => {
    expect(dashboardRedirect('/biz/luigis', 'https://business.jeiger.test')).toBeNull();
    expect(dashboardRedirect('//evil.example/b/x', 'https://business.jeiger.test')).toBeNull();
    expect(dashboardRedirect(PATH, undefined)).toBeNull();
    expect(dashboardRedirect(PATH, 'not a url')).toBeNull();
  });
});
