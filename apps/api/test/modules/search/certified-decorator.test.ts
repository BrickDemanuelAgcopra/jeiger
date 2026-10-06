/**
 * TASK-106o · `MON-3` · PRD §12 q1101. The Certified Partner badge on a result
 * card: asked once per page, never indexed, and a card that cannot disagree
 * with itself — `certified` in `badges` exactly when `certifiedPrograms` names
 * a program.
 */

import { describe, expect, it } from 'vitest';
import type { CertifiedProgramBadge, SearchResultCard } from '@jeiger/contracts';

import { decorateWithCertifications } from '../../../src/modules/search/query/certified-decorator.js';
import type { CertifiedBusinessesPort } from '../../../src/modules/monetization/partners/partners.types.js';

const PLUMBER = '11111111-1111-4111-8111-111111111111';
const BAKERY = '22222222-2222-4222-8222-222222222222';
const EVENT = '33333333-3333-4333-8333-333333333333';
const PROGRAM = '44444444-4444-4444-8444-444444444444';
const BADGE: CertifiedProgramBadge = { programId: PROGRAM, badgeLabel: 'Certified Plumber' };

function card(overrides: Partial<SearchResultCard> = {}): SearchResultCard {
  return {
    entityType: 'business',
    id: PLUMBER,
    slug: 'pipes',
    name: 'Pipes',
    description: null,
    snippet: [],
    categories: [],
    tags: [],
    badges: ['claimed'],
    highlights: [],
    rating: null,
    reviewCount: 0,
    imageIds: [],
    coordinates: null,
    locationId: null,
    distanceKm: null,
    sponsored: false,
    business: {
      priceLevel: null,
      openState: null,
      venueCapable: false,
      venueCapacity: null,
      claimed: true,
      verified: false,
      popularOfferings: [],
      certifiedPrograms: [],
    },
    ...overrides,
  };
}

function port(certified: ReadonlyMap<string, readonly CertifiedProgramBadge[]>) {
  const asked: string[][] = [];
  const answering: CertifiedBusinessesPort = {
    async certifiedAmong(ids) {
      return new Set(ids.filter((id) => certified.has(id)));
    },
    async certifiedProgramsAmong(ids) {
      asked.push([...ids]);
      return new Map([...certified].filter(([id]) => ids.includes(id)));
    },
  };
  return { asked, answering };
}

describe('decorateWithCertifications', () => {
  it('badges a certified business with its programs, and leaves the others', async () => {
    const { answering, asked } = port(new Map([[PLUMBER, [BADGE]]]));
    const event = card({ entityType: 'event', id: EVENT, business: undefined });
    const out = await decorateWithCertifications([card(), card({ id: BAKERY }), event], answering);

    expect(out[0]?.badges).toEqual(['claimed', 'certified']);
    expect(out[0]?.business?.certifiedPrograms).toEqual([BADGE]);
    expect(out[1]?.badges).toEqual(['claimed']);
    expect(out[1]?.business?.certifiedPrograms).toEqual([]);
    expect(out[2]).toBe(event);
    // One read for the page, and only about the business cards on it.
    expect(asked).toEqual([[PLUMBER, BAKERY]]);
  });

  it('takes off a `certified` an older document carried, so a suspension shows at once', async () => {
    const { answering } = port(new Map());
    const [out] = await decorateWithCertifications(
      [card({ badges: ['certified', 'claimed'] })],
      answering,
    );
    expect(out?.badges).toEqual(['claimed']);
    expect(out?.business?.certifiedPrograms).toEqual([]);
  });

  it('certifies nobody without the port, and does not mutate its input', async () => {
    const input = [card({ badges: ['certified'] })];
    const out = await decorateWithCertifications(input, undefined);
    expect(out[0]?.badges).toEqual([]);
    expect(input[0]?.badges).toEqual(['certified']);
  });

  it('asks nothing for a page with no business on it', async () => {
    const { answering, asked } = port(new Map([[PLUMBER, [BADGE]]]));
    await decorateWithCertifications([], answering);
    expect(asked).toEqual([]);
  });
});
