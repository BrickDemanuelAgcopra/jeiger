/**
 * An `@Optional()` dependency arrives as `undefined`, and a guard that asks
 * `=== null` does not catch it (P84e · TASK-084e).
 *
 * Nest passes **`undefined`** for an optional provider it cannot resolve. A
 * parameter *default* is what turns that into the `null` the class says it
 * holds — TypeScript substitutes the default for an `undefined` argument, and
 * for an argument that is present it does nothing at all, so `= null` is
 * behaviour-preserving wherever the provider exists.
 *
 * Without it, every `if (this.x === null)` in the class is false while `this.x`
 * is `undefined`, and the code takes the branch that uses it. Where that
 * branch is `onModuleInit` the whole process dies on boot: PRD §12 q584
 * recorded `dist/modules/search/scripts/reindex.js` as unbootable for two
 * tasks — `BusinessFollowTargetContributor.onModuleInit` reading `.register`
 * on `undefined` in a root with no `SocialModule` — and four `apps/web` specs
 * seeded through that script and were red because of it. Seven classes had the
 * same shape; the other six were latent, waiting for the first composition
 * root that left their port out.
 *
 * So: an optional injection whose declared type admits `null` must have the
 * default that makes it one. This reads the sources rather than a list,
 * because a list is a thing to forget.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '../../src');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * Constructor parameters annotated `@Optional()` whose type union includes
 * `null` and which declare no default.
 *
 * The `@Optional()` may sit up to a few lines above the parameter, because
 * Prettier wraps a long `@Optional() @Inject(TOKEN)` pair onto its own line.
 */
function undefaultedOptionals(): { file: string; name: string }[] {
  const found: { file: string; name: string }[] = [];

  for (const file of sources(SRC)) {
    const source = readFileSync(file, 'utf8');
    if (!source.includes('@Optional()')) continue;

    for (const match of source.matchAll(
      /@Optional\(\)[\s\S]{0,200}?private readonly (\w+):\s*([A-Za-z][\w.]*)\s*\|\s*null\s*(,|\)|=)/gu,
    )) {
      const [, name, , terminator] = match;
      if (name === undefined || terminator === '=') continue;
      found.push({ file: file.slice(SRC.length + 1).replaceAll('\\', '/'), name });
    }
  }

  return found;
}

describe('every @Optional() dependency typed `| null` defaults to null', () => {
  it('has no constructor parameter that would arrive undefined', () => {
    // The message names each one, because the fix is the same three characters
    // in each case and the useful output is *where*.
    expect(undefaultedOptionals().map((entry) => `${entry.file}: ${entry.name}`)).toStrictEqual([]);
  });

  it('is a check with teeth: the pattern it looks for is the one that bit', () => {
    // A guard against the guard. If the regex above stopped matching anything
    // at all — a rename, a formatting change — the test would pass for ever
    // while finding nothing, so this asserts it still recognises the shape.
    const broken = `
      @Injectable()
      export class Example {
        constructor(
          @Optional()
          @Inject(SOME_PORT)
          private readonly port: SomePort | null,
        ) {}
      }
    `;
    expect(
      [
        ...broken.matchAll(
          /@Optional\(\)[\s\S]{0,200}?private readonly (\w+):\s*([A-Za-z][\w.]*)\s*\|\s*null\s*(,|\)|=)/gu,
        ),
      ].map((match) => match[1]),
    ).toStrictEqual(['port']);
  });
});
