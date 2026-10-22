import { expect, test, type Page } from '@playwright/test';

/**
 * TASK-117v (ADR-012 §6, "When the reader asks for less glass"): with
 * `forced-colors: active`, `prefers-contrast: more` or
 * `prefers-reduced-transparency: reduce`, the sign-in card and its controls —
 * glass everywhere else — have no backdrop filter and an opaque background,
 * the specular rim and the baked frame are gone, and the canvas glows are
 * gone too.
 *
 * Playwright's `emulateMedia` takes `forcedColors` and `contrast`; it has no
 * `reducedTransparency` (1.64.0's types), so that one is emulated through the
 * Chrome DevTools Protocol, Chromium only, and the spec first proves the query
 * matches. No API or database is needed: `/login` renders signed out.
 */

test.skip(({ browserName }) => browserName !== 'chromium', 'CDP media emulation is Chromium-only');

interface Glass {
  backdrop: string;
  background: string;
  image: string;
  rim: string;
  /** The baked frame (`jg-glass-frame*`, TASK-117u4): its inner light, drop and rim. */
  frame: string;
}

/**
 * The computed glass of the sign-in card (`<main>` itself), a glass control in
 * it, and the header's glass if the page has one — card first.
 */
async function glassOf(page: Page): Promise<Glass[]> {
  await expect(page.locator('main.jg-glass')).toBeVisible();
  return page.evaluate(() =>
    [
      document.querySelector('main.jg-glass'),
      document.querySelector('main .jg-glass-control'),
      document.querySelector('header.jg-glass, header .jg-glass'),
    ]
      .filter((element): element is Element => element !== null)
      .map((element) => {
        const style = getComputedStyle(element);
        return {
          backdrop: style.backdropFilter,
          background: style.backgroundColor,
          image: style.backgroundImage,
          rim: getComputedStyle(element, '::before').display,
          frame: style.borderImageSource,
        };
      }),
  );
}

/** Opaque: no `/ alpha` under 1 and no `rgba(…, a<1)` / `transparent`. */
function isOpaque(colour: string): boolean {
  if (colour === 'transparent') return false;
  const slash = /\/\s*([\d.]+)\s*\)$/.exec(colour);
  if (slash) return Number(slash[1]) >= 1;
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(colour);
  if (rgba) return Number(rgba[1]) >= 1;
  return true;
}

async function backdropHidden(page: Page): Promise<{ body: string; layer: string | null }> {
  return page.evaluate(() => {
    const layer = document.querySelector('[data-slot="glass-backdrop"]');
    return {
      body: getComputedStyle(document.body).backgroundImage,
      layer: layer === null ? null : getComputedStyle(layer).display,
    };
  });
}

test('the glass is glass by default, so the checks below can fail', async ({ page }) => {
  await page.goto('/login');
  const glass = await glassOf(page);
  expect(glass.length).toBeGreaterThanOrEqual(2);
  for (const panel of glass) {
    expect(isOpaque(panel.background), panel.background).toBe(false);
  }
  // The sign-in card is in the flow: no blur since TASK-117u4, its inner
  // light, drop and rim the baked frame at the floating depth.
  expect(glass[0]!.frame).toContain('glass-frame-float');
  expect((await backdropHidden(page)).layer).toBe('block');
});

for (const [name, emulate] of [
  ['forced-colors: active', (page: Page) => page.emulateMedia({ forcedColors: 'active' })],
  ['prefers-contrast: more', (page: Page) => page.emulateMedia({ contrast: 'more' })],
  [
    'prefers-reduced-transparency: reduce',
    async (page: Page) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
      });
    },
  ],
] as const) {
  test(`${name}: an opaque sign-in card and header, no blur, no rim`, async ({ page }) => {
    await emulate(page);
    await page.goto('/login');
    const query = `(${name})`;
    expect(await page.evaluate((q) => matchMedia(q).matches, query)).toBe(true);
    const glass = await glassOf(page);
    expect(glass.length).toBeGreaterThanOrEqual(2);
    for (const panel of glass) {
      expect(panel.backdrop).toBe('none');
      expect(panel.image).toBe('none');
      expect(panel.rim).toBe('none');
      expect(panel.frame).toBe('none');
      expect(isOpaque(panel.background), panel.background).toBe(true);
    }
    const backdrop = await backdropHidden(page);
    expect(backdrop.layer).toBe('none');
    expect(backdrop.body).toBe('none');
    await page.screenshot({
      path: test.info().outputPath(`login-${name.replace(/[^a-z]+/g, '-')}.png`),
    });
  });
}
