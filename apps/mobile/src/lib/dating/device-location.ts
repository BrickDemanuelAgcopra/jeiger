/**
 * `expo-location` as the `LocationPort` `location-report.ts` asks (P73).
 *
 * Foreground permission only — the fix is one reading, never a subscription.
 * Balanced accuracy: spoof detection compares a fix with an IP location and a
 * previous fix hundreds of kilometres apart, so a GPS lock that drains the
 * battery for metres of precision would buy nothing.
 */

import * as Location from 'expo-location';

import type { LocationPort } from './location-report';

export const deviceLocation: LocationPort = {
  async requestPermission() {
    const { granted } = await Location.requestForegroundPermissionsAsync();
    return granted;
  },
  async currentFix() {
    const position = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
    });
    const { latitude, longitude, accuracy } = position.coords;
    return {
      latitude,
      longitude,
      ...(accuracy === null || accuracy < 0 ? {} : { accuracyM: Math.min(accuracy, 100_000) }),
    };
  },
};
