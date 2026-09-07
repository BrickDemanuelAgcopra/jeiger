/**
 * The integration harness must test the versions the app actually runs against.
 *
 * `test/setup/containers.ts` pins its four images by digest, and so does
 * `infra/local/docker-compose.yml`. Two lists mean two places to bump, and a
 * skew between them is invisible: the suite would go green against Postgres 16
 * while `pnpm infra:up` had moved to 17.
 *
 * This is a unit test rather than part of the harness because it must run
 * without Docker — the drift is worth catching on every `pnpm test`, not only
 * when someone runs the integration suite.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CONTAINER_IMAGES } from '../setup/containers.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const composePath = resolve(repoRoot, 'infra/local/docker-compose.yml');
const compose = readFileSync(composePath, 'utf8');

/** Every `image:` value in the compose file, digest included. */
const composeImages = new Set(
  [...compose.matchAll(/^\s*image:\s*(\S+)\s*$/gmu)].map(([, image]) => image ?? ''),
);

describe('container images', () => {
  it.each(Object.entries(CONTAINER_IMAGES))(
    'pins %s to an image infra/local also uses',
    (_store, image) => {
      expect(composeImages).toContain(image);
    },
  );

  it('pins every image by digest, so a moved tag cannot change the test target', () => {
    for (const image of Object.values(CONTAINER_IMAGES)) {
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/u);
    }
  });
});
