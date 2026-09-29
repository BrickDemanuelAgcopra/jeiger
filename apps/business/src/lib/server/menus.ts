import 'server-only';

/**
 * The menu manager's reads (P98b · `RST-3`; the API is P98a's, ADR-132).
 *
 * Every answer is **parsed with the contracts wire schema** (P51): a menu's
 * currency decides how every price box is read, and a shape this app does not
 * recognise is `unavailable` rather than a form drawn from a guess.
 *
 * ## The dietary vocabulary is the taxonomy's
 *
 * A dish's marks are keys of the taxonomy's `dietary` attribute group, which
 * the service checks at every write (q885). So the checkboxes come from the
 * same public read the listing editor draws amenities from, narrowed to that
 * group — never from a list in this app. It ships **empty** until an
 * administrator catalogues some, and the page says so.
 */

import {
  AttributeGroupSchema,
  AttributeOptionSchema,
  AttributeSchema,
  MenuImportListSchema,
  MenuImportSchema,
  MenuListSchema,
  OrderingLinkListSchema,
  type Menu,
  type MenuImport,
  type MenuList,
  type OrderingLinkList,
} from '@jeiger/contracts';
import { z } from 'zod';

import { readApi, type ReadResult } from '@/lib/server/read';

/** The taxonomy group whose attributes are a dish's dietary marks — P98a's `DIETARY_GROUP_KEY`. */
export const DIETARY_GROUP_KEY = 'dietary';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

export async function menus(businessId: string): Promise<ReadResult<MenuList>> {
  return readApi(`${base(businessId)}/menus`, MenuListSchema);
}

/**
 * One menu out of the list — the API reads menus whole, so there is no
 * per-menu route to ask. An id that is not among this business's active menus
 * is `not_found`, which the page turns into `notFound()`.
 */
export async function menuOf(businessId: string, menuId: string): Promise<ReadResult<Menu>> {
  const list = await menus(businessId);
  if (!list.ok) return list;
  const menu = list.data.menus.find((candidate) => candidate.id === menuId);
  return menu === undefined ? { ok: false, reason: 'not_found' } : { ok: true, data: menu };
}

export async function openMenuImports(
  businessId: string,
): Promise<ReadResult<readonly MenuImport[]>> {
  const result = await readApi(`${base(businessId)}/menu-imports`, MenuImportListSchema);
  return result.ok ? { ok: true, data: result.data.imports } : result;
}

export async function menuImport(
  businessId: string,
  importId: string,
): Promise<ReadResult<MenuImport>> {
  return readApi(
    `${base(businessId)}/menu-imports/${encodeURIComponent(importId)}`,
    MenuImportSchema,
  );
}

export async function orderingLinks(businessId: string): Promise<ReadResult<OrderingLinkList>> {
  return readApi(`${base(businessId)}/ordering/links`, OrderingLinkListSchema);
}

/** The attribute tree as `GET /taxonomy/attributes` serves it (`AttributeGroupWithAttributes`). */
const AttributeTreeSchema = z.array(
  AttributeGroupSchema.extend({
    attributes: z.array(AttributeSchema.extend({ options: z.array(AttributeOptionSchema) })),
  }),
);

export interface DietaryMark {
  readonly key: string;
  readonly label: string;
}

/** The catalogued dietary marks, active only, in the administrator's order. */
export async function dietaryMarks(): Promise<ReadResult<readonly DietaryMark[]>> {
  const tree = await readApi('/taxonomy/attributes', AttributeTreeSchema);
  if (!tree.ok) return tree;
  const group = tree.data.find(
    (candidate) => candidate.key === DIETARY_GROUP_KEY && candidate.status === 'active',
  );
  return {
    ok: true,
    data: (group?.attributes ?? [])
      .filter((attribute) => attribute.status === 'active')
      .toSorted((a, b) => a.position - b.position)
      .map((attribute) => ({ key: attribute.key, label: attribute.label })),
  };
}
