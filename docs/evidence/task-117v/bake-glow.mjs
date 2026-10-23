/**
 * Re-bakes the canvas glow rasters (`packages/ui/src/styles/frames/glass-glow-*.webp`,
 * `jg-glow` / `jg-glow-fixed`, TASK-117u4) from the glow tokens in
 * `packages/config/src/tailwind-preset.ts`. Run it whenever `horizon-glow`,
 * `uv-glow` or `uv-glow-low` changes (TASK-117v capped their alphas).
 *
 * Linux WebKit renders them, as it did the shipped ones — a Playwright run-server
 * in Playwright's own image, the version `apps/web` pins:
 *
 *   MSYS_NO_PATHCONV=1 docker run -d --rm --name jg-wk-bake --ipc=host -p 127.0.0.1:3190:3190 \
 *     mcr.microsoft.com/playwright:v1.64.0-noble \
 *     /bin/sh -c "npx -y playwright@1.64.0 run-server --port 3190 --host 0.0.0.0"
 *   node docs/evidence/task-117v/bake-glow.mjs <out-dir>
 *
 * It writes `glow-{stack,list}-{dark,light}.png` (640×640, transparent) into
 * `<out-dir>`; each is then saved as lossless WebP over the shipped file (Pillow:
 * `save(..., 'WEBP', lossless=True, quality=100, method=6)`), checked equal on
 * every visible pixel after decoding. With the TASK-117u4 alphas this script
 * reproduces the shipped rasters exactly on every visible pixel (TASK-117v).
 *
 * `stack` is the web's `GlassBackdrop` order (horizon on top), `list` the
 * dashboard's body list (UV on top).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const { webkit } = createRequire(resolve(root, 'apps/web/package.json'))('@playwright/test');

const out = process.argv[2];
if (!out) throw new Error('usage: node bake-glow.mjs <out-dir>');

const preset = readFileSync(resolve(root, 'packages/config/src/tailwind-preset.ts'), 'utf8');

/** The three glow gradients of one theme's gradient table in the preset. */
function glows(table) {
  const start = preset.indexOf(`const ${table} = {`);
  const block = preset.slice(start, preset.indexOf('} as const;', start));
  const grab = (key) => {
    const match = new RegExp(`'${key}':\\s*'([^']*)'`).exec(block);
    if (!match) throw new Error(`${table} has no ${key}`);
    return match[1];
  };
  return { horizon: grab('horizon-glow'), uv: grab('uv-glow'), low: grab('uv-glow-low') };
}

/* oxlint-disable no-await-in-loop -- one page renders each raster in turn;
   parallel `setContent` calls would race on it. */
const themes = { dark: glows('gradientDark'), light: glows('gradientLight') };
const size = 640;
const browser = await webkit.connect('ws://localhost:3190/');
const page = await browser.newPage({
  deviceScaleFactor: 1,
  viewport: { width: size, height: size },
});
for (const [theme, g] of Object.entries(themes)) {
  for (const [name, layers] of [
    ['stack', `${g.horizon}, ${g.low}, ${g.uv}`],
    ['list', `${g.uv}, ${g.low}, ${g.horizon}`],
  ]) {
    await page.setContent(
      `<html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px;background-image:${layers};background-repeat:no-repeat"></div></body></html>`,
    );
    writeFileSync(
      `${out}/glow-${name}-${theme}.png`,
      await page.screenshot({ omitBackground: true }),
    );
  }
}
await browser.close();
console.log(JSON.stringify(themes, null, 1));
