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

/**
 * The address a submission's confirmation link went to, or `undefined`.
 *
 * Shown beside "confirm" so nobody reads it as their account email: the
 * business address is often a different one (an alias, a shared inbox), and
 * "Confirm the public email" with no address in it was read as a request to
 * confirm the account again (prod, 2026-12-06).
 */
export function submissionEmailOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const email = (payload as { contactEmail?: unknown }).contactEmail;
  return typeof email === 'string' && email.trim().length > 0 ? email.trim() : undefined;
}
