/**
 * Restaurants — the rows each console edits (`RST-1`; feature map §22, §40
 * Restaurants; P95 · TASK-095). Surveys' nine `survey.*` rows are P85e's page's
 * own list.
 *
 * Every console here is **read-only** over the rows: a reservation, a waitlist
 * party, a kiosk, a floor plan and a guest each belong to a business, move under that business's
 * lock, and no document names an operator decision over any of them. §22's
 * Super Admin column is rules — "booking engine, interval/party rules,
 * cancellation policy, partner APIs", "AI wait model, timeout rules" — so the
 * rules are what an operator edits.
 *
 * Pure data: no `server-only`, so the test imports it directly.
 */

import type { ConfigKey } from '@jeiger/contracts';

export const RESTAURANT_CONSOLES = {
  reservations: {
    keys: [
      'reservation.booking_rules',
      'reservation.hold_minutes',
      'reservation.interval_minutes',
      'reservation.max_party_size',
      'reservation.reminder_offsets_minutes',
      'reservation.no_show_grace_minutes',
      // TASK-330 · how long a venue may charge or waive a no-show fee; unset, no fee can be decided.
      'reservation.fee_charge_rules',
      'reservation.partner_providers',
      'reservation.sweep_cron',
    ],
  },
  waitlists: {
    keys: [
      'waitlist.max_parties',
      'waitlist.claim_window_minutes',
      'waitlist.status_link_hours',
      'waitlist.estimate_rules',
      'waitlist.estimate_prompt_key',
      'waitlist.estimate_timeout_ms',
    ],
  },
  // A kiosk is a device a business registers, behind the `kiosk` entitlement
  // re-asked per request (P81a); P97b's full kiosk adds its two rows.
  kiosks: { keys: ['kiosk.request_options', 'kiosk.free_table_horizon_minutes'] },
  /*
   * P97d · `RST-2`'s two Super Admin nodes ("Entitlement, POS integrations"):
   * the texting rules and the POS adapters a business may choose on Guest
   * Manager, the courses a seated table moves through on Tables/Floor Plans.
   * Keyed by the §40 slug, which the Phase 4 test holds to a built node.
   */
  'guest-manager': { keys: ['guest_manager.texting', 'guest_manager.pos_providers'] },
  'tables-floor-plans': { keys: ['guest_manager.course_statuses'] },
  /*
   * P98c · `RST-3`'s node ("Menu Vision settings, ordering integration
   * registry"): Menu Vision's three rows and the registry's two. The
   * `menu_vision` flag and grant stay on AI ▸ Vision, whose console lists them.
   */
  'menus-ordering': {
    keys: [
      'menu.vision_prompt_key',
      'menu.vision_timeout_ms',
      'menu.vision_image',
      'ordering.providers',
      'ordering.attribution_window_hours',
    ],
  },
} as const satisfies Record<string, { readonly keys: readonly ConfigKey[] }>;

/** A `YYYY-MM-DD` filter value, or `undefined` — the route refuses anything else. */
export function dayFilterOf(value: string | undefined): string | undefined {
  const day = value?.trim();
  if (day === undefined || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return undefined;
  const at = Date.parse(`${day}T00:00:00.000Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === day ? day : undefined;
}
