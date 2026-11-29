/**
 * TASK-250 · `HOME-1`, `TAX-1`: the phone's home screen filters the masonry by
 * the product catalogue — All, each root (venues and courts first, the rule the
 * web header applies), and under a chosen root its kinds.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { productCategoryTree, type Category } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { CategoryChips, categoryIdOf, type CategoryChoice } from '@/components/CategoryChips';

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

async function draw(choice: CategoryChoice | null, onChoose = jest.fn()) {
  await render(
    <ThemeProvider>
      <CategoryChips tree={TREE} choice={choice} onChoose={onChoose} />
    </ThemeProvider>,
  );
  return onChoose;
}

describe('the category tree on the phone', () => {
  it('puts venues and courts first, then the rest in the taxonomy order', () => {
    expect(TREE.map((root) => root.slug)).toEqual([
      'events-venues',
      'sports-recreation',
      'food-drink',
    ]);
    expect(TREE[1]?.children.map((child) => child.name)).toEqual([
      'Basketball courts',
      'Tennis courts',
    ]);
  });

  it('filters on the kind when one is chosen, else the root, else nothing', () => {
    const sports = TREE[1]!;
    expect(categoryIdOf(null)).toBeUndefined();
    expect(categoryIdOf({ root: sports, child: null })).toBe('sports');
    expect(categoryIdOf({ root: sports, child: sports.children[0]! })).toBe('hoops');
  });
});

describe('CategoryChips', () => {
  it('draws All and every root, and no kinds until a root is chosen', async () => {
    await draw(null);
    for (const name of ['All', 'Venues & Spaces', 'Sports & Courts', 'Food & Drink']) {
      expect(screen.getByText(name)).toBeTruthy();
    }
    expect(screen.queryByTestId('subcategory-chips')).toBeNull();
  });

  it('chooses a root, and under it a kind', async () => {
    const onChoose = await draw(null);
    await fireEvent.press(screen.getByTestId('category-chip-sports-recreation'));
    expect(onChoose).toHaveBeenLastCalledWith({ root: TREE[1], child: null });
  });

  it('draws the chosen root kinds, All first, and chooses one', async () => {
    const sports = TREE[1]!;
    const onChoose = await draw({ root: sports, child: null });
    expect(screen.getByText('All Sports & Courts')).toBeTruthy();
    expect(screen.getByText('Tennis courts')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('subcategory-chip-basketball-courts'));
    expect(onChoose).toHaveBeenLastCalledWith({ root: sports, child: sports.children[0] });
    await fireEvent.press(screen.getByTestId('category-chip-all'));
    expect(onChoose).toHaveBeenLastCalledWith(null);
  });

  it('draws nothing when the tree could not be read', async () => {
    await render(
      <ThemeProvider>
        <CategoryChips tree={[]} choice={null} onChoose={jest.fn()} />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('category-chips')).toBeNull();
  });
});
