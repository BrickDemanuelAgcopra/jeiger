/**
 * The phone's analytics beacon (P89 · TASK-089b · `ANA-1`): what goes on the
 * wire — anonymous, with the platform header and nothing else identifying —
 * when it is sent, and that a failed send is kept for the next flush.
 *
 * `fetch` is replaced so the real `rawFetch` builds the request under test:
 * the header is set by the named `platform` field, and a caller can add no
 * other.
 */

const mockFetch = jest.fn();

import {
  analyticsPlatform,
  beginAnalyticsScreen,
  flushAnalytics,
  pendingAnalytics,
  recordAnalytics,
  screenTrafficSource,
} from '@/lib/analytics';

const BUSINESS = '8a3c1f0e-4b7d-4c2a-9e1f-0a1b2c3d4e5f';

function ok(): Response {
  return {
    ok: true,
    status: 202,
    json: async () => ({ accepted: 1 }),
    text: async () => '',
  } as unknown as Response;
}

beforeAll(() => {
  (globalThis as { fetch: unknown }).fetch = (...args: unknown[]) => mockFetch(...args);
});

beforeEach(async () => {
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(ok());
  await flushAnalytics();
  // A visit is forgotten a tick after it ends; let the last test's go.
  await new Promise((resolve) => setTimeout(resolve, 0));
  mockFetch.mockClear();
});

describe('the wire', () => {
  it('sends a batch anonymously, with the platform and nothing else identifying', async () => {
    const end = beginAnalyticsScreen(`business.page_view:${BUSINESS}`);
    recordAnalytics({ type: 'business.page_view', entityId: BUSINESS, source: 'search' });
    recordAnalytics({ type: 'business.call_click', entityId: BUSINESS });
    end();
    await flushAnalytics();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/analytics\/events$/u);
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-jeiger-platform']).toBe(analyticsPlatform());
    expect(headers.Authorization).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({
      events: [
        { type: 'business.page_view', entityId: BUSINESS, source: 'search' },
        { type: 'business.call_click', entityId: BUSINESS },
      ],
    });
  });

  it('keeps a batch whose send failed, and sends it with the next', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Network request failed'));
    recordAnalytics({ type: 'business.website_click', entityId: BUSINESS });
    await flushAnalytics();
    expect(pendingAnalytics()).toBe(1);

    recordAnalytics({ type: 'business.directions_click', entityId: BUSINESS });
    await flushAnalytics();
    const body = JSON.parse(String((mockFetch.mock.calls[1] as [string, RequestInit])[1].body)) as {
      events: { type: string }[];
    };
    expect(body.events.map((event) => event.type)).toEqual([
      'business.website_click',
      'business.directions_click',
    ]);
    expect(pendingAnalytics()).toBe(0);
  });

  it('sends nothing when nothing was recorded', async () => {
    await flushAnalytics();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('a visit', () => {
  it('counts a view once per visit, and again on the next visit', async () => {
    const key = `business.page_view:${BUSINESS}`;
    let end = beginAnalyticsScreen(key);
    recordAnalytics({ type: 'business.page_view', entityId: BUSINESS });
    // React running the focus effect twice is still one visit.
    end();
    end = beginAnalyticsScreen(key);
    recordAnalytics({ type: 'business.page_view', entityId: BUSINESS });
    end();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pendingAnalytics() + mockFetch.mock.calls.length).toBeGreaterThan(0);

    // A later visit counts again.
    end = beginAnalyticsScreen(key);
    recordAnalytics({ type: 'business.page_view', entityId: BUSINESS });
    end();
    await flushAnalytics();
    const sent = mockFetch.mock.calls.flatMap(
      ([, init]) =>
        (JSON.parse(String((init as RequestInit).body)) as { events: unknown[] }).events,
    );
    expect(sent).toHaveLength(2);
  });

  it('names where it came from with the closed list only', () => {
    expect(screenTrafficSource('feed', true)).toBe('feed');
    expect(screenTrafficSource('https://example.com', true)).toBe('other');
    expect(screenTrafficSource(undefined, false)).toBe('direct');
  });

  it('is android unless the OS is ios', () => {
    expect(analyticsPlatform('ios')).toBe('ios');
    expect(analyticsPlatform('android')).toBe('android');
    expect(analyticsPlatform('web')).toBe('android');
  });
});
