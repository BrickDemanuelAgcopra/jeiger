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

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  BUILT_TASKS,
  DASHBOARD_PATH,
  NAV_NODES,
  NAV_SECTIONS,
  navNodeAt,
  navNodeForSegments,
  navSectionOf,
  navTrail,
  slugify,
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

  it('gives every node a task, and marks built exactly when that task has shipped', () => {
    for (const node of NAV_NODES) {
      // The optional letter is `Pending_Tasks.md`'s own split convention
      // (`TASK-###a/b/c`): a node whose feature is built by one half of a split
      // task must be able to name that half, or it names a task nobody will do.
      expect(node.task, `${node.label} has no task`).toMatch(/^TASK-\d{3}[a-z]?$/u);
      expect(node.built).toBe(BUILT_TASKS.includes(node.task));
    }
  });

  it('builds the twenty-seven sections TASK-032 through TASK-095 add, and P31’s three, and nothing else', () => {
    /*
     * The prompt's scope, stated as an assertion. A section that quietly became
     * "built" without pages would otherwise only show up as a 404 — and one
     * that quietly stopped being built would only show up as a placeholder
     * where a console used to be, which is worse.
     */
    expect(NAV_SECTIONS.filter((section) => section.built).map((section) => section.label)).toEqual(
      [
        'Dashboard',
        'Users',
        'Profiles',
        'Businesses',
        'Home Feed',
        // P55 · §40's three community sections.
        'Groups',
        'Events',
        // P64 · §40's Games section.
        'Games',
        'RSVPs & Attendance',
        // P74 · §40's Dating section.
        'Dating',
        'Content',
        // P95 · the Phase 4 consoles.
        'Social',
        'Discovery',
        // P84d · §40's AI section, retasked here from TASK-095 by P84a.
        'AI',
        'Services Marketplace',
        'Restaurants',
        'Advertising',
        // P101f · built around the three children P82b and P100g shipped early.
        'Enterprise & Networks',
        'Subscriptions',
        // P92e · §40's Monetization section, over TASK-092a–d's routes.
        'Monetization',
        // P95 · built around the five children P76 and P77 shipped early.
        'Money',
        'Trust & Safety',
        'Notifications',
        // P90c · §40's CMS section, over P90a's `/admin/cms`.
        'CMS',
        // P89c · §40's Analytics section, over P89a's read models.
        'Analytics',
        'Locations',
        // P91d · §40's Integrations section, over P91a–c's routes.
        'Integrations',
        'System',
      ],
    );
  });

  it('leaves the children whose features do not exist to the tasks that build them', () => {
    /*
     * A section is rarely all one prompt's work, and the failure this guards
     * against is silent: a child inheriting `TASK-032` from its section renders
     * an empty table, and an empty moderation table reads as "nobody has ever
     * posted anything" rather than as "this is not built".
     */
    const unbuiltChildren = NAV_SECTIONS.filter((section) => section.built).flatMap((section) =>
      section.children.filter((child) => !child.built).map((child) => [child.path, child.task]),
    );

    expect(Object.fromEntries(unbuiltChildren)).toEqual({
      /*
       * P55's six §40 children whose *features* were somebody else's are now
       * none: five shipped at P86c (Events ▸ Paid and the four RSVPs &
       * Attendance screens, once `RSVP-2`..`RSVP-4` had an API to read) and
       * `/events/templates` shipped at P87b with `EVT-10`'s blueprints. Each
       * would otherwise have been an empty table claiming nothing has ever
       * happened.
       */
      // `/dating/bee-experiments` left this map at P105d: Bee's console over
      // `/admin/dating/bee` and the experiments it runs under.
      // `/ai/receptionist-host` left this map at P99d: TASK-099a–c built the
      // phone system, and the node explains its rows and its providers.
      // `/content/talk` left this map at P88f: P88b's `/admin/forum` answers it.
      // `/content/comments` left it at P95: the comment and discussion cases.
      /*
       * P95 · the Phase 4 sections' children whose features are Phase 5's:
       * `SOC-3`'s calls, `RST-2`'s front of house and floor plans, `RST-3`'s
       * menus, and `ADS-3`'s enterprise ads, audience rules and offline
       * attribution — all built now.
       */
      // `/social/calls` left this map at P104c: the rules, the provider's status,
      // outcome and quality figures, and one call by id for a `call` case.
      // `/restaurants/guest-manager` and `/restaurants/tables-floor-plans` left this map at P97d:
      // each explains the `guest_manager` grant and edits its `guest_manager.*` rows.
      // `/restaurants/menus-ordering` left it at P98c: the registry and Menu Vision's rows.
      // `/advertising/enterprise-ads`, `/audiences` and `/attribution` left this map at P101j:
      // the contract manager, the audience rules and creative queue, and the offline figures.
      // `/subscriptions/lifetime-plans` left this map at P92e: TASK-092b's
      // lifetime plans exist, and the node is a view of the plan builder.
      /*
       * P92e · Monetization is built (Revenue Streams, Dynamic Pricing and
       * P91d's API Plans & Metering); its other seven children are the tasks
       * whose features they are. The auction left this map at P95, virtual goods at P102d (the economy console over
       * `/admin/coin-packs`), the Certified Partner Program at P106f,
       * Partnerships/Affiliates with Commissions & Rev-Share at P106l, and
       * Data Licensing at P106m, and White-label Brands at P107e (the tenant
       * manager; its SDK half is TASK-107j's, beside API Plans & Metering).
       */
      /*
       * `/trust-safety/spam-fraud-deception` left this map at P85e: the nine
       * detectors exist and `/admin/trust/detections` answers six routes, so
       * the node is built rather than promised.
       */
      // `/notifications/campaigns` left this map at P90c: the in-app announcements
      // console is built, and email/push campaigns are a `PlannedPanel` on it
      // naming TASK-090d and PRD §12 q731.
      // `/system/experiments` left it at P105d: the manager over `/admin/experiments`.
    });
  });

  it('names every built child of a section that is not itself built', () => {
    /*
     * The mirror of the assertion above: a child whose *feature* shipped ahead
     * of its section's console. Written at P85e for Restaurants ▸ Surveys, and
     * the first thing it established is that this is **not** unusual — Money
     * has five and Enterprise & Networks one, because a section is a document's
     * grouping and a prompt's scope is a feature.
     *
     * It is worth pinning for the reason its sibling above is: a child with a
     * `task:` its six neighbours lack looks like an oversight to whoever reads
     * `nav.ts` next, and "tidying" it would unbuild a finished console. The
     * list only ever grows by somebody deciding it should.
     */
    const builtOrphans = NAV_SECTIONS.filter((section) => !section.built).flatMap((section) =>
      section.children.filter((child) => child.built).map((child) => [child.path, child.task]),
    );

    expect(Object.fromEntries(builtOrphans)).toEqual({
      /*
       * P101f built Enterprise & Networks around Sponsors (P82b) and Pro
       * Networks and Segments (P100g), which keep the tasks that built them and
       * are no longer orphans.
       */
      /*
       * P95 left this map with one entry. Money's five (P76, P77), Restaurants ▸
       * Surveys (P85e) and Advertising ▸ Boosts/Spotlights (P87e) each shipped
       * ahead of a section TASK-095 has now built around them; they keep the
       * task that built them, and are no longer orphans.
       */
    });
  });

  it('leaves nothing unbuilt but open Phase-5 work once Phase 4 is built (P95)', () => {
    /*
     * TASK-095's acceptance: "remaining Phase-5 items marked planned". Read
     * from the open task files rather than restated, so a node naming a task
     * that is not Phase 5 — or one that has since been completed without
     * building the node — fails here instead of promising a screen nobody owns.
     * Since TASK-169b an open task is `docs/tasks/pending/TASK-###.md`, and a
     * Phase 5 one says `Part: Part F`.
     */
    const pendingDir = resolve(import.meta.dirname, '../../../../docs/tasks/pending');
    const files = readdirSync(pendingDir).filter((name) => /^TASK-.*\.md$/u.test(name));
    // A split task keeps its letter (`TASK-097c`): without it, an open 097b
    // would vouch for a node naming the completed 097.
    const openPhase5 = new Set(
      files
        .map((name) => readFileSync(resolve(pendingDir, name), 'utf8'))
        .filter((text) => /^Part: Part F$/mu.test(text))
        .map((text) => /^- \[ \] (TASK-\d{3}[a-z0-9]*) /u.exec(text)?.[1]),
    );
    // The directory was read. Not a count of Part F files: Part F empties as
    // Phase 5 closes (TASK-108 left only its production half, 108b), and a
    // floor would fail the task that closes the last one rather than a
    // misread directory — an unbuilt node below is what needs an open task.
    expect(files.length, 'docs/tasks/pending could not be read').toBeGreaterThan(0);

    const unbuilt = NAV_NODES.filter((node) => !node.built);
    // P107e built the last one, White-label Brands: every §40 node is a
    // console now. A node added later must still name an open Phase 5 task.
    expect(unbuilt).toEqual([]);
    for (const node of unbuilt) {
      expect(openPhase5.has(node.task), `${node.path} names ${node.task}`).toBe(true);
    }
  });

  it('builds Experiments and Bee/Experiments under TASK-105, asking the keys their routes ask (P105d)', () => {
    const experiments = navNodeAt('/system/experiments');
    expect(experiments?.task).toBe('TASK-105');
    expect(experiments?.built).toBe(true);
    expect(experiments?.permission).toBe('permission.flag.read');
    const bee = navNodeAt('/dating/bee-experiments');
    expect(bee?.task).toBe('TASK-105');
    expect(bee?.built).toBe(true);
    expect(bee?.permission).toBe('permission.dating.read');
  });

  it('has a route file for every built node, so none of them lands on the catch-all', () => {
    /*
     * The catch-all renders "this page is missing" for a node that claims to be
     * built, which is the right thing to *show* — but it is a runtime symptom
     * of a build-time mistake, and a renamed §40 label silently changes a slug.
     * This is the check that turns that into a failing test.
     *
     * A dynamic sibling counts: `/users/consumers` is answered by
     * `users/[entry]/page.tsx`, which resolves the cohort catalogue before
     * falling through to an account lookup. Seven cohort directories would
     * also have worked, at the cost of seven files whose only content is a
     * sentence — so the check asks what Next would resolve, not what is
     * literally named.
     */
    const missing = NAV_NODES.filter((node) => node.built)
      .filter((node) => !hasRoute(node.path))
      .map((node) => node.path);

    expect(missing).toEqual([]);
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

/** `src/app/(admin)`, from this file. */
const APP_DIR = resolve(import.meta.dirname, '../../src/app/(admin)');

/**
 * Whether Next would resolve a path to a page, statically or dynamically.
 *
 * Static first, because that is what Next does; then any `[segment]` directory
 * beside it, which is how the Users cohorts are served.
 */
function hasRoute(path: string): boolean {
  if (path === DASHBOARD_PATH) return existsSync(resolve(APP_DIR, 'page.tsx'));

  const segments = path.slice(1).split('/');
  if (existsSync(resolve(APP_DIR, ...segments, 'page.tsx'))) return true;

  const parent = resolve(APP_DIR, ...segments.slice(0, -1));
  if (!existsSync(parent)) return false;

  return readdirSync(parent, { withFileTypes: true }).some(
    (entry) =>
      entry.isDirectory() &&
      entry.name.startsWith('[') &&
      // A catch-all is not a route file: `[...section]` is the placeholder
      // renderer, and counting it would make this test pass for every node in
      // §40 — which is exactly the failure it exists to catch.
      !entry.name.startsWith('[...') &&
      !entry.name.startsWith('[[') &&
      existsSync(resolve(parent, entry.name, 'page.tsx')),
  );
}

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
