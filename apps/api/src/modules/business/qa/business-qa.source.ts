/**
 * The business module's answer to `BUSINESS_QA` (P83a · `QA-1`; ADR-091).
 *
 * `facts` is two batch reads and one region resolution per listing — the
 * `ServiceProvidersSource` shape. `grounding` reads one listing, its attribute
 * values and the attribute catalogue, and renders the listing's own words as
 * plain text a model can be shown.
 *
 * **Nothing here is a person.** A visitor already sees every field this
 * assembles, but the row also carries a phone number, an email address and a
 * "meet the owner" panel, and none of those is put in front of a model: the
 * questions Q&A answers are about the business, and a completion that quoted
 * the owner's mobile number would be a disclosure nobody asked for.
 */

import { Injectable } from '@nestjs/common';
import type { AttributeWithOptions, BusinessAddress } from '@jeiger/contracts';

import { AttributeService } from '../../taxonomy/attributes/attribute.service.js';
import { BusinessStore } from '../business.store.js';
import { BusinessService } from '../listing/business.service.js';
import type {
  BusinessQaFacts,
  BusinessQaGrounding,
  BusinessQaPort,
} from './business-qa.port.js';

/** `hours_json`'s keys, which are `'0'`–`'6'` with Sunday at zero. */
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** One address on one line, skipping the parts a listing did not state. */
function formatAddress(address: BusinessAddress | null): string | null {
  if (address === null) return null;
  const parts = [
    address.line1,
    address.line2 ?? null,
    address.locality ?? null,
    address.region ?? null,
    address.postalCode ?? null,
    address.country,
  ].filter((part): part is string => part !== null && part !== undefined && part.length > 0);
  return parts.length === 0 ? null : parts.join(', ');
}

/**
 * One stored attribute value as the words a reader would see.
 *
 * `null` for a value the catalogue cannot explain — an option id that no
 * longer exists, a shape that does not match the attribute's type — because a
 * raw uuid in a prompt is noise the model will try to make sense of.
 */
function formatAttributeValue(attribute: AttributeWithOptions, value: unknown): string | null {
  const labelOf = (id: unknown): string | null =>
    typeof id === 'string'
      ? (attribute.options.find((option) => option.id === id)?.label ?? null)
      : null;

  switch (attribute.type) {
    case 'boolean': {
      return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : null;
    }
    case 'single_select': {
      return labelOf(value);
    }
    case 'multi_select': {
      if (!Array.isArray(value)) return null;
      const labels = value.map(labelOf).filter((label): label is string => label !== null);
      return labels.length === 0 ? null : labels.join(', ');
    }
    case 'number': {
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
    }
    default: {
      return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
    }
  }
}

@Injectable()
export class BusinessQaSource implements BusinessQaPort {
  constructor(
    private readonly store: BusinessStore,
    private readonly businesses: BusinessService,
    private readonly attributes: AttributeService,
  ) {}

  async facts(businessIds: readonly string[]): Promise<ReadonlyMap<string, BusinessQaFacts>> {
    const ids = [...new Set(businessIds)];
    if (ids.length === 0) return new Map();

    const [rows, categories] = await Promise.all([
      this.store.findManyWithPins(ids),
      this.store.categoriesForMany(ids),
    ]);

    const categoryIds = new Map<string, string[]>();
    for (const category of categories) {
      const list = categoryIds.get(category.businessId) ?? [];
      list.push(category.categoryId);
      categoryIds.set(category.businessId, list);
    }

    const facts = await Promise.all(
      [...rows.values()].map(async ({ row }): Promise<BusinessQaFacts> => {
        const context = await this.businesses.configContext(row.locationId);
        return {
          businessId: row.id,
          name: row.name,
          slug: row.slug,
          published: row.status === 'published',
          categoryIds: categoryIds.get(row.id) ?? [],
          country: context.region ?? null,
        };
      }),
    );
    return new Map(facts.map((fact) => [fact.businessId, fact]));
  }

  async grounding(businessId: string): Promise<BusinessQaGrounding | null> {
    const rows = await this.store.findManyWithPins([businessId]);
    const found = rows.get(businessId);
    if (found === undefined) return null;
    const { row } = found;

    const [values, tree] = await Promise.all([
      this.store.attributesForMany([businessId]),
      this.attributes.tree({ status: 'active' }),
    ]);

    const catalogue = new Map(
      tree.flatMap((group) => group.attributes).map((attribute) => [attribute.id, attribute]),
    );

    const attributes: { label: string; value: string }[] = [];
    for (const stored of values) {
      const attribute = catalogue.get(stored.attributeId);
      if (attribute === undefined) continue;
      const rendered = formatAttributeValue(attribute, stored.value);
      if (rendered === null) continue;
      attributes.push({ label: attribute.label, value: rendered });
    }

    const hours: string[] = [];
    for (const [index, label] of DAY_LABELS.entries()) {
      const intervals = row.hours[String(index) as '0'] ?? [];
      if (intervals.length === 0) continue;
      hours.push(
        `${label} ${intervals.map((interval) => `${interval.opens}–${interval.closes}`).join(', ')}`,
      );
    }

    return {
      name: row.name,
      description: row.description,
      specialties: row.specialties,
      history: row.history,
      highlights: row.highlights,
      priceLevel: row.priceLevel,
      address: formatAddress(row.address),
      attributes,
      hours,
    };
  }
}
