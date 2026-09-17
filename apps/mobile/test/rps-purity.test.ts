/**
 * No client-side result computation (`RPS-6`; P63 · TASK-063 — the phone twin
 * of `apps/web/test/unit/rps-purity.test.ts`).
 *
 * The contracts export the rules the *server* decides with — `beats`,
 * `resolveCycle`, `scoreAfter`, `matchWinner`, `winsNeeded` — because the API
 * and the game server share them. The app must never import one: a client
 * that could name a winner is a client whose answer could differ from the
 * server's, and that disagreement decides who pays. Every outcome the arena
 * shows arrives on the room's `winner` or the API's `outcome`.
 *
 * P12b's `rps-purity.test.ts` in `packages/ui-native` guards the design layer
 * the same way; this one guards the app's game folder, the Play components
 * and the Play route. Mutation-checked: adding `beats(` to any of these files
 * fails this test.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = [
  join(__dirname, '../src/lib/game'),
  join(__dirname, '../src/components/play'),
  join(__dirname, '../app/play'),
];

/** The deciding names, as identifiers. `cycleResultFor` is a projection and is allowed. */
const FORBIDDEN = [
  /\bbeats\b/u,
  /\bBEATS\b/u,
  /\bresolveCycle\b/u,
  /\bscoreAfter\b/u,
  /\bmatchWinner\b/u,
  /\bwinsNeeded\b/u,
  /\bverifyRpsReveal\b/u,
  /\brpsCommitHash\b/u,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/u.test(name) ? [path] : [];
  });
}

describe('the Play client decides nothing', () => {
  const sources = ROOTS.flatMap(files);

  it('covers the game folder, the Play components and the Play route', () => {
    expect(sources.length).toBeGreaterThanOrEqual(10);
  });

  for (const path of sources) {
    it(`${path.replace(/\\/gu, '/').split('/apps/mobile/')[1]} imports no deciding rule`, () => {
      const source = readFileSync(path, 'utf8')
        // Comments may name the rules to say they are forbidden.
        .replace(/\/\*[\s\S]*?\*\//gu, '')
        .replace(/^\s*\/\/.*$/gmu, '');
      for (const pattern of FORBIDDEN) expect(source).not.toMatch(pattern);
      // Nor a hand-to-hand table of its own.
      expect(source).not.toMatch(/rock['"]?\s*:\s*['"]scissors/u);
      expect(source).not.toMatch(/scissors['"]?\s*:\s*['"]paper/u);
      expect(source).not.toMatch(/paper['"]?\s*:\s*['"]rock/u);
    });
  }
});
