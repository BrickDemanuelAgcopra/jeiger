import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE, LOCALES } from '@/i18n/locales';

/**
 * The message catalogues agree with each other and with `LOCALES`.
 *
 * ## This file is cited by `i18n/request.ts` and did not exist
 *
 * Its header says `LOCALES` and `messages/` "are checked against each other by
 * `test/i18n/catalogues.test.ts`". Nothing did. The two happened to be in step
 * at 445 keys each, enforced by nothing at all — and a missing key does not
 * throw: `getMessageFallback` renders the key itself, so `settings.account.title`
 * appears on the page as the literal string `settings.account.title`. A reader
 * in Spanish sees that and a reader in English never does, which is exactly the
 * failure nobody notices until somebody reports it.
 *
 * P30 added ~300 keys to both. That is the point at which the missing test
 * stopped being theoretical.
 */

const messagesDir = resolve(import.meta.dirname, '../../messages');

/** Every leaf path in a catalogue, as dotted keys — `settings.account.title`. */
function leaves(node: unknown, prefix = ''): Set<string> {
  if (typeof node !== 'object' || node === null) return new Set([prefix]);

  const out = new Set<string>();
  for (const [key, value] of Object.entries(node)) {
    const full = prefix === '' ? key : `${prefix}.${key}`;
    for (const leaf of leaves(value, full)) out.add(leaf);
  }
  return out;
}

function catalogue(locale: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(messagesDir, `${locale}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
}

/**
 * The ICU **arguments** a string takes — `{count}`, `{name}`, `{count, plural…}`.
 *
 * Depth-aware, and it has to be: `{count, plural, =0 {Photos} other {# photos}}`
 * takes one argument, and a regex for `{word}` reads `{Photos}` as a second.
 * Only a brace opened at depth zero introduces an argument; everything inside a
 * plural or select branch is message text.
 */
function placeholders(value: string): Set<string> {
  const found = new Set<string>();
  let depth = 0;

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];

    if (char === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (char !== '{') continue;

    if (depth === 0) {
      // The identifier runs to the first `,` (a plural or select) or `}`.
      const rest = value.slice(index + 1);
      const name = /^\s*(\w+)\s*[,}]/.exec(rest)?.[1];
      if (name !== undefined) found.add(name);
    }
    depth += 1;
  }

  return found;
}

/** Every leaf as `[key, value]`, for the checks that read the strings. */
function entries(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) =>
    entries(value, prefix === '' ? key : `${prefix}.${key}`),
  );
}

describe('message catalogues', () => {
  it('has a file for every locale, and no file for a locale that is not one', () => {
    const files = readdirSync(messagesDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.replace(/\.json$/u, ''));

    expect(files.toSorted()).toStrictEqual([...LOCALES].toSorted());
  });

  it('ships the default locale', () => {
    expect(LOCALES).toContain(DEFAULT_LOCALE);
  });

  it('gives every locale exactly the same keys', () => {
    // A missing key renders as the key itself, silently. This is the check.
    const reference = leaves(catalogue(DEFAULT_LOCALE));

    for (const locale of LOCALES) {
      if (locale === DEFAULT_LOCALE) continue;
      const other = leaves(catalogue(locale));

      expect(
        [...reference].filter((key) => !other.has(key)).toSorted(),
        `missing from ${locale}`,
      ).toStrictEqual([]);
      expect(
        [...other].filter((key) => !reference.has(key)).toSorted(),
        `extra in ${locale}`,
      ).toStrictEqual([]);
    }
  });

  it('uses the same placeholders in every locale', () => {
    /*
     * A translation that dropped `{count}` renders a sentence with a hole in
     * it; one that invented `{total}` throws at render time, because next-intl
     * refuses a placeholder nothing supplies. Both are worse than a wording
     * that reads oddly, and neither is visible in review.
     */
    const reference = new Map(entries(catalogue(DEFAULT_LOCALE)));

    for (const locale of LOCALES) {
      if (locale === DEFAULT_LOCALE) continue;

      const mismatched: string[] = [];
      for (const [key, value] of entries(catalogue(locale))) {
        const expected = reference.get(key);
        if (expected === undefined) continue;

        const theirs = [...placeholders(value)].toSorted();
        const ours = [...placeholders(expected)].toSorted();
        if (theirs.join(',') !== ours.join(',')) {
          mismatched.push(
            `${key}: ${DEFAULT_LOCALE}=[${ours.join(',')}] ${locale}=[${theirs.join(',')}]`,
          );
        }
      }

      expect(mismatched, `placeholder drift in ${locale}`).toStrictEqual([]);
    }
  });

  it('leaves no string empty', () => {
    // An empty string is indistinguishable from a rendered label at a glance
    // and passes every other check here.
    for (const locale of LOCALES) {
      const empty = entries(catalogue(locale))
        .filter(([, value]) => value.trim().length === 0)
        .map(([key]) => key);

      expect(empty, `empty strings in ${locale}`).toStrictEqual([]);
    }
  });
});
