/**
 * `expo-location` as the `LocationPort` `location-report.ts` asks (P73).
 *
 * Foreground permission only — the fix is one reading, never a subscription.
 * Balanced accuracy: spoof detection compares a fix with an IP location and a
 * previous fix hundreds of kilometres apart, so a GPS lock that drains the
 * battery for metres of precision would buy nothing.
 *
 * **Silent when location is off.** The fix is for spoof detection only
 * (q418), so it must never ask a person to change a system setting: with
 * device location off there is no fix, and `mayShowUserSettingsDialog: false`
 * stops Google Play Services putting its "turn on Location Accuracy" sheet
 * over the deck — which it did on P73's first device run, taking the screen
 * away from the dater.
 */

import * as Location from 'expo-location';

import type { LocationPort } from './location-report';

export const deviceLocation: LocationPort = {
  async requestPermission() {
    const { granted } = await Location.requestForegroundPermissionsAsync();
    return granted;
  },
  async currentFix() {
    if (!(await Location.hasServicesEnabledAsync())) return null;
    const position = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
      mayShowUserSettingsDialog: false,
    });
    const { latitude, longitude, accuracy } = position.coords;
    return {
      latitude,
      longitude,
      ...(accuracy === null || accuracy < 0 ? {} : { accuracyM: Math.min(accuracy, 100_000) }),
    };
  },
};
