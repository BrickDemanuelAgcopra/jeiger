/**
 * Every component that needs `'use client'` has it.
 *
 * ## Why this test exists
 *
 * Storybook and jsdom both render everything as though it were a Client
 * Component, so this package's entire existing suite passes whether or not a
 * file carries the directive. The first consumer to find out is a Next.js app,
 * where the build fails with an error naming a *line in `dist/`* and an import
 * trace through three unrelated files — which is how P28 found thirteen
 * components missing it at once.
 *
 * This is the cheap check that turns that into a failure here, in the package
 * that owns the file, with the filename in the message.
 *
 * ## What counts as "needs it"
 *
 * Two things a React Server Component cannot do:
 *
 * 1. **Call a hook.** Any hook, including `useId` — RSCs have no hook dispatcher
 *    at all.
 * 2. **Create a function and hand it to the DOM.** An inline arrow in a JSX
 *    handler prop is a closure that has to exist in the browser.
 *
 * Deliberately *not* flagged: a component that only forwards a handler it was
 * given (`onClick={onBack}`). That is a prop, and the obligation belongs to
 * whoever passes it — `Button` accepting `onClick` through a spread is the
 * reason a Server Component can still render `<Button asChild><Link/></Button>`.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../src');

/** Any hook call. RSCs have no dispatcher, so all of them are client-only. */
const HOOK = /\buse[A-Z]\w*\s*\(/u;

/** An inline arrow or function passed to a JSX event prop. */
const INLINE_HANDLER = /\son[A-Z]\w*=\{\s*(?:\(|async\s|function\b)/u;

/** `createContext` produces a value only a client tree can consume. */
const CONTEXT = /\bcreateContext\s*</u;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.tsx') && !path.endsWith('.stories.tsx') ? [path] : [];
  });
}

const files = sourceFiles(SRC);

describe('the server/client boundary', () => {
  it('finds the component files at all, so a green run means something', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files.map((path) => [relative(SRC, path).replaceAll('\\', '/'), path]))(
    '%s declares "use client" if it needs one',
    (name, path) => {
      const source = readFileSync(path, 'utf8');
      const declared = source.startsWith("'use client'") || source.startsWith('"use client"');

      const reasons = [
        HOOK.test(source) ? 'calls a hook' : undefined,
        INLINE_HANDLER.test(source) ? 'creates an inline event handler' : undefined,
        CONTEXT.test(source) ? 'creates a context' : undefined,
      ].filter((reason) => reason !== undefined);

      if (reasons.length > 0) {
        expect(
          declared,
          `${name} ${reasons.join(' and ')}, so it must start with 'use client'`,
        ).toBe(true);
      }
    },
  );
});
