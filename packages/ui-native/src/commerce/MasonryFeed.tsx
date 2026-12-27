import type { FeedProduct } from '@jeiger/contracts';
import { FlashList } from '@shopify/flash-list';
import type { ReactElement } from 'react';
import { StyleSheet, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { ProductCard, type ProductCardProps } from './ProductCard';

export interface MasonryFeedProps extends Pick<
  ProductCardProps,
  'onAction' | 'onMore' | 'revealed'
> {
  products: readonly FeedProduct[];
  /**
   * Column count.
   *
   * A **prop, not a constant**: feature map §6 puts "column/breakpoint config"
   * under Super Admin (P23 `/admin/feed/rules`), so the feed takes a configured
   * value and falls back to the shared masonry token — the same contract
   * `MasonryGrid` honours on the web. Recorded as PRD §12 question 9.
   */
  columns?: number;
  gap?: number;
  padding?: number;
  /** Above the header; `padding` unless given (a photo that starts at the top edge gives 0). */
  paddingTop?: number;
  /** Below the last card; `padding` unless given. */
  paddingBottom?: number;
  header?: ReactElement | null;
  footer?: ReactElement | null;
  onEndReached?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /**
   * TASK-101o · a cell's key. Defaults to the product id, which is not unique
   * once the same product is on the feed twice (a sponsored copy on each page
   * the feed loads); a caller that can tell copies apart passes their key.
   */
  keyOf?: (product: FeedProduct, index: number) => string;
}

/**
 * The Pinterest-style masonry feed (PDD §7, feature map §6).
 *
 * Backed by `@shopify/flash-list`, which recycles cells — a feed that scrolls
 * for hundreds of products cannot mount them all, which is what the imported
 * kit's `ScrollView` did. `masonry` and `optimizeItemArrangement` are the
 * library's own shortest-column packing, replacing the kit's hand-rolled
 * `heights.indexOf(Math.min(...))` loop (which also failed to type-check under
 * `noUncheckedIndexedAccess`).
 *
 * Note for anyone updating: FlashList **v2 has no `MasonryFlashList` export** —
 * that was v1. Masonry is a prop on `FlashList` now.
 */
export function MasonryFeed({
  products,
  columns,
  gap,
  padding,
  paddingTop,
  paddingBottom,
  header,
  footer,
  onEndReached,
  onAction,
  onMore,
  revealed,
  style,
  testID,
  keyOf,
}: MasonryFeedProps) {
  const theme = useTheme();
  const { width } = useWindowDimensions();

  const columnCount = Math.max(1, columns ?? theme.masonry.columns);
  const gutter = gap ?? theme.masonry.gap;
  const inset = padding ?? theme.space[3];

  // Each cell carries half a gutter on both sides, so the list's own padding is
  // short by that half: the outer edge is `inset` and the gap between two
  // columns is `gutter`, exactly (TASK-304 — it had been half a gutter, with the
  // right-hand column flush against its cell).
  const listPadding = Math.max(0, inset - gutter / 2);
  const columnWidth = Math.floor((width - listPadding * 2) / columnCount) - gutter;

  return (
    <FlashList
      testID={testID}
      data={products as FeedProduct[]}
      keyExtractor={(product, index) => keyOf?.(product, index) ?? product.id}
      numColumns={columnCount}
      masonry
      // Deals each card to the shortest column rather than round-robin, which
      // is what keeps a mixed-aspect feed from growing one very long column.
      optimizeItemArrangement
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.6}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        paddingHorizontal: listPadding,
        paddingTop: paddingTop ?? inset,
        paddingBottom: paddingBottom ?? inset,
      }}
      /*
       * Flattened, not passed through: FlashList types its `style` as a bare
       * `ViewStyle`, which is narrower than the `StyleProp<ViewStyle>` every
       * other React Native component takes — so an array of styles, or the
       * `cond && styles.x` a caller naturally writes, would not type-check at
       * the call site of a *shared* component. `flatten` is the boundary.
       */
      style={StyleSheet.flatten(style)}
      renderItem={({ item }) => (
        <ProductCard
          product={item}
          width={columnWidth}
          revealed={revealed}
          onAction={onAction}
          onMore={onMore}
          // P75: a card the Detox journey can long-press (the list's own id is the list).
          testID="product-card"
          style={{ marginBottom: gutter, marginRight: gutter / 2, marginLeft: gutter / 2 }}
        />
      )}
    />
  );
}
