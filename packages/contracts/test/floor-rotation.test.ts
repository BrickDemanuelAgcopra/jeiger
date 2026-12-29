/**
 * Whose turn it is on the floor (TASK-331 · `RST-8`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FLOOR_ROTATION_RULE,
  FLOOR_ROTATION_RULES,
  FloorRotationViewSchema,
  inRotation,
  nextSectionId,
  rotationOrder,
  type FloorServerStanding,
} from '../src/floor-rotation.js';

const T = (minutes: number): string => new Date(Date.UTC(2026, 11, 10, 18, minutes)).toISOString();

function section(name: string, over: Partial<FloorServerStanding> = {}): FloorServerStanding {
  return {
    sectionId: `00000000-0000-4000-8000-${name.padStart(12, '0')}`,
    sectionName: name,
    staffUserId: `11111111-1111-4111-8111-${name.padStart(12, '0')}`,
    serverName: `Server ${name}`,
    onDuty: true,
    lastSeatedAt: null,
    currentCovers: 0,
    totalCovers: 0,
    ...over,
  };
}

const names = (standings: readonly FloorServerStanding[]): string[] =>
  standings.map((standing) => standing.sectionName);

describe('the rotation', () => {
  it('suggests whoever was sat longest ago, and somebody not yet sat before them', () => {
    const floor = [
      section('a', { lastSeatedAt: T(30) }),
      section('b', { lastSeatedAt: T(10) }),
      section('c'),
    ];
    expect(names(rotationOrder(floor, 'last_seated'))).toEqual(['c', 'b', 'a']);
    expect(nextSectionId(floor, 'last_seated')).toBe(floor[2]?.sectionId);
  });

  it('moves a server to the back when a party is sat with them', () => {
    const floor = [
      section('a', { lastSeatedAt: T(5) }),
      section('b', { lastSeatedAt: T(10) }),
      section('c', { lastSeatedAt: T(15) }),
    ];
    expect(names(rotationOrder(floor, 'last_seated'))[0]).toBe('a');
    // The host seats a party of four with a, now.
    const [a, b, c] = floor as [FloorServerStanding, FloorServerStanding, FloorServerStanding];
    const after = [
      Object.assign({}, a, { lastSeatedAt: T(40), currentCovers: 4, totalCovers: 4 }),
      b,
      c,
    ];
    expect(names(rotationOrder(after, 'last_seated'))).toEqual(['b', 'c', 'a']);
  });

  it('follows the covers a venue chose to count, falling back to who was sat longest ago', () => {
    const floor = [
      section('a', { currentCovers: 6, totalCovers: 10, lastSeatedAt: T(5) }),
      section('b', { currentCovers: 2, totalCovers: 30, lastSeatedAt: T(20) }),
      section('c', { currentCovers: 2, totalCovers: 12, lastSeatedAt: T(10) }),
    ];
    // Fewest at their tables now; b and c tie, and c was sat longer ago.
    expect(names(rotationOrder(floor, 'current_covers'))).toEqual(['c', 'b', 'a']);
    expect(names(rotationOrder(floor, 'total_covers'))).toEqual(['a', 'c', 'b']);
  });

  it('orders two servers who have not been sat yet the same way from either side', () => {
    // Found by the property below on CI: both keys were minus infinity, their
    // difference was not a number, and the order depended on the input's.
    const floor = [section('b'), section('a')];
    for (const rule of FLOOR_ROTATION_RULES) {
      expect(names(rotationOrder(floor, rule))).toEqual(['a', 'b']);
      expect(names(rotationOrder(floor.toReversed(), rule))).toEqual(['a', 'b']);
    }
  });

  it('never suggests a server who is off, or a section nobody works', () => {
    const floor = [
      section('a', { onDuty: false }),
      section('b', { staffUserId: null, serverName: null }),
      section('c', { lastSeatedAt: T(50), currentCovers: 20, totalCovers: 90 }),
    ];
    for (const rule of FLOOR_ROTATION_RULES) {
      expect(nextSectionId(floor, rule)).toBe(floor[2]?.sectionId);
      // Those out of the rotation are listed after it, in a fixed order.
      expect(names(rotationOrder(floor, rule))).toEqual(['c', 'a', 'b']);
    }
    expect(nextSectionId([floor[0] as FloorServerStanding], 'last_seated')).toBeNull();
    expect(nextSectionId([], 'last_seated')).toBeNull();
    expect(inRotation(floor[0] as FloorServerStanding)).toBe(false);
  });

  it('is one order whatever order the sections arrive in, and loses nobody', () => {
    const standing = fc.record({
      name: fc.integer({ min: 0, max: 40 }),
      onDuty: fc.boolean(),
      served: fc.boolean(),
      seated: fc.option(fc.integer({ min: 0, max: 59 }), { nil: null }),
      current: fc.integer({ min: 0, max: 40 }),
      total: fc.integer({ min: 0, max: 200 }),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(standing, { selector: (entry) => entry.name, maxLength: 12 }),
        fc.constantFrom(...FLOOR_ROTATION_RULES),
        (entries, rule) => {
          const floor = entries.map((entry) =>
            section(String(entry.name), {
              onDuty: entry.onDuty,
              ...(entry.served ? {} : { staffUserId: null, serverName: null }),
              lastSeatedAt: entry.seated === null ? null : T(entry.seated),
              currentCovers: entry.current,
              totalCovers: entry.total,
            }),
          );
          const order = rotationOrder(floor, rule);
          expect(order).toHaveLength(floor.length);
          expect(names(rotationOrder(floor.toReversed(), rule))).toEqual(names(order));
          // Everybody in the rotation comes before everybody out of it.
          const firstOut = order.findIndex((entry) => !inRotation(entry));
          if (firstOut !== -1) {
            expect(order.slice(firstOut).every((entry) => !inRotation(entry))).toBe(true);
          }
          const next = nextSectionId(floor, rule);
          expect(next === null).toBe(!floor.some((entry) => inRotation(entry)));
        },
      ),
    );
  });

  it('starts on the rule a host would use with no system, and answers a strict shape', () => {
    expect(DEFAULT_FLOOR_ROTATION_RULE).toBe('last_seated');
    const view = { rule: 'last_seated', nextSectionId: null, sections: [section('a')] };
    expect(FloorRotationViewSchema.safeParse(view).success).toBe(true);
    expect(FloorRotationViewSchema.safeParse({ ...view, queue: [] }).success).toBe(false);
  });
});
