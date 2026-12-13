/**
 * `scopeAttributeTree` and `listingAttributeSections` — TASK-291 (`TAX-3`,
 * PRD §12 q1499).
 *
 * The scope rule is what keeps a barber's editor from offering a plumber's
 * "Drain": a family linked anywhere on the category's path applies, and inside
 * it an attribute with category rows applies only where one of them is on the
 * path — while an attribute with no rows (everything an administrator made
 * before the rule existed) keeps applying wherever its family does.
 */

import { describe, expect, it } from 'vitest';

import {
  attributeAppliesToCategory,
  listingAttributeSections,
  scopeAttributeTree,
  type AttributeCategoryScope,
  type AttributeGroupWithAttributes,
  type AttributeWithOptions,
} from '../src/index.js';

const AT = '2026-12-13T00:00:00.000Z';

function attribute(
  id: string,
  groupId: string,
  type: AttributeWithOptions['type'] = 'boolean',
  options: AttributeWithOptions['options'] = [],
): AttributeWithOptions {
  return {
    id,
    groupId,
    key: id.replaceAll('-', '_'),
    label: id,
    type,
    filterMapping: null,
    position: 0,
    status: 'active',
    createdAt: AT,
    updatedAt: AT,
    options,
  };
}

function group(
  id: string,
  key: string,
  attributes: readonly AttributeWithOptions[],
): AttributeGroupWithAttributes {
  return {
    id,
    key,
    label: key,
    description: null,
    position: 0,
    status: 'active',
    createdAt: AT,
    updatedAt: AT,
    attributes,
  };
}

const TREE = [
  group('services', 'services', [
    attribute('services-barbers', 'services'),
    attribute('services-plumbing', 'services'),
  ]),
  group('amenities', 'amenities', [
    attribute('outdoor-seating', 'amenities'),
    attribute('admin-made', 'amenities'),
  ]),
  group('pets', 'pets', [attribute('dogs-allowed', 'pets')]),
  group('price', 'price_level', []),
];

// Beauty & Spas › Barbers; Restaurants; Home Services › Plumbing.
const LINKS = [
  { attributeId: 'services-barbers', categoryId: 'barbers' },
  { attributeId: 'services-plumbing', categoryId: 'plumbing' },
  { attributeId: 'outdoor-seating', categoryId: 'restaurants' },
  { attributeId: 'dogs-allowed', categoryId: 'restaurants' },
];

function scope(path: readonly string[], groupIds: readonly string[]): AttributeCategoryScope {
  return { categoryPath: path, groupIds, attributeLinks: LINKS };
}

describe('scopeAttributeTree', () => {
  it('offers a barber the barber services and no restaurant amenity', () => {
    const tree = scopeAttributeTree(
      TREE,
      scope(['beauty-spas', 'barbers'], ['services', 'amenities']),
    );

    expect(tree.map((g) => g.key)).toEqual(['services', 'amenities']);
    expect(tree[0]?.attributes.map((a) => a.id)).toEqual(['services-barbers']);
    // `admin-made` has no rows, so it applies wherever its family does.
    expect(tree[1]?.attributes.map((a) => a.id)).toEqual(['admin-made']);
  });

  it('matches an attribute linked to an ancestor of the category', () => {
    // Restaurants › Pizza inherits what Restaurants was given.
    const tree = scopeAttributeTree(TREE, scope(['restaurants', 'pizza'], ['amenities', 'pets']));

    expect(tree.flatMap((g) => g.attributes.map((a) => a.id))).toEqual([
      'outdoor-seating',
      'admin-made',
      'dogs-allowed',
    ]);
  });

  it('drops a family every attribute of which was scoped away, and keeps an empty one', () => {
    const tree = scopeAttributeTree(
      TREE,
      scope(['home-services', 'plumbing'], ['pets', 'price', 'services']),
    );

    expect(tree.map((g) => g.key)).toEqual(['services', 'price_level']);
    expect(tree[0]?.attributes.map((a) => a.id)).toEqual(['services-plumbing']);
  });

  it('applies nothing to an unknown category', () => {
    expect(
      scopeAttributeTree(TREE, { categoryPath: [], groupIds: [], attributeLinks: [] }),
    ).toEqual([]);
  });

  it('agrees with attributeAppliesToCategory', () => {
    const barber = scope(['beauty-spas', 'barbers'], []);
    expect(attributeAppliesToCategory('services-barbers', barber)).toBe(true);
    expect(attributeAppliesToCategory('services-plumbing', barber)).toBe(false);
    expect(attributeAppliesToCategory('admin-made', barber)).toBe(true);
  });
});

describe('listingAttributeSections', () => {
  const option = (id: string, label: string, position: number, status = 'active') => ({
    id,
    attributeId: 'x',
    key: id,
    label,
    position,
    status: status as 'active' | 'disabled',
    createdAt: AT,
    updatedAt: AT,
  });

  const catalogue = [
    group('amenities', 'amenities', [
      attribute('outdoor-seating', 'amenities'),
      attribute('dogs-allowed', 'amenities'),
      attribute('unanswered', 'amenities'),
    ]),
    group('wifi', 'wifi', [
      attribute('wifi', 'wifi', 'single_select', [
        option('free', 'Free Wi-Fi', 0),
        option('paid', 'Paid Wi-Fi', 1),
      ]),
    ]),
    group('services', 'services', [
      attribute('services-barbers', 'services', 'multi_select', [
        option('shave', 'Shave only', 2),
        option('cut', 'Haircut', 0),
        option('retired', 'Retired', 1, 'disabled'),
      ]),
    ]),
  ];

  it('draws yes and no, option labels in catalogue order, and services apart', () => {
    const sections = listingAttributeSections(
      [
        { attributeId: 'outdoor-seating', value: true },
        { attributeId: 'dogs-allowed', value: false },
        { attributeId: 'wifi', value: 'free' },
        { attributeId: 'services-barbers', value: ['shave', 'retired', 'cut', 'unknown'] },
      ],
      catalogue,
    );

    expect(sections.amenities).toEqual([
      {
        key: 'amenities',
        label: 'amenities',
        lines: [
          { key: 'outdoor_seating', label: 'outdoor-seating', answer: { kind: 'yes' } },
          { key: 'dogs_allowed', label: 'dogs-allowed', answer: { kind: 'no' } },
        ],
      },
      {
        key: 'wifi',
        label: 'wifi',
        lines: [{ key: 'wifi', label: 'wifi', answer: { kind: 'values', values: ['Free Wi-Fi'] } }],
      },
    ]);
    expect(sections.services).toEqual([
      {
        key: 'services_barbers',
        label: 'services-barbers',
        answer: { kind: 'values', values: ['Haircut', 'Shave only'] },
      },
    ]);
  });

  it('draws nothing for an attribute or a group the catalogue disabled or does not know', () => {
    const wifi = catalogue[1];
    if (wifi === undefined) throw new Error('fixture');
    const disabled = [
      catalogue[0],
      Object.assign({}, wifi, { status: 'disabled' as const }),
      catalogue[2],
    ].filter((g) => g !== undefined);
    const sections = listingAttributeSections(
      [
        { attributeId: 'wifi', value: 'free' },
        { attributeId: 'nobody-knows', value: true },
        { attributeId: 'services-barbers', value: ['retired'] },
      ],
      disabled,
    );

    expect(sections).toEqual({ amenities: [], services: [] });
  });
});
