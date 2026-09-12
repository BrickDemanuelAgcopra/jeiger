/**
 * Run the standalone build the way the container does.
 *
 * `next build` with `output: 'standalone'` emits a self-contained server, but
 * the tracer deliberately omits `static/` and `public/` — in a CDN-fronted
 * deployment those are served from the CDN rather than by Node.
 * `infra/docker/web.Dockerfile` copies them in as two separate `COPY` layers.
 *
 * This script does the same three steps locally, so `pnpm test:e2e` exercises
 * the artifact that actually ships rather than `next start`, which prints
 * "does not work with output: standalone" and serves a different code path.
 */

import { cp, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const standalone = join(appRoot, '.next/standalone/apps/business');
const port = process.argv[2] ?? '3002';

await access(join(standalone, 'server.js')).catch(() => {
  throw new Error(
    `No standalone server at ${standalone}. Run \`pnpm build\` first — and if it ran, ` +
      "check that `output: 'standalone'` is still set in next.config.ts.",
  );
});

/*
 * `public/` must exist, exactly as the Dockerfile requires it to — a `COPY` of
 * a missing directory fails the image build. Checking it here turns what is
 * otherwise a bare `ENOENT` from `cp` into the sentence that says why: git does
 * not keep an empty directory, so an app whose `public/` holds nothing tracked
 * builds on the machine that created it and nowhere else.
 */
await access(join(appRoot, 'public')).catch(() => {
  throw new Error(
    `No public/ directory at ${appRoot}. It must exist and hold at least one tracked file — ` +
      'infra/docker/web.Dockerfile copies it as its own layer, and a COPY of a missing ' +
      'directory fails the build.',
  );
});

// The two the tracer leaves out, in the same places the Dockerfile puts them.
await cp(join(appRoot, '.next/static'), join(standalone, '.next/static'), { recursive: true });
await cp(join(appRoot, 'public'), join(standalone, 'public'), { recursive: true });

const server = spawn(process.execPath, [join(standalone, 'server.js')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: port,
    /*
     * Bind every local interface so the server answers on whichever name the
     * suite browses — `localhost` resolves to `::1` before `127.0.0.1` on
     * Windows, and a server bound to one of them refuses the other.
     */
    HOSTNAME: process.env.ADMIN_E2E_HOSTNAME ?? '0.0.0.0',
  },
});

server.on('exit', (code) => process.exit(code ?? 0));
