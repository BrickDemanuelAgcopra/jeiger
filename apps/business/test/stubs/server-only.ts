/**
 * A no-op stand-in for the `server-only` package, used by the unit project.
 *
 * `server-only`'s whole implementation is a module that throws unless the
 * bundler resolved it under React's `react-server` condition. That is exactly
 * the behaviour that makes it useful in `next build` — and exactly why a test
 * runner importing one of these modules explodes before a single assertion
 * runs.
 *
 * **Aliasing it here weakens nothing.** The guarantee is enforced at build
 * time: a `'use client'` file that imports `lib/server/*` fails `next build`,
 * which CI runs on every push. This alias only lets a *test* import a server
 * module directly, which is the one context where doing so is correct.
 */

export {};
