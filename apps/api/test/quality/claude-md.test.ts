/**
 * The root CLAUDE.md is loaded into every Claude Code session, whole.
 *
 * By TASK-087f it had grown to 1,565 lines (~38k tokens) because every task
 * appended its lessons to it — a per-session tax paid whether or not the
 * session touched the module a lesson was about, and long enough that a rule
 * could get lost. The per-module patterns now live in `.claude/rules/*.md`,
 * each with `paths:` frontmatter so it loads only when matching files are
 * touched. This test keeps it that way: a budget on the root file, and every
 * rule file scoped and listed in the root's Pattern library table (a file the
 * table does not name is one nobody knows to read when a task spans areas).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = join(process.cwd(), '..', '..');
const ROOT_FILE = join(REPO_ROOT, 'CLAUDE.md');
const RULES_DIR = join(REPO_ROOT, '.claude', 'rules');
const MAX_ROOT_LINES = 250;

const rootText = readFileSync(ROOT_FILE, 'utf8');
const ruleFiles = existsSync(RULES_DIR)
  ? readdirSync(RULES_DIR).filter((name) => name.endsWith('.md'))
  : [];

function pathsOf(text: string): string[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match?.[1]) return [];
  const block = /^paths:\s*\r?\n((?:\s+-\s+.+\r?\n?)+)/m.exec(match[1]);
  if (!block?.[1]) return [];
  return block[1]
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s+-\s+/, '')
        .trim()
        .replace(/^"|"$/g, ''),
    )
    .filter((glob) => glob.length > 0);
}

describe('CLAUDE.md stays small enough to load every session', () => {
  it(`keeps the root file within ${MAX_ROOT_LINES} lines`, () => {
    const lines = rootText.split(/\r?\n/).length;
    expect(lines, 'move module-specific patterns into .claude/rules/<area>.md').toBeLessThanOrEqual(
      MAX_ROOT_LINES,
    );
  });

  it('has at least one path-scoped rule file', () => {
    expect(ruleFiles.length).toBeGreaterThan(0);
  });

  it.each(ruleFiles)('%s is scoped by paths: frontmatter', (name) => {
    const globs = pathsOf(readFileSync(join(RULES_DIR, name), 'utf8'));
    // A rule file without `paths:` loads at startup — the cost this split removed.
    expect(globs.length).toBeGreaterThan(0);
  });

  it.each(ruleFiles)('%s is listed in the root Pattern library table', (name) => {
    expect(rootText).toContain(`\`${name}\``);
  });

  it('lists no rule file that does not exist', () => {
    const listed = [...rootText.matchAll(/^\| `([\w-]+\.md)`/gm)].map((m) => m[1]);
    expect(listed.length).toBeGreaterThan(0);
    for (const name of listed) expect(ruleFiles).toContain(name);
  });
});
