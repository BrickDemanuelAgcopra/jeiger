/**
 * A listing's attribute answers as a reader sees them — "Amenities and more"
 * and "Services offered" (TASK-291, `TAX-3`, `BIZ-2`, PRD §12 q1499).
 *
 * The listing carries `attributes: [{ attributeId, value }]` — opaque ids and
 * values shaped by each attribute's type — and `GET /taxonomy/attributes` is
 * what names them. Turning the two into lines is one rule the web and the
 * phone both apply, so it lives here (the P56 rule): a second copy could decide
 * differently whether a `false` is shown, or whether a retired option is.
 *
 * What is drawn, the way Yelp draws its "Amenities and more":
 *
 * - a `boolean` answer is a line with **yes** or **no** — an explicit "no" is
 *   information ("Dogs allowed: No"), an unanswered attribute is not drawn;
 * - a select answer is its options' labels, in the catalogue's order, and an
 *   option the catalogue no longer lists (or has disabled) is dropped;
 * - a number or a text answer is drawn as it is;
 * - a disabled group or attribute is never drawn — the platform no longer
 *   stands behind it — and nothing empty is drawn at all.
 *
 * The `services` group is its own section; every other group is a part of
 * "Amenities and more", headed by the group's label.
 *
 * Hermes-safe: no ES2023 change-by-copy methods (q856) — the phone runs this.
 */

/** The `attribute_groups.key` drawn as "Services offered" rather than as an amenity. */
export const SERVICES_ATTRIBUTE_GROUP_KEY = 'services';

/** The slice of `GET /taxonomy/attributes` this reads — loose, so a phone parses only what it needs. */
export interface AttributeCatalogueGroup {
  readonly key: string;
  readonly label: string;
  readonly status: string;
  readonly position: number;
  readonly attributes: readonly {
    readonly id: string;
    readonly key: string;
    readonly label: string;
    readonly type: string;
    readonly status: string;
    readonly position: number;
    readonly options: readonly {
      readonly id: string;
      readonly label: string;
      readonly status: string;
      readonly position: number;
    }[];
  }[];
}

/** One answer, already decided; the surface only words `yes`/`no`. */
export type ListingAttributeAnswer =
  | { readonly kind: 'yes' }
  | { readonly kind: 'no' }
  | { readonly kind: 'values'; readonly values: readonly string[] };

export interface ListingAttributeLine {
  readonly key: string;
  readonly label: string;
  readonly answer: ListingAttributeAnswer;
}

export interface ListingAttributeSection {
  readonly key: string;
  readonly label: string;
  readonly lines: readonly ListingAttributeLine[];
}

export interface ListingAttributeSections {
  /** "Amenities and more": every answered group but Services, in the catalogue's order. */
  readonly amenities: readonly ListingAttributeSection[];
  /** "Services offered": the Services group's answered lines. */
  readonly services: readonly ListingAttributeLine[];
}

function byPosition<T extends { readonly position: number }>(items: readonly T[]): T[] {
  // A copy sorted in place rather than `.toSorted()`: Hermes (q856).
  const sorted = [...items];
  sorted.sort((left, right) => left.position - right.position);
  return sorted;
}

function answerOf(
  attribute: AttributeCatalogueGroup['attributes'][number],
  value: unknown,
): ListingAttributeAnswer | null {
  switch (attribute.type) {
    case 'boolean':
      if (value === true) return { kind: 'yes' };
      if (value === false) return { kind: 'no' };
      return null;
    case 'single_select':
    case 'multi_select': {
      const chosen = new Set(
        (typeof value === 'string' ? [value] : Array.isArray(value) ? value : []).filter(
          (id): id is string => typeof id === 'string',
        ),
      );
      const values = byPosition(attribute.options)
        .filter((option) => option.status === 'active' && chosen.has(option.id))
        .map((option) => option.label);
      return values.length === 0 ? null : { kind: 'values', values };
    }
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
        ? { kind: 'values', values: [String(value)] }
        : null;
    case 'text':
      return typeof value === 'string' && value.trim().length > 0
        ? { kind: 'values', values: [value.trim()] }
        : null;
    default:
      return null;
  }
}

/** The listing's answers, grouped and worded for "Amenities and more" and "Services offered". */
export function listingAttributeSections(
  answers: readonly { readonly attributeId: string; readonly value: unknown }[],
  catalogue: readonly AttributeCatalogueGroup[],
): ListingAttributeSections {
  const valueOf = new Map<string, unknown>();
  for (const answer of answers) valueOf.set(answer.attributeId, answer.value);

  const amenities: ListingAttributeSection[] = [];
  let services: ListingAttributeLine[] = [];

  for (const group of byPosition(catalogue)) {
    if (group.status !== 'active') continue;

    const lines: ListingAttributeLine[] = [];
    for (const attribute of byPosition(group.attributes)) {
      if (attribute.status !== 'active' || !valueOf.has(attribute.id)) continue;
      const answer = answerOf(attribute, valueOf.get(attribute.id));
      if (answer !== null) lines.push({ key: attribute.key, label: attribute.label, answer });
    }
    if (lines.length === 0) continue;

    if (group.key === SERVICES_ATTRIBUTE_GROUP_KEY) services = services.concat(lines);
    else amenities.push({ key: group.key, label: group.label, lines });
  }

  return { amenities, services };
}
