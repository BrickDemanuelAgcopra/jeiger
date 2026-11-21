/**
 * TASK-108o · script mode (`src/infra/script-mode`, PRD §12 q1215).
 *
 * The integration suites (`search-reindex-script-mode`, `staging-seed-script-mode`)
 * prove the effect: no worker takes a due job, no schedule is written, no
 * consumer group is joined. This file holds the wiring those proofs depend on:
 * which files may turn the switch on, that each script turns it on first and
 * boots the deployable's own root (so the document sources and seed
 * contributors come from the registry that root builds — never a second list),
 * and that a script that turns it on too late is refused rather than run with
 * workers.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { QueueService } from '../../src/infra/queue/queue.service.js';
import { REGISTERS_WORKERS } from '../../src/infra/queue/worker-registration.js';
import { enterScriptMode, isScriptMode } from '../../src/infra/script-mode/script-mode.js';
import type { RedisConnection } from '../../src/infra/redis/redis.types.js';

const src = resolve(import.meta.dirname, '../../src');
const SCRIPTS = {
  'modules/search/scripts/reindex.ts': 'IndexerModule',
  'infra/staging-seed/scripts/seed-staging.ts': 'AppModule',
  'modules/identity/scripts/bootstrap-super-admin.ts': 'AppModule',
  'modules/identity/scripts/names-revealing-passwords.ts': 'AppModule',
  'infra/launch-catalogue/scripts/launch-catalogue.ts': 'AppModule',
  'modules/content/media/scripts/media-storage-diet.ts': 'AppModule',
} as const;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/** The module specifiers of a file's import statements, in order. */
function importsOf(text: string): string[] {
  return [...text.matchAll(/^import\s+(?:[^'"]*?\sfrom\s+)?'([^']+)';/gmu)].map(
    (match) => match[1] ?? '',
  );
}

describe('script mode (TASK-108o)', () => {
  it('is turned on by exactly the listed scripts, and by nothing a deployable loads', () => {
    const entering = sourceFiles(src)
      .filter((file) =>
        importsOf(readFileSync(file, 'utf8')).some((path) =>
          path.endsWith('/script-mode/enter-script-mode.js'),
        ),
      )
      .map((file) => relative(src, file).replaceAll('\\', '/'))
      .toSorted();
    expect(entering).toEqual(Object.keys(SCRIPTS).toSorted());
  });

  it.each(Object.entries(SCRIPTS))(
    '%s turns it on before anything else loads, then boots %s',
    (file, root) => {
      const text = readFileSync(join(src, file), 'utf8');
      const imports = importsOf(text);
      expect(imports[0]).toBe('reflect-metadata');
      expect(imports[1]).toMatch(/\/script-mode\/enter-script-mode\.js$/u);
      // The deployable's own root, so its registries are the ones it builds.
      expect(text).toMatch(new RegExp(`createApplicationContext\\(${root}\\b`, 'u'));
    },
  );

  it('refuses to build a QueueService when it was turned on after QueueModule loaded', () => {
    // This file imported the queue before turning anything on — the misordered
    // script — so workers were already decided "on".
    expect(REGISTERS_WORKERS).toBe(true);
    const connection = {} as RedisConnection;
    expect(() => new QueueService(connection)).not.toThrow();

    enterScriptMode();
    expect(isScriptMode()).toBe(true);
    expect(() => new QueueService(connection)).toThrow(
      /Script mode was entered after QueueModule/u,
    );
  });
});
