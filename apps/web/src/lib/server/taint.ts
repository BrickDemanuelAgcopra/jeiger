import 'server-only';

/**
 * The `taint` seam — off, and here so that turning it on is one boolean.
 *
 * CLAUDE.md (Frontend) names "`taint` server-only data". Next's own
 * documentation for the flag that enables it says two things that decide this:
 *
 * > Activating this flag **also enables the React `experimental` channel** for
 * > the `app` directory […]
 *
 * > This feature is currently experimental and subject to change, **it's not
 * > recommended for production**.
 *
 * Running the consumer app on React's experimental channel loses against
 * CLAUDE.md's own prohibition — "install anything but the latest stable" — and
 * `taint` is, by React's documentation, a *defensive* second line rather than
 * the boundary itself:
 *
 * > Do not rely on the taint API as your only mechanism to prevent exposing
 * > sensitive data to the client.
 *
 * ## What actually enforces the boundary here
 *
 * 1. **`import 'server-only'`** at the top of every module in this folder. A
 *    Client Component that imports one fails the build.
 * 2. **Return types that cannot carry a secret.** `writeSession` takes the
 *    API's payload and hands back a `Viewer` — there is no code path that
 *    returns a token to a caller, so there is nothing for a mistake to forward.
 * 3. **A single API client.** Tokens are read in `api-client.ts` and turned
 *    into a header; they are never a value a component holds.
 *
 * Confirmed with the user and recorded as a PRD §12 open question. When the
 * flag stabilises, set `experimental.taint: true` in `next.config.ts` and
 * replace the two bodies below with the React calls named in their comments —
 * every call site already exists.
 */

/**
 * Mark an object as one that must never reach a Client Component.
 *
 * Today: a no-op with a name, so the call sites are real and greppable.
 * When `experimental.taint` is enabled:
 *
 * ```ts
 * import { experimental_taintObjectReference } from 'react';
 * experimental_taintObjectReference(reason, value);
 * ```
 *
 * @param reason Shown to the developer who trips it. Written for that reader.
 */
export function markServerOnly<T extends object>(reason: string, value: T): T {
  void reason;
  return value;
}

/**
 * Mark a single string as one that must never be serialised to the client.
 *
 * When `experimental.taint` is enabled:
 *
 * ```ts
 * import { experimental_taintUniqueValue } from 'react';
 * experimental_taintUniqueValue(reason, lifetime, value);
 * ```
 *
 * @param lifetime The object whose scope bounds the taint — React holds the
 * value tainted for as long as this reference is alive, which is why the real
 * API takes it and why the seam does too.
 */
export function markSecret(reason: string, lifetime: object, value: string): string {
  void reason;
  void lifetime;
  return value;
}
