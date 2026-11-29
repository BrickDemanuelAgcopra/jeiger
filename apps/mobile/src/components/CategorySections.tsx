/**
 * The home screen in category sections (TASK-250b · `HOME-1`, `TAX-1`; the
 * phone's form of the web home page's sections; owner 2026-11-29: cards
 * "categorized and placed where they belong", a heading for each category).
 *
 * One section per category `categorySectionsOf` names — every root with
 * nothing chosen, a chosen root's kinds — each a heading, a **See all** that
 * narrows the feed to it, and a horizontal row of its first few cards: the
 * shelf a phone's catalogue app draws (Airbnb's, the App Store's), because a
 * second masonry per category would be a list inside a list.
 *
 * The row is a plain horizontal `ScrollView`, not a recycling list: it holds at
 * most `SECTION_CARDS` cards, and the vertical page holds a handful of rows.
 */

import type { ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { CategorySection, FeedProduct, ProductCardAction } from '@jeiger/contracts';
import { Button, ProductCard, useTheme } from '@jeiger/ui-native';

/** Cards a section shows; its See all opens the whole filtered feed. */
export const SECTION_CARDS = 8;

/** A section with the cards its read answered, drawn as the feed draws them. */
export interface CategoryShelf {
  readonly section: CategorySection;
  readonly products: readonly FeedProduct[];
}

export interface CategorySectionsProps {
  readonly shelves: readonly CategoryShelf[];
  /** A card's width in points; the row scrolls sideways past the screen's edge. */
  readonly cardWidth: number;
  /** Above the first section (notices, CMS bands), inside the same scroll. */
  readonly header?: ReactNode;
  readonly onSeeAll: (section: CategorySection) => void;
  readonly onAction: (action: ProductCardAction, product: FeedProduct) => void;
  readonly onMore: (product: FeedProduct) => void;
  /** A card's key: a sponsored copy is its own card, keyed by its impression (TASK-101o). */
  readonly keyOf: (product: FeedProduct) => string;
}

export function CategorySections({
  shelves,
  cardWidth,
  header,
  onSeeAll,
  onAction,
  onMore,
  keyOf,
}: CategorySectionsProps) {
  const theme = useTheme();

  return (
    <ScrollView
      testID="category-sections"
      contentContainerStyle={{ paddingBottom: theme.space[6], gap: theme.space[5] }}
    >
      {header}
      {shelves.map(({ section, products }) => {
        const name = section.leaf.name;
        return (
          <View
            key={section.leaf.id}
            style={{ gap: theme.space[2] }}
            testID={`category-section-${section.leaf.slug}`}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: theme.space[4],
                gap: theme.space[3],
              }}
            >
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                style={{ ...theme.type.h3, color: theme.colors.foreground, flexShrink: 1 }}
              >
                {name}
              </Text>
              <Button
                variant="ghost"
                size="sm"
                accessibilityLabel={`See all ${name}`}
                onPress={() => onSeeAll(section)}
                testID={`category-section-all-${section.leaf.slug}`}
              >
                See all
              </Button>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              accessibilityLabel={`${name} near you`}
              contentContainerStyle={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}
            >
              {products.map((product) => (
                <ProductCard
                  key={keyOf(product)}
                  product={product}
                  width={cardWidth}
                  onAction={onAction}
                  onMore={onMore}
                  testID="product-card"
                />
              ))}
            </ScrollView>
          </View>
        );
      })}
    </ScrollView>
  );
}
