/**
 * TASK-117u4 (darker orange) evidence, from the v3 script: close-up crops, desktop 1440x900 at
 * deviceScaleFactor 2, the stored dark and light theme, so the rim, the lens
 * and the inner light can be inspected at the pixel and the labels checked for
 * crispness (no distortion).
 *
 *   node docs/evidence/task-117u-glass-final/capture-closeups.mjs <web origin>
 *
 * writes `after/closeup-{primary,secondary,panel}-<theme>.png`: the first
 * primary and the first neutral (`bg-glass-control`) Button on the page, with
 * 12 CSS px around each, and the top-left 240 x 140 corner of the first glass
 * panel (`rounded-glass`). Pages are tried in order until each is found. No
 * account, no data. Not a test, never run in CI.
 */

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '../../../apps/web');
const { chromium } = createRequire(join(webRoot, 'package.json'))('@playwright/test');

const [origin] = process.argv.slice(2);
if (!origin) {
  console.error('usage: capture-closeups.mjs <origin>');
  process.exit(2);
}
const PAGES = ['/login', '/register', '/', '/search'];
const outDir = join(here, 'after');
await mkdir(outDir, { recursive: true });

const TARGETS = {
  primary: { selector: '[data-slot="button"][class*="bg-glass-brand"]', pad: 12 },
  secondary: { selector: '[data-slot="button"][class*="bg-glass-control"]', pad: 12 },
  panel: { selector: '.jg-glass.rounded-glass:not(header)', corner: { width: 240, height: 140 } },
};

const browser = await chromium.launch();
const missing = [];
try {
  for (const theme of ['dark', 'light']) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      reducedMotion: 'reduce',
    });
    await context.addInitScript((value) => {
      try {
        localStorage.setItem('jg-theme', value);
      } catch {}
    }, theme);
    const page = await context.newPage();
    const left = new Set(Object.keys(TARGETS));
    for (const path of PAGES) {
      if (left.size === 0) break;
      await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      for (const name of [...left]) {
        const target = TARGETS[name];
        const element = page.locator(target.selector).first();
        if ((await element.count()) === 0 || !(await element.isVisible())) continue;
        await element.scrollIntoViewIfNeeded();
        const box = await element.boundingBox();
        if (box === null) continue;
        const clip =
          target.corner === undefined
            ? {
                x: Math.max(0, box.x - target.pad),
                y: Math.max(0, box.y - target.pad),
                width: box.width + 2 * target.pad,
                height: box.height + 2 * target.pad,
              }
            : {
                x: Math.max(0, box.x - 8),
                y: Math.max(0, box.y - 8),
                width: Math.min(target.corner.width, box.width + 8),
                height: Math.min(target.corner.height, box.height + 8),
              };
        const file = join(outDir, `closeup-${name}-${theme}.png`);
        await page.screenshot({ path: file, clip });
        console.log('wrote', file, 'from', path);
        left.delete(name);
      }
    }
    for (const name of left) missing.push(`${name}/${theme}`);
    await context.close();
  }
} finally {
  await browser.close();
}
if (missing.length > 0) {
  console.error(`not found: ${missing.join(', ')}`);
  process.exit(1);
}
