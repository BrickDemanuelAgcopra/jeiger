/**
 * `/businesses/:businessId/service-area` — feature map §7's Business column
 * (`BIZ-1`, `GEO-2`, `TASK-033`).
 *
 * Three decisions, and the first is the security one:
 *
 * 1. **The owner comes from the path.** A body that could name an owner would
 *    be a route where one business writes another's service area with its own
 *    permission. The DTO omits the fields and `ValidationPipe`'s
 *    `forbidNonWhitelisted` refuses a request that sends them anyway; this
 *    asserts the half the pipe cannot — that whatever is in the body, the owner
 *    written is the listing in the URL.
 * 2. **There is one of it.** §7 writes "service area" singular and a listing
 *    editor has one control for it, so `PUT` replaces rather than appends and
 *    tidies up any extras the platform-side console left behind.
 * 3. **The exactly-one-shape rule still applies**, because the input goes
 *    through `ServiceAreaInputSchema` rather than around it.
 */

import { describe, expect, it } from 'vitest';

import { BusinessServiceAreasController } from '../../../src/modules/geo/service-areas/business-service-areas.controller.js';
import type { ServiceAreaService } from '../../../src/modules/geo/service-areas/service-area.service.js';
import { ValidationFailedException } from '../../../src/common/exceptions/validation-failed.exception.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import type { ServiceArea, ServiceAreaInput } from '@jeiger/contracts';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const OTHER_BUSINESS = '55555555-2222-4333-8444-555555555555';
const LOCATION = '88888888-2222-4333-8444-555555555555';
const ACTOR = '11111111-2222-4333-8444-555555555555';

function area(id: string, ownerId: string): ServiceArea {
  return {
    id,
    ownerType: 'business',
    ownerId,
    label: null,
    locationId: LOCATION,
    center: null,
    radiusM: null,
    hasPolygon: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

interface Recorded {
  readonly created: ServiceAreaInput[];
  readonly updated: { id: string; input: ServiceAreaInput }[];
  readonly removed: string[];
}

function build(existing: ServiceArea[] = []): {
  controller: BusinessServiceAreasController;
  recorded: Recorded;
} {
  const recorded: Recorded = { created: [], updated: [], removed: [] };

  const areas = {
    listFor: async (_ownerType: string, ownerId: string) =>
      existing.filter((row) => row.ownerId === ownerId),
    create: async (input: ServiceAreaInput) => {
      recorded.created.push(input);
      return area('created', input.ownerId);
    },
    update: async (id: string, input: ServiceAreaInput) => {
      recorded.updated.push({ id, input });
      return area(id, input.ownerId);
    },
    remove: async (id: string) => {
      recorded.removed.push(id);
    },
  } as unknown as ServiceAreaService;

  return { controller: new BusinessServiceAreasController(areas), recorded };
}

const principal = { id: ACTOR } as Principal;

describe('GET /businesses/:businessId/service-area', () => {
  it('answers null when nothing is set — not the same as “nowhere”', async () => {
    const { controller } = build();
    await expect(controller.get({ businessId: BUSINESS })).resolves.toBeNull();
  });

  it('answers this listing’s area and not another’s', async () => {
    const { controller } = build([area('a1', OTHER_BUSINESS), area('a2', BUSINESS)]);
    await expect(controller.get({ businessId: BUSINESS })).resolves.toMatchObject({ id: 'a2' });
  });
});

describe('PUT /businesses/:businessId/service-area', () => {
  it('writes the owner from the path', async () => {
    const { controller, recorded } = build();
    await controller.put(principal, { businessId: BUSINESS }, { locationId: LOCATION });

    expect(recorded.created[0]).toMatchObject({ ownerType: 'business', ownerId: BUSINESS });
  });

  it('replaces the existing area rather than adding a second', async () => {
    const { controller, recorded } = build([area('a1', BUSINESS)]);
    await controller.put(principal, { businessId: BUSINESS }, { locationId: LOCATION });

    expect(recorded.created).toEqual([]);
    expect(recorded.updated.map((entry) => entry.id)).toEqual(['a1']);
  });

  it('tidies up extras the platform-side console may have left', async () => {
    const { controller, recorded } = build([
      area('a1', BUSINESS),
      area('a2', BUSINESS),
      area('a3', BUSINESS),
    ]);
    await controller.put(principal, { businessId: BUSINESS }, { locationId: LOCATION });

    expect(recorded.updated.map((entry) => entry.id)).toEqual(['a1']);
    expect(recorded.removed).toEqual(['a2', 'a3']);
  });

  it('still refuses two shapes at once — the schema’s rule, not the route’s', async () => {
    const { controller } = build();

    await expect(
      controller.put(
        principal,
        { businessId: BUSINESS },
        { locationId: LOCATION, center: { latitude: 51.5, longitude: -0.1 }, radiusM: 5_000 },
      ),
    ).rejects.toBeInstanceOf(ValidationFailedException);
  });

  it('refuses a request that states no shape at all', async () => {
    const { controller } = build();
    await expect(controller.put(principal, { businessId: BUSINESS }, {})).rejects.toBeInstanceOf(
      ValidationFailedException,
    );
  });
});

describe('DELETE /businesses/:businessId/service-area', () => {
  it('404s when there is nothing to remove', async () => {
    const { controller } = build();
    await expect(controller.remove(principal, { businessId: BUSINESS })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('removes this listing’s areas and touches nobody else’s', async () => {
    const { controller, recorded } = build([area('a1', BUSINESS), area('a2', OTHER_BUSINESS)]);
    await controller.remove(principal, { businessId: BUSINESS });

    expect(recorded.removed).toEqual(['a1']);
  });
});
