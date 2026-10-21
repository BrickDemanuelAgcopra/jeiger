/**
 * The floating chrome's geometry (TASK-117u), in one place.
 *
 * The tab bar floats: it is absolutely positioned, inset from the screen's
 * edges and lifted off the home indicator, so it no longer pushes the scene up.
 * That makes its footprint something a screen has to clear by hand, and the
 * two sides of that bargain — where the bar sits (`app/(tabs)/_layout.tsx`)
 * and how much room a screen leaves for it (`Screen`) — read these numbers
 * rather than each guessing the other's.
 *
 * Every value is a theme step; nothing here is a design decision of its own.
 */

import type { Theme } from '@jeiger/ui-native';

export interface FloatingTabBar {
  /** The bar's own height: one row of icon + label. */
  height: number;
  /** Its distance from the bottom edge — above the home indicator / gesture bar. */
  bottom: number;
  /** Its distance from the left and right edges. */
  side: number;
  radius: number;
  /** How much of a tab screen's bottom the bar covers, gap included. */
  clearance: number;
}

export function floatingTabBar(theme: Theme, bottomInset: number): FloatingTabBar {
  const height = theme.space[16];
  const bottom = bottomInset + theme.space[2];
  return {
    height,
    bottom,
    side: theme.space[3],
    radius: theme.radius.glass,
    clearance: height + bottom + theme.space[2],
  };
}
