/**
 * P28 acceptance criterion: **axe checks pass on auth pages.**
 *
 * CLAUDE.md asks for WCAG 2.1 AA. `@axe-core/playwright` is run against every
 * auth page plus the home feed, restricted to the WCAG A and AA rule sets —
 * axe's "best practice" rules are opinions rather than the standard, and
 * failing a build on an opinion teaches people to disable the check.
 *
 * ## axe is a floor, not a ceiling
 *
 * Automated tooling catches roughly a third of real accessibility problems. The
 * three things it cannot check are asserted by hand below: that the skip link
 * exists and points at something, that focus is visible, and that every page
 * has exactly one `<h1>`.
 *
 * ## One rule is tracked separately
 *
 * `color-contrast` is excluded from the blocking assertion and asserted in its
 * own test at the bottom of this file, because P28 measured a genuine WCAG 2.1
 * AA violation in the light theme's ember pair on `/login` (bone on the primary
 * button 4.15:1, the body link 3.98:1, both `--color-ember-600`). The owner
 * chose the darker orange on 2026-10-21 (ADR-012 §6, "The darker orange";
 * PRD §12 q1234): the light `brand` and `link` are `ember-700`, and that test,
 * a `test.fail()` until then, now asserts the pair passes.
 *
 * axe cannot finish the job on glass: the specular rim is a pseudo-element and
 * the lens a background image, so text on a glass panel or plate comes back as
 * "needs review" (`pseudoContent`, `bgGradient`), never as a verdict. The
 * canvas glow under the glass is a baked raster since TASK-117u4 (`.jg-glow`,
 * `packages/ui/src/styles/tokens.css`), which axe names `bgImage` where the
 * gradient it replaced was `bgGradient`: the same glow, the same reason. Those
 * pairs are computed from the tokens in
 * `docs/evidence/task-117u-glass-final/contrast.mjs` instead; the test holds
 * that glass is the **only** reason axe leaves a node unmeasured.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
/* oxlint-disable no-await-in-loop -- each iteration navigates the *same* page
   object, so the awaits are sequential by necessity: `Promise.all` would race
   several `goto` calls against one browser tab. */

/**
 * Every page reachable signed out.
 *
 * P29 added the search page, which is the one worth naming: it holds a
 * combobox, a filter panel of toggle buttons, and a map whose pins are real
 * buttons in a real list — three patterns that are easy to build inaccessibly
 * and whose failures axe *can* detect.
 *
 * The listing pages are not here: they need a seeded business, and a suite that
 * skipped its accessibility check whenever a database was absent would be a
 * check nobody could rely on. `business.spec.ts` covers them where the fixture
 * exists, and this sweep covers everything that needs no data.
 */
const PAGES = [
  ['/login', 'sign in'],
  ['/register', 'register'],
  ['/register/phone', 'register by phone'],
  ['/verify-email', 'verify email'],
  ['/password/forgot', 'forgot password'],
  ['/password/reset?token=example', 'reset password'],
  ['/', 'home feed'],
  ['/search', 'search'],
  ['/search?q=tea&openNow=true', 'search with filters'],
  // P51. The browse page needs no seeded data; group pages are swept in groups.spec.ts.
  ['/groups', 'browse groups'],
  ['/talk', 'the Talk forum board'],
  ['/talk/new', 'start a Talk thread'],
  /*
   * P30's pages that need no seeded data.
   *
   * The four emailed-link pages render a form around a token they do not
   * validate, so an obviously fake one is enough — and is what somebody with an
   * expired link sees. The two placeholders render for any id.
   */
  ['/auth/verify-email/example-token-value-0123456789', 'verify email by path'],
  ['/auth/reset-password/example-token-value-0123456789', 'reset password by path'],
  ['/account/restore/example-token-value-0123456789', 'restore account'],
  ['/account/email/example-token-value-0123456789', 'confirm email change'],
  ['/i/11111111-2222-4333-8444-555555555555', 'invitation link without a token'],
  ['/play/11111111-2222-4333-8444-555555555555', 'play link, signed out'],
  /*
   * P85f's survey pages. `/survey` with no token renders the "not valid"
   * sentence — which is what somebody who mistyped a texted link sees, and is
   * therefore a real state rather than a stub — and the thank-you page reads
   * nothing at all.
   */
  ['/survey', 'survey link with no token'],
  ['/survey/thanks', 'survey thank you'],
  // P94a · the plan screen is public (a price list is read before registering).
  ['/plans', 'plans'],
] as const;

/** WCAG 2.1 A and AA. Not `best-practice` — see the header. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/**
 * Tracked by its own test below rather than blocking every page.
 *
 * Exactly one rule, named, with the reason in the header. A list that could
 * grow silently would be the thing this comment exists to prevent.
 */
const TRACKED_SEPARATELY = ['color-contrast'];

test.describe('accessibility', () => {
  for (const [route, name] of PAGES) {
    test(`${name} (${route}) has no axe violations`, async ({ page }) => {
      await page.goto(route, { waitUntil: 'networkidle' });

      const { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .disableRules(TRACKED_SEPARATELY)
        .analyze();

      expect(
        violations,
        violations
          .map(
            (violation) =>
              `${violation.id} (${violation.impact}): ${violation.help}\n` +
              violation.nodes.map((node) => `    ${node.html}`).join('\n'),
          )
          .join('\n'),
      ).toEqual([]);
    });
  }

  test('the skip link is first, reachable and points at real content', async ({ page }) => {
    /*
     * WCAG 2.4.1 Bypass Blocks. A skip link whose target does not exist
     * announces a bypass that does nothing — worse than having none.
     *
     * Asserted structurally rather than by pressing Tab: Safari only tabs to
     * links when "Press Tab to highlight each item on a webpage" is enabled,
     * which is **off by default**, so a `keyboard.press('Tab')` check passes in
     * Chromium and fails in WebKit for a reason that is a browser preference
     * rather than a defect in this app. What matters — and what holds in every
     * browser and for every screen reader — is that the link is the first
     * focusable thing in the document, that focusing it reveals it, and that
     * its target exists.
     */
    await page.goto('/login');

    const first = page.locator('a, button, input, select, textarea, [tabindex]').first();
    await expect(first).toHaveAttribute('href', '#main-content');

    await first.focus();
    // Hidden until focused, then visible — that is what `.jg-skip-link` does.
    await expect(first).toBeVisible();
    await expect(first).toBeFocused();

    await expect(page.locator('#main-content')).toHaveCount(1);
  });

  test('every page has exactly one h1', async ({ page }) => {
    // One load per page, ~20 pages: the default 30 s ran out on a loaded CI box
    // at a different page each attempt (run 44811394873, TASK-237).
    test.setTimeout(PAGES.length * 5_000);
    // Axe checks heading *order*, not that a page has a single top-level
    // heading — which is what a screen-reader user navigates by.
    for (const [route] of PAGES) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('h1'), `h1 count on ${route}`).toHaveCount(1);
    }
  });

  test('focus is visible on the sign-in form', async ({ page }) => {
    // WCAG 2.4.7. Preflight removes the UA outline; `globals.css` puts one back.
    await page.goto('/login');

    const email = page.getByLabel(/email/iu);
    await email.focus();

    const outline = await email.evaluate((node) => {
      const style = globalThis.getComputedStyle(node);
      return `${style.outlineStyle} ${style.outlineWidth}`;
    });

    expect(outline).not.toContain('none');
  });

  test('every form control has an accessible name', async ({ page }) => {
    await page.goto('/register');

    const inputs = page.locator('input:not([type=hidden])');
    const count = await inputs.count();
    expect(count).toBeGreaterThan(0);

    for (let index = 0; index < count; index += 1) {
      const name = await inputs.nth(index).evaluate((node) => {
        const input = node as HTMLInputElement;
        const label = input.labels?.[0]?.textContent?.trim();
        return label ?? input.getAttribute('aria-label') ?? '';
      });
      expect(name.length, `control ${index} on /register has no label`).toBeGreaterThan(0);
    }
  });
});

/**
 * The palette's contrast, kept visible (P28; closed by the owner's darker
 * orange, TASK-117u4). No contrast violation on `/login` in the light theme,
 * and every node axe could not measure is unmeasured because of the glass —
 * for `bgImage`, checked against what is actually painted behind the node.
 */
const GLASS_NEEDS_REVIEW = new Set(['bgGradient', 'bgImage', 'pseudoContent']);

test.describe('design-system contrast', () => {
  test('the light brand and link colours meet WCAG AA contrast', async ({ page }) => {
    // Since TASK-117s a first visit is dark, so the light theme is chosen the
    // way a visitor chooses it.
    await page.addInitScript(() => localStorage.setItem('jg-theme', 'light'));
    await page.goto('/login', { waitUntil: 'networkidle' });

    const { violations, incomplete } = await new AxeBuilder({ page })
      .withTags(TAGS)
      .withRules(TRACKED_SEPARATELY)
      .analyze();
    const failed = checks(violations);
    expect(failed, describeChecks(failed)).toEqual([]);
    const unmeasured = checks(incomplete);
    const unexplained = unmeasured.filter(
      (check) => !GLASS_NEEDS_REVIEW.has(check.data?.messageKey ?? ''),
    );
    expect(unexplained, describeChecks(unexplained)).toEqual([]);

    // `bgImage` is excused only where the image behind the text is the baked
    // glow or a glass plate: an image behind text anywhere else is a ground
    // nobody computed, and fails here.
    const imageTargets = [
      ...new Set(
        unmeasured
          .filter((check) => check.data?.messageKey === 'bgImage')
          .map((check) => check.target),
      ),
    ];
    const foreignImages = await page.evaluate(imagesBehindOutsideGlass, imageTargets);
    expect(foreignImages, foreignImages.join('; ')).toEqual([]);
  });
});

/**
 * For each selector, every element (or `::before`/`::after`) whose background
 * image covers the node's centre and is neither the baked glow (`.jg-glow`,
 * TASK-117u4) nor a glass surface (`.jg-glass`, inside one included) — or the
 * selector itself when no image covers it at all, since axe said one did.
 * Found by geometry, not hit-testing: the glow layer is `pointer-events: none`,
 * which `elementsFromPoint` skips. Runs in the page.
 */
function imagesBehindOutsideGlass(selectors: readonly string[]): string[] {
  // axe's `bgImage` is an image (`url(…)`); a gradient is its `bgGradient`.
  const painters: { element: Element; label: string; box: () => DOMRect }[] = [];
  for (const element of document.querySelectorAll('*')) {
    for (const pseudo of [null, '::before', '::after'] as const) {
      const style = getComputedStyle(element, pseudo);
      if (!style.backgroundImage.includes('url(') || style.display === 'none') continue;
      const fixed = pseudo !== null && style.position === 'fixed';
      painters.push({
        element,
        label: `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}${pseudo ?? ''}`,
        box: () =>
          fixed ? new DOMRect(0, 0, innerWidth, innerHeight) : element.getBoundingClientRect(),
      });
    }
  }
  const foreign: string[] = [];
  for (const selector of selectors) {
    const node = document.querySelector(selector);
    if (!node) {
      foreign.push(`${selector}: not found`);
      continue;
    }
    node.scrollIntoView({ block: 'center' });
    const at = node.getBoundingClientRect();
    const x = at.left + at.width / 2;
    const y = at.top + at.height / 2;
    const covering = painters.filter(({ element, box }) => {
      const b = box();
      return element !== node && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
    });
    if (covering.length === 0) foreign.push(`${selector}: no background image behind it`);
    for (const { element, label } of covering) {
      if (element.closest('.jg-glow, .jg-glass') === null)
        foreign.push(`${selector}: over ${label}`);
    }
  }
  return foreign;
}

/** One row per check axe ran on a node: where, and the reason it gave. */
interface AxeCheck {
  target: string;
  data: { messageKey?: string } | null;
}

/** The shape of axe's violation and incomplete lists that `checks` reads. */
type AxeEntries = readonly {
  nodes: readonly {
    target: readonly unknown[];
    any: readonly { data: unknown }[];
    all: readonly { data: unknown }[];
  }[];
}[];

function checks(list: AxeEntries): AxeCheck[] {
  return list.flatMap((entry) =>
    entry.nodes.flatMap((node) =>
      [...node.any, ...node.all].map((check) => ({
        target: node.target.join(' '),
        data: check.data as AxeCheck['data'],
      })),
    ),
  );
}

function describeChecks(list: readonly AxeCheck[]): string {
  return list.map((check) => `${check.target}: ${JSON.stringify(check.data)}`).join('\n');
}
