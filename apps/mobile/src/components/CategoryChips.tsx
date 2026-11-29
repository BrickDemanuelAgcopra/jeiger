/**
 * The home screen's category chips (TASK-250 · `HOME-1`, `TAX-1`; the phone's
 * form of the web's `CategoryRail`, TASK-249).
 *
 * One scrolling row: **All** and each product root (venues and courts first,
 * `productCategoryTree`). Under a chosen root, a second row: **All <root>** and
 * each of its kinds — Function rooms, Basketball courts… Choosing one narrows
 * the masonry to it; a root includes every kind below it (the API resolves the
 * subtree). The same chips Yelp and Airbnb put above a phone's results: a
 * horizontal row a thumb can scroll, the chosen one filled.
 */

import { ScrollView, View } from 'react-native';
import type { CategoryLeaf, CategoryRoot } from '@jeiger/contracts';
import { Tag, useTheme } from '@jeiger/ui-native';

/** What the home screen holds: a root, and maybe one of its kinds. */
export interface CategoryChoice {
  readonly root: CategoryRoot;
  readonly child: CategoryLeaf | null;
}

/** What the feed filters on: the kind when one is chosen, else the root. */
export function categoryIdOf(choice: CategoryChoice | null): string | undefined {
  if (choice === null) return undefined;
  return choice.child?.id ?? choice.root.id;
}

export interface CategoryChipsProps {
  readonly tree: readonly CategoryRoot[];
  readonly choice: CategoryChoice | null;
  readonly onChoose: (choice: CategoryChoice | null) => void;
}

export function CategoryChips({ tree, choice, onChoose }: CategoryChipsProps) {
  const theme = useTheme();
  if (tree.length === 0) return null;

  const row = {
    gap: theme.space[2],
    paddingHorizontal: theme.space[4],
    paddingBottom: theme.space[2],
  } as const;

  return (
    <View accessibilityLabel="Categories" testID="category-chips">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={row}>
        <Tag
          size="sm"
          selected={choice === null}
          onToggle={() => onChoose(null)}
          testID="category-chip-all"
        >
          All
        </Tag>
        {tree.map((root) => (
          <Tag
            key={root.id}
            size="sm"
            selected={choice?.root.id === root.id}
            onToggle={() => onChoose({ root, child: null })}
            testID={`category-chip-${root.slug}`}
          >
            {root.name}
          </Tag>
        ))}
      </ScrollView>
      {choice === null || choice.root.children.length === 0 ? null : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={row}
          testID="subcategory-chips"
        >
          <Tag
            size="sm"
            selected={choice.child === null}
            onToggle={() => onChoose({ root: choice.root, child: null })}
            testID="subcategory-chip-all"
          >
            {`All ${choice.root.name}`}
          </Tag>
          {choice.root.children.map((child) => (
            <Tag
              key={child.id}
              size="sm"
              selected={choice.child?.id === child.id}
              onToggle={() => onChoose({ root: choice.root, child })}
              testID={`subcategory-chip-${child.slug}`}
            >
              {child.name}
            </Tag>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
