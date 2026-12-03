/**
 * `zoneOfPin` (TASK-253 · `GEO-2`): the IANA zone a new listing's pin is in,
 * and no answer where the lookup has only a nautical `Etc/` zone.
 */

import { describe, expect, it } from 'vitest';

import { zoneOfPin } from '../../../src/modules/business/listing/zone-of-pin.js';

describe('zoneOfPin', () => {
  it.each([
    [37.7525, -122.4206, 'America/Los_Angeles'],
    [40.7128, -74.006, 'America/New_York'],
    [51.5074, -0.1278, 'Europe/London'],
    [14.5995, 120.9842, 'Asia/Manila'],
    [35.6762, 139.6503, 'Asia/Tokyo'],
  ])('places %f, %f in %s', (latitude, longitude, zone) => {
    expect(zoneOfPin({ latitude, longitude })).toBe(zone);
  });

  it('answers nothing in the open ocean', () => {
    expect(zoneOfPin({ latitude: -40, longitude: -130 })).toBeNull();
  });

  it('answers nothing for a coordinate off the earth', () => {
    expect(zoneOfPin({ latitude: 95, longitude: 0 })).toBeNull();
  });
});
