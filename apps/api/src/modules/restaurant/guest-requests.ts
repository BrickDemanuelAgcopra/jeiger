/**
 * A guest's structured requests (P97b · `RST-2`; feature map §22 row 4
 * "requests"): keys from `kiosk.request_options`, so a host reads "high chair"
 * in their own language whatever language the guest tapped it in. Checked
 * where a party joins the line and where a booking checks in — one rule, two
 * callers (the P56 rule). An empty list is always allowed.
 */

import type { ConfigStore } from '../config/config-store.service.js';
import { RestaurantRejectedError } from './restaurant.errors.js';

export async function assertGuestRequests(
  config: ConfigStore,
  requests: readonly string[],
): Promise<void> {
  if (requests.length === 0) return;
  const offered = await config.get('kiosk.request_options');
  const unknown = requests.filter((request) => !offered.includes(request));
  if (unknown.length > 0) {
    throw new RestaurantRejectedError('invalid', 'This restaurant does not offer that request.', {
      field: 'requests',
      requests: unknown,
    });
  }
}
