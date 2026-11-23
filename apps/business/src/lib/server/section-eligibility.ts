import 'server-only';

/**
 * The `TAX-4` keys this listing's categories are not eligible for — TASK-242
 * (PRD §12 q1349): what the sidebar leaves out, so a pickleball club is not
 * drawn Reservations and Menus and a florist is not drawn Venue.
 *
 * **No second rule set.** `GET /me/can?businessId=` runs `can()` with the
 * listing's categories, the answer every route of those sections gives. A
 * **category** refusal (`reason: 'mode'`) removes a section, and so does a
 * **flag** refusal (q1349 revision): step 1 answers before step 3, so with
 * `restaurant` off a pickleball club's `reservations` came back `flag`, never
 * `mode`, and every listing was drawn screens whose every save is refused.
 * A plan refusal keeps the section (it shows its own upgrade prompt), and so
 * does a geo answer or a read that failed (`refusedOf` in `lib/nav.ts` tells a
 * failed read from a real flag refusal). With `dashboard_category_sections`
 * off nothing is asked.
 */

import type { CategoryEligibilityKey } from '@jeiger/contracts';

import { SECTION_CATEGORY_KEYS, refusedOf } from '@/lib/nav';
import { canAllAt } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';

export async function refusedSectionKeys(
  businessId: string,
): Promise<readonly CategoryEligibilityKey[]> {
  const { dashboard_category_sections: on } = await myFlagsOf(['dashboard_category_sections']);
  if (!on) return [];
  try {
    const decisions = await canAllAt(businessId, SECTION_CATEGORY_KEYS);
    return refusedOf(decisions);
  } catch {
    return [];
  }
}
