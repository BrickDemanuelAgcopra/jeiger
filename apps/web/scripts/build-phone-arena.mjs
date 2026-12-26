/**
 * Builds the website's RPS arena into the one page the phone app carries
 * (TASK-302, PRD §12 q1505): `apps/mobile/assets/arena/arena-page.json`.
 *
 *     pnpm --filter @jeiger/web build:phone-arena
 *
 * Run it after changing anything the arena draws with — `components/play/`,
 * the RPS rig and drawing in `packages/ui` (build that first), or the called
 * words — and commit the result. `test/unit/phone-arena-page.test.ts` builds it
 * again and compares, so the app cannot fall behind the website.
 *
 * The page asks the network for nothing: script, styles, colours and typeface
 * are inside it, and its policy forbids everything else.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { jeigerTokens } from '@jeiger/config/tailwind-preset';
import * as contracts from '@jeiger/contracts';
import react from '@vitejs/plugin-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build, createServer } from 'vite';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? resolve(web, '../mobile/assets/arena/arena-page.json'));

const shared = {
  root: web,
  configFile: false,
  envFile: false,
  logLevel: 'error',
  resolve: { alias: { '@': resolve(web, 'src') } },
};

/** The website's own modules, as opposed to a package's. */
const ARENA = /apps[\\/]web[\\/]src[\\/]/;

/**
 * The contracts as the arena's own files use them: a few constants. The package itself is
 * every schema of the platform, which has no place in this page. Asking for
 * anything but plain data fails the build.
 */
const contractsAsData = {
  name: 'contracts-as-data',
  enforce: 'pre',
  resolveId: (id, importer = '') =>
    id === '@jeiger/contracts' && ARENA.test(importer) ? '\0contracts' : null,
  load: (id) =>
    id === '\0contracts'
      ? Object.entries(contracts)
          .filter(([, value]) => isPlain(value))
          .map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`)
          .join('\n')
      : null,
};

const isPlain = (value) =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  (Array.isArray(value) && value.every((item) => typeof item === 'string'));

/** The page's script: no React, nothing imported at run time. */
async function script() {
  const result = await build({
    ...shared,
    mode: 'production',
    plugins: [contractsAsData],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      target: ['chrome111', 'safari16.4'],
      lib: {
        entry: resolve(web, 'src/components/play/phone/arena-page.ts'),
        formats: ['iife'],
        name: 'arena',
      },
      // Only the arena's own modules run anything when they load.
      rolldownOptions: {
        treeshake: { moduleSideEffects: (id) => ARENA.test(id) },
      },
    },
  });
  const [bundle] = Array.isArray(result) ? result : [result];
  const chunks = bundle.output.filter((file) => file.type === 'chunk');
  if (chunks.length !== 1) throw new Error(`expected one script, got ${chunks.length}`);
  // Nothing in it may end the element it is put in.
  return chunks[0].code.trim().replaceAll('</', String.raw`<\/`);
}

/** The body, and the timings the app keeps its result card to. */
async function drawn() {
  const server = await createServer({
    ...shared,
    plugins: [react()],
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  try {
    const { ArenaMarkup } = await server.ssrLoadModule(
      '/src/components/play/phone/arena-markup.tsx',
    );
    const motion = await server.ssrLoadModule('/src/components/play/face-off-motion.ts');
    return {
      body: renderToStaticMarkup(createElement(ArenaMarkup)),
      timings: {
        pumpUpMs: motion.PUMP_UP_MS,
        burstAtMs: motion.BURST_AT_MS,
        drawnAtMs: motion.DRAWN_AT_MS,
        showWinnerMs: motion.SHOW_WINNER_MS,
        showDrawMs: motion.SHOW_DRAW_MS,
        holdMs: motion.ROUND_HOLD_MS,
      },
    };
  } finally {
    await server.close();
  }
}

const [code, { body, timings }] = await Promise.all([script(), drawn()]);
const messages = JSON.parse(readFileSync(resolve(web, 'messages/en.json'), 'utf8'));
const words = JSON.stringify(messages.games.call).replaceAll('<', String.raw`\u003c`);
const font = readFileSync(resolve(web, '../../packages/ui/fonts/sora-latin.woff2'), 'base64');
const colours = Object.entries(jeigerTokens.palette)
  .map(([name, value]) => `--color-${name}:${value}`)
  .join(';');

const css = `
@font-face{font-family:Sora;font-weight:100 800;src:url(data:font/woff2;base64,${font}) format('woff2')}
:root{${colours}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:var(--color-regolith-0);overscroll-behavior:none}
body{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
[data-arena=stage]{position:absolute;inset:0;overflow:hidden}
canvas{position:absolute;inset:0;width:100%;height:100%}
[data-arena=front]{z-index:10;pointer-events:none}
[data-seat]{position:absolute;left:0;top:0;touch-action:none;will-change:transform}
[data-arena=ring]{position:absolute;inset:0 0 auto;height:40%;z-index:10;perspective:700px;isolation:isolate;pointer-events:none}
[data-arena=says]{position:absolute;inset:6% 0 auto;z-index:20;text-align:center;pointer-events:none}
[data-arena=call]{display:inline-block;font:700 clamp(2rem,9vw,3.25rem)/1 Sora,sans-serif;letter-spacing:-.025em;color:var(--color-bone);text-shadow:0 2px 24px var(--color-regolith-0),0 1px 3px var(--color-regolith-0)}
.absolute{position:absolute}.relative{position:relative}.block{display:block}
.overflow-hidden{overflow:hidden}.overflow-visible{overflow:visible}.rounded-full{border-radius:9999px}
`.trim();

const inside = `globalThis.jeigerArenaWords=${words};${code}`;
const hash = createHash('sha256').update(inside).digest('base64');
const policy = `default-src 'none';script-src 'sha256-${hash}';style-src 'unsafe-inline';font-src data:`;
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  `<meta http-equiv="Content-Security-Policy" content="${policy}">` +
  '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">' +
  `<style>${css}</style></head><body>${body}<script>${inside}</script></body></html>`;

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify({ timings, html }, null, 2)}\n`);
console.log(`${out}: ${Math.round(html.length / 1024)} KB`);
