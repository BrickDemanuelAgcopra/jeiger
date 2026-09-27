/**
 * Read a `vi.fn()`'s recorded arguments without restating its parameter list:
 * a mock declared as `vi.fn(async () => x)` records `[]` in its type, while
 * the code under test calls it with arguments.
 */

interface Recorded {
  readonly mock: { readonly calls: readonly (readonly unknown[])[] };
}

/** Every call's arguments. */
export function callsOf(fn: Recorded): readonly (readonly unknown[])[] {
  return fn.mock.calls;
}

/** One argument of one call, or `undefined` when there was no such call. */
export function argOf(fn: Recorded, call: number, index = 0): unknown {
  return fn.mock.calls[call]?.[index];
}
