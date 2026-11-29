/**
 * TASK-250b · `HOME-1`, `TAX-1`: the phone's home screen in category sections —
 * one per root with nothing chosen, one per kind under a chosen root (the rule
 * the web home page asks, `categorySectionsOf`), each a heading, See all and a
 * row of its cards.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  categorySectionsOf,
  productCategoryTree,
  type Category,
  type FeedProduct,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { CategorySections, type CategoryShelf } from '@/components/CategorySections';

function row(
  id: string,
  slug: string,
  name: string,
  parentId: string | null,
  position = 0,
): Category {
  return {
    id,
    slug,
    name,
    parentId,
    position,
    kind: 'product',
    status: 'active',
  } as unknown as Category;
}

const TREE = productCategoryTree([
  row('food', 'food-drink', 'Food & Drink', null, 0),
  row('bakery', 'bakeries', 'Bakeries', 'food'),
  row('sports', 'sports-recreation', 'Sports & Courts', null, 5),
  row('hoops', 'basketball-courts', 'Basketball courts', 'sports', 0),
  row('tennis', 'tennis-courts', 'Tennis courts', 'sports', 1),
  row('venues', 'events-venues', 'Venues & Spaces', null, 9),
  row('rooms', 'function-rooms', 'Function rooms', 'venues'),
]);

function product(id: string, name: string): FeedProduct {
  return { id, name, business: 'Ironpost Hoops', priceMinor: 2500, currency: 'USD' };
}

describe('categorySectionsOf on the phone', () => {
  it('is every root with nothing chosen, venues and courts first', () => {
    expect(categorySectionsOf(TREE, null).map((section) => section.leaf.name)).toEqual([
      'Venues & Spaces',
      'Sports & Courts',
      'Food & Drink',
    ]);
  });

  it('is a chosen root’s kinds when it has two or more, else nothing', () => {
    const sports = TREE[1]!;
    const kinds = categorySectionsOf(TREE, { root: sports, child: null });
    expect(kinds.map((section) => [section.root.slug, section.child?.slug])).toEqual([
      ['sports-recreation', 'basketball-courts'],
      ['sports-recreation', 'tennis-courts'],
    ]);
    expect(categorySectionsOf(TREE, { root: sports, child: sports.children[0]! })).toEqual([]);
    expect(categorySectionsOf(TREE, { root: TREE[0]!, child: null })).toEqual([]);
  });
});

describe('CategorySections', () => {
  const sections = categorySectionsOf(TREE, null);
  const shelves: CategoryShelf[] = [
    { section: sections[0]!, products: [product('p-hall', 'Brasswick Hall — main room')] },
    {
      section: sections[1]!,
      products: [product('p-hoops', 'Full court, one hour'), product('p-net', 'Clay court')],
    },
  ];

  async function draw(onSeeAll = jest.fn()) {
    await render(
      <ThemeProvider>
        <CategorySections
          shelves={shelves}
          cardWidth={160}
          onSeeAll={onSeeAll}
          onAction={jest.fn()}
          onMore={jest.fn()}
          keyOf={(shown) => shown.id}
        />
      </ThemeProvider>,
    );
    return onSeeAll;
  }

  it('heads each section with its category and draws its own cards under it', async () => {
    await draw();
    expect(screen.getAllByRole('header').map((node) => node.props.children)).toEqual([
      'Venues & Spaces',
      'Sports & Courts',
    ]);
    expect(screen.getByTestId('category-section-events-venues')).toHaveTextContent(
      /Brasswick Hall — main room/u,
    );
    const courts = screen.getByTestId('category-section-sports-recreation');
    expect(courts).toHaveTextContent(/Full court, one hour/u);
    expect(courts).toHaveTextContent(/Clay court/u);
    expect(courts).not.toHaveTextContent(/Brasswick Hall/u);
  });

  it('See all chooses that section’s category', async () => {
    const onSeeAll = await draw();
    await fireEvent.press(screen.getByTestId('category-section-all-sports-recreation'));
    expect(onSeeAll).toHaveBeenCalledWith(sections[1]);
  });
});
