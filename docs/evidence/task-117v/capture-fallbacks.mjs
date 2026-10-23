/**
 * TASK-117v evidence: the web's accessibility fallbacks (ADR-012 §6), three
 * shots — sign-in under `forced-colors: active`, sign-in and home under
 * `prefers-contrast: more` — desktop 1440x900, the stored dark theme. Not a
 * test, never run in CI (`apps/web/e2e/glass-fallback.spec.ts` is the test).
 *
 *   node docs/evidence/task-117v/capture-fallbacks.mjs http://localhost:3160
 */

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const requireFromWeb = createRequire(join(resolve(here, '../../../apps/web'), 'package.json'));
const { chromium } = requireFromWeb('@playwright/test');

const origin = process.argv[2];
if (!origin) {
  console.error('usage: capture-fallbacks.mjs <origin>');
  process.exit(2);
}
const out = join(here, 'after');
await mkdir(out, { recursive: true });

const SHOTS = [
  ['web-sign-in-desktop-dark-forced-colors.png', '/login', { forcedColors: 'active' }],
  ['web-sign-in-desktop-dark-contrast-more.png', '/login', { contrast: 'more' }],
  ['web-home-desktop-dark-contrast-more.png', '/', { contrast: 'more' }],
];

const browser = await chromium.launch();
try {
  for (const [file, path, media] of SHOTS) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
    });
    await context.addInitScript(() => {
      try {
        localStorage.setItem('jg-theme', 'dark');
      } catch {}
    });
    const page = await context.newPage();
    await page.emulateMedia(media);
    await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, file) });
    console.log('wrote', file);
    await context.close();
  }
} finally {
  await browser.close();
}
