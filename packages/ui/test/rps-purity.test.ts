import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The rule the whole RPS design layer exists to keep: **it renders, it does not
 * decide.**
 *
 * Two things would break it, and neither is visible in a type or caught by a
 * unit test of any one component:
 *
 * 1. **Networking.** A component that could open a socket would be a second
 *    client for the room, with its own idea of the state — and PDD §9.2 makes
 *    the room a view over Postgres and Redis precisely so there is only one.
 * 2. **A winner rule.** `RPS-6` makes picks server-authoritative with
 *    commit-reveal. A beats-table on the client is an answer that can disagree
 *    with the server's, and the disagreement decides who pays for dinner.
 *
 * So this reads the source. `packages/ui-native/test/rps-purity.test.ts` does the
 * same for the native layer.
 */

const GAME_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'game');

/** Anything that could reach the network, however it is spelled. */
const NETWORKING = [
  /\bfetch\s*\(/,
  /\bWebSocket\b/,
  /\bEventSource\b/,
  /\bXMLHttpRequest\b/,
  /from\s+['"](?:axios|colyseus|socket\.io|@colyseus\/[^'"]+|ws)['"]/,
  /require\(\s*['"](?:axios|colyseus|socket\.io)/,
];

/**
 * A hand mapped to a *different* hand — the shape a beats-table takes.
 *
 * Deliberately narrow, in two ways. `{ rock: 'rpsRock' }` (a hand → colour map)
 * and `{ rock: 'crushes' }` (a hand → verb map) are both fine: neither can
 * express which hand wins. And a hand mapped to itself is fine too —
 * `RpsHand`'s icon table has `scissors: 'scissors'`, because that is what the
 * lucide glyph is called, and a hand cannot beat itself.
 */
const HAND_TO_HAND = /\b(rock|paper|scissors)\s*:\s*['"](rock|paper|scissors)['"]/gu;

function beatsTableIn(source: string): boolean {
  return [...source.matchAll(HAND_TO_HAND)].some(([, key, value]) => key !== value);
}

/** A direct comparison of the two picks, in either order. */
const PICK_COMPARISON = [
  /myPick\s*[!=]==?\s*[^;\n]*opponentPick/,
  /opponentPick\s*[!=]==?\s*[^;\n]*myPick/,
];

/** Names that would only exist on a function deciding a result. */
const DECIDERS = [/\bdetermineWinner\b/, /\bcomputeResult\b/, /\bwhoWins\b/, /\bresolveCycle\b/];

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [full] : [];
  });
}

/** Comment lines are prose about the rule, not the rule being broken. */
function code(source: string): string {
  return source
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
    })
    .join('\n');
}

const FILES = sources(GAME_DIR).map((file) => ({
  name: relative(GAME_DIR, file).replaceAll('\\', '/'),
  code: code(readFileSync(file, 'utf8')),
}));

describe('the game layer is presentational', () => {
  it('found the sources it is meant to be checking', () => {
    // A rename that emptied this list would turn every assertion below green.
    expect(FILES.length).toBeGreaterThanOrEqual(8);
    expect(FILES.map((file) => file.name)).toContain('rps-arena-2d.tsx');
  });

  it.each(NETWORKING.map((pattern) => [String(pattern), pattern] as const))(
    'imports no networking (%s)',
    (_label, pattern) => {
      const offenders = FILES.filter((file) => pattern.test(file.code)).map((file) => file.name);
      expect(offenders).toStrictEqual([]);
    },
  );

  it('states no rule about which hand beats which', () => {
    const offenders = FILES.filter((file) => beatsTableIn(file.code)).map((file) => file.name);
    expect(offenders).toStrictEqual([]);
  });

  it.each(PICK_COMPARISON.map((pattern) => [String(pattern), pattern] as const))(
    'never compares the two picks (%s)',
    (_label, pattern) => {
      const offenders = FILES.filter((file) => pattern.test(file.code)).map((file) => file.name);
      expect(offenders).toStrictEqual([]);
    },
  );

  it.each(DECIDERS.map((pattern) => [String(pattern), pattern] as const))(
    'has no function that decides a result (%s)',
    (_label, pattern) => {
      const offenders = FILES.filter((file) => pattern.test(file.code)).map((file) => file.name);
      expect(offenders).toStrictEqual([]);
    },
  );

  it('reads outcomes off the view-state instead', () => {
    // The positive half of the rule: the files that show a result do so by
    // naming the server's field.
    const readers = FILES.filter((file) => /lastCycleResult|finalResult/.test(file.code)).map(
      (file) => file.name,
    );
    expect(readers).toContain('rps-result-sheet.tsx');
    expect(readers).toContain('rps-history-row.tsx');
  });

  it('starts no timers, so nothing ticks in a backgrounded app', () => {
    // The countdown takes `now` as a prop for this reason.
    const offenders = FILES.filter((file) =>
      /\bsetInterval\s*\(|\bsetTimeout\s*\(/.test(file.code),
    ).map((file) => file.name);
    expect(offenders).toStrictEqual([]);
  });
});
