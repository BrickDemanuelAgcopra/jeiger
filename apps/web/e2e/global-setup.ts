/**
 * Rows the suite needs before any page renders (TASK-108h).
 *
 * Talk's composer reads the supported cities and the categories through
 * `'use cache'` (hours), so a spec that created its city in `beforeAll` would
 * be too late whenever an earlier spec had already rendered `/talk` — the
 * server would keep drawing the list without it. Playwright starts the
 * `webServer` before this runs, but nothing renders a forum page until the
 * first test, so a row made here is in every list the server draws.
 *
 * Only what was missing is made, and the returned teardown takes away only
 * that. With no local database the specs skip themselves, and so does this.
 */

import { databaseIsLocal, ensureTalkPlace, removeTalkPlace } from './support/fixtures';

export default async function globalSetup(): Promise<(() => Promise<void>) | undefined> {
  if (!(await databaseIsLocal())) return undefined;
  const created = await ensureTalkPlace();
  return async () => {
    await removeTalkPlace(created);
  };
}
