import 'server-only';

/**
 * The `TAX-4` keys this listing's categories are not eligible for — TASK-242
 * (PRD §12 q1349): what the sidebar leaves out, so a pickleball club is not
 * drawn Reservations and Menus and a florist is not drawn Venue.
 *
 * **No second rule set.** `GET /me/can?businessId=` runs `can()` with the
 * listing's categories, the answer every route of those sections gives, and
 * only a **category** refusal (`reason: 'mode'`) removes a section. A plan
 * refusal keeps it (the section shows its own upgrade prompt), and so does a
 * flag, a geo answer or a read that failed — a missing screen is worse than an
 * extra one. With `dashboard_category_sections` off nothing is asked.
 */

import type { CategoryEligibilityKey } from '@jeiger/contracts';

import { SECTION_CATEGORY_KEYS } from '@/lib/nav';
import { canAllAt } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';

export async function refusedSectionKeys(
  businessId: string,
): Promise<readonly CategoryEligibilityKey[]> {
  const { dashboard_category_sections: on } = await myFlagsOf(['dashboard_category_sections']);
  if (!on) return [];
  try {
    const decisions = await canAllAt(businessId, SECTION_CATEGORY_KEYS);
    return SECTION_CATEGORY_KEYS.filter((key) => {
      const decision = decisions[key];
      return decision !== undefined && !decision.allowed && decision.reason === 'mode';
    });
  } catch {
    return [];
  }
}
