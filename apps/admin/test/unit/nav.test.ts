/**
 * The §40 navigation catalogue, against feature map §40 itself.
 *
 * ## Why this test is the important one in this app
 *
 * `src/lib/nav.ts` is a hand-transcribed copy of a table in
 * `docs/jeiger-feature-map.md`: twenty-eight sections and about two hundred
 * nodes, filled in across twenty-odd tasks between now and TASK-105. A
 * transcription that nobody checks is a transcription that drifts — a section
 * renamed in the document and not here, or a sub-item quietly dropped — and the
 * symptom would be a console that is missing a screen nobody notices is missing.
 *
 * So this reads the document, parses the tree out of it, and compares. The
 * failure message names the section and the label, because "nav.ts is wrong" is
 * not something anybody can act on at 200 nodes.
 *
 * CLAUDE.md: "If scope changes: update the feature map first, then PRD and PDD,
 * then code." This test is what makes the first half of that sentence load-
 * bearing.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  DASHBOARD_PATH,
  NAV_NODES,
  NAV_SECTIONS,
  navNodeAt,
  navNodeForSegments,
  navSectionOf,
  navTrail,
  slugify,
  THIS_TASK,
} from '../../src/lib/nav';

/** `docs/jeiger-feature-map.md`, from the repository root. */
const FEATURE_MAP = resolve(import.meta.dirname, '../../../../docs/jeiger-feature-map.md');

/**
 * §40's fenced block, as `{ section: [children] }`.
 *
 * The document writes one section per line, children separated by `├`:
 *
 * ```
 * Users            ├ Consumers ├ Business Owners/Staff ├ …
 * ```
 *
 * Parsing it rather than restating it is the whole point — a restated copy
 * would be a third place to keep in step.
 */
function sectionsFromDocument(): { label: string; children: string[] }[] {
  const markdown = readFileSync(FEATURE_MAP, 'utf8');

  const heading = markdown.indexOf('## 40. JEIGER Super Admin Navigation');
  expect(heading, 'feature map §40 has moved or been renamed').toBeGreaterThan(-1);

  const open = markdown.indexOf('```', heading);
  const close = markdown.indexOf('```', open + 3);
  const block = markdown.slice(open + 3, close);

  return block
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [first, ...rest] = line.split('├');
      return {
        label: (first ?? '').trim(),
        children: rest.map((child) => child.trim()).filter((child) => child.length > 0),
      };
    });
}

const documented = sectionsFromDocument();

describe('the §40 catalogue', () => {
  it('parses a tree out of the document at all', () => {
    // If the document's format changes, everything below would pass vacuously.
    expect(documented.length).toBeGreaterThan(20);
    expect(documented.flatMap((section) => section.children).length).toBeGreaterThan(150);
  });

  it('has exactly the sections the document lists, in the document order', () => {
    expect(NAV_SECTIONS.map((section) => section.label)).toEqual(
      documented.map((section) => section.label),
    );
  });

  it.each(documented)('$label has exactly the sub-items the document lists', (section) => {
    const catalogued = NAV_SECTIONS.find((entry) => entry.label === section.label);
    expect(catalogued, `${section.label} is missing from nav.ts`).toBeDefined();
    expect(catalogued?.children.map((child) => child.label)).toEqual(section.children);
  });

  it('derives every path from the label, with no hand-written exceptions', () => {
    for (const section of NAV_SECTIONS) {
      const expected =
        section.label === 'Dashboard' ? DASHBOARD_PATH : `/${slugify(section.label)}`;
      expect(section.path, `${section.label} has a hand-written path`).toBe(expected);

      for (const child of section.children) {
        const prefix = section.path === DASHBOARD_PATH ? '' : section.path;
        expect(child.path).toBe(`${prefix}/${slugify(child.label)}`);
      }
    }
  });

  it('gives every node a task, and marks built exactly when it is this one', () => {
    for (const node of NAV_NODES) {
      expect(node.task, `${node.label} has no task`).toMatch(/^TASK-\d{3}$/u);
      expect(node.built).toBe(node.task === THIS_TASK);
    }
  });

  it('builds Dashboard, Users and System in this task, and nothing else', () => {
    // The prompt's scope, stated as an assertion. A section that quietly became
    // "built" without a page would otherwise only show up as a 404.
    expect(NAV_SECTIONS.filter((section) => section.built).map((section) => section.label)).toEqual(
      ['Dashboard', 'Users', 'System'],
    );
  });

  it('leaves Experiments to TASK-105, which is the placeholder the prompt asks for', () => {
    const experiments = navNodeAt('/system/experiments');
    expect(experiments?.task).toBe('TASK-105');
    expect(experiments?.built).toBe(false);
  });

  it('gives no two nodes the same path', () => {
    const paths = NAV_NODES.map((node) => node.path);
    expect(new Set(paths).size, 'two §40 labels slugify to the same path').toBe(paths.length);
  });

  it('resolves a catch-all segment list, and nothing else', () => {
    expect(navNodeForSegments(['system', 'cron'])?.label).toBe('Cron');
    expect(navNodeForSegments(['system'])?.label).toBe('System');
    // A path the catalogue does not know must stay a 404 — see the catch-all.
    expect(navNodeForSegments(['system', 'nope'])).toBeUndefined();
    expect(navNodeForSegments(['nope'])).toBeUndefined();
  });

  it('finds the section a path belongs to, without the dashboard swallowing everything', () => {
    // `/` is a prefix of every path, so a naive `startsWith` would make the
    // Dashboard the open section on every screen.
    expect(navSectionOf('/system/cron')?.label).toBe('System');
    expect(navSectionOf('/users/consumers')?.label).toBe('Users');
    expect(navSectionOf(DASHBOARD_PATH)?.label).toBe('Dashboard');
    expect(navSectionOf('/nope')).toBeUndefined();
  });

  it('builds a trail of at most the section and the node', () => {
    expect(navTrail('/system/cron').map((node) => node.label)).toEqual(['System', 'Cron']);
    expect(navTrail('/system').map((node) => node.label)).toEqual(['System']);
    // A user id under `/users` is not a node, so it contributes no crumb.
    expect(navTrail('/users/11111111-1111-4111-8111-111111111111').map((n) => n.label)).toEqual([
      'Users',
    ]);
  });

  it('names a permission or `null`, never a role', () => {
    for (const node of NAV_NODES) {
      if (node.permission === null) continue;
      expect(node.permission, `${node.label} names something that is not a permission`).toMatch(
        /^permission\./u,
      );
    }
  });

  it('lets every internal role see the Dashboard and Health', () => {
    // The two nodes that must not require a permission: one is where every
    // operator lands, and the other answers "is the platform up".
    expect(navSectionOf(DASHBOARD_PATH)?.permission).toBeNull();
    expect(navNodeAt('/system/health')?.permission).toBeNull();
  });
});

describe('slugify', () => {
  it('drops ampersands rather than spelling them', () => {
    expect(slugify('Trust & Safety')).toBe('trust-safety');
    expect(slugify('RSVPs & Attendance')).toBe('rsvps-attendance');
  });

  it('collapses punctuation to single hyphens and trims the ends', () => {
    expect(slugify('Card Actions (Likes/Wishlists/Ratings/Gifts)')).toBe(
      'card-actions-likes-wishlists-ratings-gifts',
    );
    expect(slugify('Q&A')).toBe('q-a');
    expect(slugify('No-shows')).toBe('no-shows');
  });
});
