/**
 * Starts the store containers once for the whole integration project.
 *
 * A `globalSetup` rather than a `beforeAll`: Vitest runs test files in separate
 * workers, so a per-file `beforeAll` would start four containers per file. This
 * starts them once and hands the connection details to every worker through
 * `provide` / `inject`.
 */

import type { TestProject } from 'vitest/node';

import { startStores, type StoreConnections } from './containers.js';

declare module 'vitest' {
  interface ProvidedContext {
    stores: StoreConnections;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const stores = await startStores();
  project.provide('stores', stores.connections);
  return async () => {
    await stores.stop();
  };
}
