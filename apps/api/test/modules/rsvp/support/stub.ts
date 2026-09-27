/**
 * A service stand-in for controller tests: every property is a `vi.fn` that
 * resolves to `answers[name]` (or `{}`), created on first touch and kept, so a
 * test can assert what the controller forwarded without listing the service's
 * surface by hand.
 */

import { vi, type Mock } from 'vitest';

export type Stub = Record<string, Mock<(...args: unknown[]) => Promise<unknown>>>;

export function stub(answers: Record<string, unknown> = {}): Stub {
  const made = new Map<string, Mock<(...args: unknown[]) => Promise<unknown>>>();
  return new Proxy(
    {},
    {
      get: (_target, property: string) => {
        if (property === 'then') return undefined;
        let fn = made.get(property);
        if (fn === undefined) {
          fn = vi.fn(async () => (property in answers ? answers[property] : {}));
          made.set(property, fn);
        }
        return fn;
      },
    },
  ) as Stub;
}
