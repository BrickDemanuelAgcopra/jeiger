/**
 * "Find the nearest" on a brand's page (TASK-336 · `ADS-5`): the phone's one
 * position reading for the store locator.
 *
 * Asked **only when the person presses the button**, never on opening the
 * screen: the list is useful in name order, and a permission sheet over a
 * page somebody just opened is not. Foreground permission, one balanced
 * reading, and — like the dating fix (`device-location.ts`) — never a system
 * sheet asking to change a setting: with device location off there is simply
 * no point, and the list stays in name order with a sentence saying why.
 *
 * The point goes to the brand's public read and nowhere else. It is not
 * stored, and it is not the dating fix: nothing is reported to
 * `/me/location/fixes` from here.
 */

import * as Location from 'expo-location';

import type { BrandOrigin } from './api/organization-page';

export type BrandLocation =
  | { readonly kind: 'point'; readonly origin: BrandOrigin }
  /** The person said no, location is off, or no reading came back. */
  | { readonly kind: 'none' };

/** The port the screen asks, so a test can answer for the device. */
export interface BrandLocatorPort {
  requestPermission(): Promise<boolean>;
  servicesEnabled(): Promise<boolean>;
  position(): Promise<{ readonly latitude: number; readonly longitude: number }>;
}

export const deviceBrandLocator: BrandLocatorPort = {
  async requestPermission() {
    return (await Location.requestForegroundPermissionsAsync()).granted;
  },
  async servicesEnabled() {
    return Location.hasServicesEnabledAsync();
  },
  async position() {
    const read = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
      mayShowUserSettingsDialog: false,
    });
    return { latitude: read.coords.latitude, longitude: read.coords.longitude };
  },
};

/**
 * A point on the globe, rounded to three decimals (about a hundred metres):
 * enough to order shops by distance, and no more of somebody's whereabouts
 * than that in a public read's address.
 */
export function brandOriginOf(latitude: number, longitude: number): BrandOrigin | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return {
    latitude: Math.round(latitude * 1000) / 1000,
    longitude: Math.round(longitude * 1000) / 1000,
  };
}

/** Where the person is, for ordering a brand's locations. Never throws. */
export async function locateForBrand(
  port: BrandLocatorPort = deviceBrandLocator,
): Promise<BrandLocation> {
  try {
    if (!(await port.requestPermission())) return { kind: 'none' };
    if (!(await port.servicesEnabled())) return { kind: 'none' };
    const { latitude, longitude } = await port.position();
    const origin = brandOriginOf(latitude, longitude);
    return origin === null ? { kind: 'none' } : { kind: 'point', origin };
  } catch {
    return { kind: 'none' };
  }
}
