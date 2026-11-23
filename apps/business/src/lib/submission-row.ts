/**
 * The name a submission row is shown by (TASK-241 walk, 2026-11-22).
 *
 * "My submissions" printed the raw kind (`add`) and a date, so two listings
 * read the same. The wire's `payload` is `unknown` on purpose (each kind has
 * its own shape); an add, a rename and a rebrand carry `name`, and anything
 * else answers `undefined` for the page to word.
 */
export function submissionNameOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const name = (payload as { name?: unknown }).name;
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : undefined;
}
