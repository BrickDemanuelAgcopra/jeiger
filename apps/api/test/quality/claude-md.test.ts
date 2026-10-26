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

/**
 * One file per completed task (prod operator, 2026-10-22; TASK-148). A single
 * append-only `Completed_Tasks.md` conflicted between every pair of open PRs,
 * and each conflict cost a rebase, a cmp and a fresh verdict. These hold the
 * layout CLAUDE.md's "Task files" section describes, so a session working from
 * memory of the old file is told rather than silently recreating it.
 */
const COMPLETED_DIR = join(REPO_ROOT, 'docs', 'tasks', 'completed');
const ENTRY = /^- \[[x ]\] (TASK-[0-9]+[a-z0-9]*)(?=[ ·]|$)/;
const taskFiles = existsSync(COMPLETED_DIR)
  ? readdirSync(COMPLETED_DIR).filter((name) => name !== 'README.md')
  : [];

describe('completed tasks are one file per task', () => {
  it('has no root Completed_Tasks.md', () => {
    expect(
      existsSync(join(REPO_ROOT, 'Completed_Tasks.md')),
      'write docs/tasks/completed/TASK-###.md',
    ).toBe(false);
  });

  it('describes the layout in the root Task files section', () => {
    const section = rootText.slice(rootText.indexOf('## Task files'));
    expect(section).toContain('`docs/tasks/completed/TASK-###.md`');
  });

  it('has the task records', () => {
    expect(taskFiles.length).toBeGreaterThan(0);
  });

  it.each(taskFiles)('%s is named for a task and holds only that task', (name) => {
    const id = /^(TASK-[0-9]+[a-z0-9]*)\.md$/.exec(name)?.[1];
    expect(id, 'name it TASK-###.md').toBeDefined();
    const ids = readFileSync(join(COMPLETED_DIR, name), 'utf8')
      .split(/\r?\n/)
      .map((line) => ENTRY.exec(line)?.[1])
      .filter((found) => found !== undefined);
    expect(ids.length, 'a record starts with its `- [x] TASK-###` line').toBeGreaterThan(0);
    expect(new Set(ids)).toEqual(new Set([id]));
  });
});

/**
 * One file per open task (prod operator, 2026-10-25; TASK-169b). Every open
 * task was a line in `Pending_Tasks.md` and every PR added or ticked one, so
 * any two open PRs conflicted there, as they had on `Completed_Tasks.md`.
 * `Pending_Tasks.md` is now an index of Part headings with no task lines, and
 * each open task is `docs/tasks/pending/TASK-###.md`: its one `- [ ]` entry,
 * then `Part: <key>`, the key being an index heading up to its ` — `.
 */
const PENDING_INDEX = join(REPO_ROOT, 'Pending_Tasks.md');
const PENDING_DIR = join(REPO_ROOT, 'docs', 'tasks', 'pending');
const indexText = readFileSync(PENDING_INDEX, 'utf8');
const partKeys = new Set(
  [...indexText.matchAll(/^## (.+)$/gmu)].map((match) => (match[1] ?? '').split(' — ')[0]?.trim()),
);
const pendingFiles = existsSync(PENDING_DIR)
  ? readdirSync(PENDING_DIR).filter((name) => name !== 'README.md')
  : [];

describe('open tasks are one file per task', () => {
  it('lists no task in Pending_Tasks.md', () => {
    const lines = indexText.split(/\r?\n/).filter((line) => ENTRY.test(line));
    expect(lines, 'write docs/tasks/pending/TASK-###.md instead').toEqual([]);
  });

  it('describes the layout in the root Task files section', () => {
    const section = rootText.slice(rootText.indexOf('## Task files'));
    expect(section).toContain('`docs/tasks/pending/TASK-###.md`');
    expect(section).toContain('git mv');
  });

  it('has the open tasks', () => {
    expect(pendingFiles.length).toBeGreaterThan(0);
  });

  it.each(pendingFiles)('%s holds one open entry and names a Part of the index', (name) => {
    const id = /^(TASK-[0-9]+[a-z0-9]*)\.md$/.exec(name)?.[1];
    expect(id, 'name it TASK-###.md').toBeDefined();
    const lines = readFileSync(join(PENDING_DIR, name), 'utf8').split(/\r?\n/);
    expect(lines[0], 'line 1 is the `- [ ] TASK-###` entry').toMatch(/^- \[ \] TASK-/u);
    const ids = lines.map((line) => ENTRY.exec(line)?.[1]).filter((found) => found !== undefined);
    expect(ids).toEqual([id]);
    const part = lines.find((line) => line.startsWith('Part: '))?.slice('Part: '.length);
    expect(part, 'a `Part: <key>` line').toBeDefined();
    expect([...partKeys], `"${String(part)}" is not a heading of Pending_Tasks.md`).toContain(part);
  });
});
