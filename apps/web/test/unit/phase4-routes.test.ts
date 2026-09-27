/**
 * The Phase-4 gate's axe sweep (TASK-094j) covers every page Phase 4 added,
 * and says truthfully what it looked at. This holds `e2e/support/phase4-routes.ts`
 * to the file system: each listed page exists, none is listed twice, the count
 * is the 55 the phase added, and every spec a route defers its content state
 * to is a spec that exists.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { NO_ID, PHASE4_ROUTES, type Phase4World } from '../../e2e/support/phase4-routes';

const APP = join(import.meta.dirname, '../../src/app');
const E2E = join(import.meta.dirname, '../../e2e');

const WORLD: Phase4World = {
  listingSlug: 'l',
  listingId: NO_ID,
  productId: NO_ID,
  restaurantSlug: 'r',
  reservationId: NO_ID,
  partyId: NO_ID,
  eventId: NO_ID,
  threadId: NO_ID,
};

describe('the Phase-4 route manifest', () => {
  it('lists the 55 pages Phase 4 added, once each', () => {
    const files = PHASE4_ROUTES.map((route) => route.file);
    expect(files).toHaveLength(55);
    expect(new Set(files).size).toBe(files.length);
  });

  it.each(PHASE4_ROUTES.map((route) => route.file))('%s exists', (file) => {
    expect(existsSync(join(APP, file))).toBe(true);
  });

  it('names only specs that exist for the content it does not sweep itself', () => {
    for (const route of PHASE4_ROUTES) {
      if (route.contentSweptBy !== undefined) {
        expect(existsSync(join(E2E, route.contentSweptBy)), route.file).toBe(true);
      }
    }
  });

  it('gives each route a path that is a path, never a full URL', () => {
    for (const route of PHASE4_ROUTES) {
      const path = route.path(WORLD);
      expect(path.startsWith('/'), route.file).toBe(true);
      expect(path.startsWith('//'), route.file).toBe(false);
    }
  });
});
