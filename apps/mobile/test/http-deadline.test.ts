/**
 * The request deadline.
 *
 * ## Why this file exists
 *
 * `rawFetch` originally wrote the timeout as `AbortSignal.timeout(ms)` and
 * combined it with the caller's signal using `AbortSignal.any([...])`. Both
 * type-check, both are standard, and **neither exists on the runtime this app
 * ships on**: React Native 0.86.3 — the version Expo SDK 57 bundles — installs
 * `AbortSignal` from the `abort-controller@3.0.0` polyfill, which has the
 * instance side and no statics. React Native 0.87 replaced that polyfill with
 * its own implementation and added the `static` declarations to its types,
 * which is why the mistake type-checked at all.
 *
 * The consequence was not a slow request. It was
 * `TypeError: AbortSignal.timeout is not a function` thrown before `fetch` was
 * ever called, on **every** request the app makes — an app that cannot sign in,
 * on a signed release, with nothing in the suite to say so. Only the version
 * downgrade to the SDK's own pin surfaced it, and only as a type error.
 *
 * So these tests assert the *behaviour* rather than the call: that a request
 * which never answers fails, that a caller who cancels is obeyed, and — the
 * part a type checker cannot see — that the timer does not outlive the request.
 */

/** A `fetch` that never settles, which is what a dead network looks like. */
function hangingFetch(): jest.Mock {
  const fetchMock = jest.fn(
    async (_url: unknown, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal === undefined) return;
        if (signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      }),
  );

  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

import { NetworkError, rawFetch } from '@/lib/api/http';

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the statics the runtime does not have', () => {
  it('does not call AbortSignal.timeout or AbortSignal.any', async () => {
    /*
     * Deleted rather than spied on: the point is that the polyfill has no such
     * properties at all, so a call would throw `TypeError`. `expect(…).toThrow`
     * on a mock would still pass if the code called a *mock* that exists.
     */
    const statics = AbortSignal as unknown as Record<string, unknown>;
    const saved = { timeout: statics['timeout'], any: statics['any'] };
    delete statics['timeout'];
    delete statics['any'];

    try {
      const fetchMock = jest.fn(async () => ({ ok: true, status: 204, text: async () => '' }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await rawFetch({ path: '/health' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      if (saved.timeout !== undefined) statics['timeout'] = saved.timeout;
      if (saved.any !== undefined) statics['any'] = saved.any;
    }
  });
});

describe('a request that never answers', () => {
  it('fails as a NetworkError once the deadline passes', async () => {
    jest.useFakeTimers();
    hangingFetch();

    const pending = rawFetch({ path: '/feed', timeoutMs: 15_000 });
    // Asserted before the clock moves: a deadline that had already fired would
    // make this test pass for the wrong reason.
    const settled = jest.fn();
    void pending.catch(settled);

    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    jest.advanceTimersByTime(15_000);

    await expect(pending).rejects.toThrow(NetworkError);
  });

  it('says it ran out of time rather than reporting the transport’s words', async () => {
    jest.useFakeTimers();
    hangingFetch();

    const pending = rawFetch({ path: '/feed', timeoutMs: 1_000 });
    jest.advanceTimersByTime(1_000);

    // The cause distinguishes "fifteen seconds of silence" from "cancelled
    // instantly", which the polyfill's reason-less abort cannot.
    await expect(pending).rejects.toMatchObject({
      cause: expect.objectContaining({ message: 'No answer within 1000ms.' }),
    });
  });
});

describe('a caller who cancels', () => {
  it('is obeyed, which is what AbortSignal.any would have done', async () => {
    hangingFetch();
    const controller = new AbortController();

    const pending = rawFetch({ path: '/feed', signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toThrow(NetworkError);
  });

  it('is obeyed when the signal was already aborted before the call', async () => {
    // A screen that unmounts while the request is being assembled. Forgetting
    // this case sends a request nobody is waiting for.
    hangingFetch();
    const controller = new AbortController();
    controller.abort();

    await expect(rawFetch({ path: '/feed', signal: controller.signal })).rejects.toThrow(
      NetworkError,
    );
  });
});

describe('the timer', () => {
  it('is cleared when the request answers, so it does not outlive it', async () => {
    jest.useFakeTimers();
    const clear = jest.spyOn(globalThis, 'clearTimeout');

    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 204,
      text: async () => '',
    })) as unknown as typeof fetch;

    await rawFetch({ path: '/health' });

    // Without this, a feed that refetches as it scrolls keeps one live callback
    // per request for the full fifteen seconds.
    expect(clear).toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('is cleared when the request fails, too', async () => {
    jest.useFakeTimers();

    globalThis.fetch = jest.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;

    await expect(rawFetch({ path: '/health' })).rejects.toThrow(NetworkError);
    expect(jest.getTimerCount()).toBe(0);
  });
});
