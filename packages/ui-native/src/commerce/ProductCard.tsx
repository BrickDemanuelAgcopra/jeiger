import type { FeedProduct, ProductCardAction } from '@jeiger/contracts';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useState } from 'react';
import {
  Animated,
  Image,
  Linking,
  Pressable,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon, type IconName } from '../core/Icon';
import { formatMoney } from '../lib/money';

/**
 * `FeedProduct` and `ProductCardAction` are the wire shapes from
 * `@jeiger/contracts` (feature map §6) — the same ones `@jeiger/ui` renders, so
 * a card means the same thing on either platform.
 */
export type { FeedProduct, ProductCardAction };

export interface ProductCardProps {
  product: FeedProduct;
  /** Column width, in points. The masonry owns the layout; the card owns the content. */
  width: number;
  /**
   * Keep the overlay actions visible. Touch has no hover, so the feed reveals
   * them on long-press — but a first-run or a11y mode may want them shown.
   */
  revealed?: boolean;
  onAction?: (action: ProductCardAction, product: FeedProduct) => void;
  /**
   * Opens the card-actions sheet — Like, Wishlist, Rate, Gift this,
   * Create Event ▸ Meetup / Date. On the web this is a dropdown menu; on a
   * phone it is a `Sheet`, which the caller owns.
   */
  onMore?: (product: FeedProduct) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The masonry product card (feature map §6).
 *
 * Carries the two overlay affordances — **Share** and **Visit Site** — plus the
 * meatball that opens the rest (**Like**, **Wishlist**, **Rate**, **Gift this**,
 * **Create Event ▸ Meetup / Date**).
 *
 * ## What changed from the imported kit
 *
 * - **Money.** The kit took `price?: number` in major units and formatted with
 *   `toLocaleString()`. It now takes the contract's integer `priceMinor` plus an
 *   ISO currency and formats through `Intl` — CLAUDE.md forbids float money.
 * - **The protection gradient is a gradient.** The kit stacked two flat rgba
 *   `View`s, which bands visibly on a photo. `expo-linear-gradient` gives the
 *   real ramp, which is what its own README recommended.
 * - **Every colour comes from the theme.** The kit hard-coded `#FCFBF9`,
 *   `rgba(23,20,18,0.72)` and friends, so the card ignored the light theme.
 * - **Long-press is announced.** A reveal that only happens on long-press is
 *   invisible to a screen-reader user unless the action is advertised, so the
 *   card exposes it as an accessibility action as well as a gesture.
 */
export function ProductCard({
  product,
  width,
  revealed,
  onAction,
  onMore,
  style,
  testID,
}: ProductCardProps) {
  const theme = useTheme();
  const [shown, setShown] = useState(Boolean(revealed));
  // A lazy `useState` initializer rather than `useRef(new Animated.Value(1))`:
  // the ref form allocates a new value on every render only to discard it,
  // and reading `.current` during render is what React 19 warns about.
  const [scale] = useState(() => new Animated.Value(1));

  const height = Math.round(width * (product.aspect ?? 1.25));
  const price = formatMoney(product.priceMinor, product.currency);
  const marker = product.sponsored ? 'Sponsored' : product.featured ? 'Featured' : null;

  const lift = useCallback(
    (to: number) => {
      Animated.spring(scale, {
        toValue: to,
        useNativeDriver: true,
        speed: 30,
        bounciness: 6,
      }).start();
    },
    [scale],
  );

  const fire = (action: ProductCardAction) => () => onAction?.(action, product);
  const reveal = useCallback(() => setShown(true), []);

  // P75: each overlay has a stable id — the Detox journey found no way to reach
  // the "…" except by a label that carries the product's name.
  const overlay = (name: IconName, label: string, onPress: () => void, id: string) => (
    <Pressable
      key={label}
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={Math.max(0, (theme.control.hitTarget - theme.control.sm - theme.space[1]) / 2)}
      onPress={onPress}
      style={{
        width: theme.control.sm + theme.space[1],
        height: theme.control.sm + theme.space[1],
        borderRadius: (theme.control.sm + theme.space[1]) / 2,
        backgroundColor: theme.colors.glass,
        borderWidth: 1,
        borderColor: theme.colors.borderStrong,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon name={name} size={theme.space[4] + theme.space[1] / 2} color={theme.palette.bone} />
    </Pressable>
  );

  return (
    <Animated.View style={[{ width, transform: [{ scale }] }, style]}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${product.name}, ${product.business}, ${price}`}
        accessibilityActions={[
          { name: 'longpress', label: 'Show card actions' },
          { name: 'magicTap', label: 'Show card actions' },
        ]}
        onAccessibilityAction={reveal}
        onPress={fire('open')}
        onLongPress={reveal}
        onPressIn={() => lift(1.02)}
        onPressOut={() => lift(1)}
        style={[
          {
            borderRadius: theme.radius.card,
            overflow: 'hidden',
            backgroundColor: theme.colors.surfaceMuted,
          },
          shown ? theme.shadows.lg : theme.shadows.sm,
        ]}
      >
        <View style={{ width, height, backgroundColor: theme.colors.surfaceMuted }}>
          {product.imageUrl ? (
            <Image
              source={{ uri: product.imageUrl }}
              style={{ width, height }}
              resizeMode="cover"
            />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
                product image
              </Text>
            </View>
          )}

          {/* The title and price sit on an arbitrary photograph, so their
              contrast comes from the card rather than from luck (WCAG 1.4.3). */}
          <LinearGradient
            pointerEvents="none"
            colors={[...theme.scrim.colors]}
            locations={[...theme.scrim.locations]}
            style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
          />

          {marker && !shown ? (
            <View
              style={{
                position: 'absolute',
                top: theme.space[3],
                left: theme.space[3],
                paddingHorizontal: theme.space[2],
                paddingVertical: theme.space[1] + 2,
                borderRadius: theme.radius.xs + 2,
                backgroundColor: product.sponsored ? theme.colors.glass : theme.colors.brand,
              }}
            >
              <Text
                style={{
                  ...theme.type.label,
                  color: product.sponsored ? theme.palette.bone : theme.colors.brandForeground,
                }}
              >
                {marker}
              </Text>
            </View>
          ) : null}

          {shown ? (
            <View
              style={{
                position: 'absolute',
                top: theme.space[2] + 2,
                right: theme.space[2] + 2,
                flexDirection: 'row',
                gap: theme.space[2] - theme.space[1] / 2,
              }}
            >
              {/*
                q987 · a sponsored card's call-tracking number: the campaign's,
                never the listing's own, so a call to it is the advertiser's.
              */}
              {product.callHref === undefined
                ? null
                : overlay(
                    'phone',
                    `Call ${product.business}`,
                    () => void Linking.openURL(product.callHref ?? ''),
                    'card-call',
                  )}
              {overlay('share-2', `Share ${product.name}`, fire('share'), 'card-share')}
              {overlay(
                'external-link',
                `Visit ${product.business}'s site`,
                fire('visit'),
                'card-visit',
              )}
              {overlay(
                'more-horizontal',
                `More actions for ${product.name}`,
                () => onMore?.(product),
                'card-more',
              )}
            </View>
          ) : null}

          <View
            style={{
              position: 'absolute',
              left: theme.space[4] - theme.space[1] / 2,
              right: theme.space[4] - theme.space[1] / 2,
              bottom: theme.space[3],
              flexDirection: 'row',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: theme.space[3] - theme.space[1] / 2,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text
                numberOfLines={2}
                style={{
                  ...theme.type.bodySm,
                  fontFamily: theme.fonts.display.semibold,
                  letterSpacing: -0.2,
                  color: theme.palette.bone,
                }}
              >
                {product.name}
              </Text>
              <Text
                numberOfLines={1}
                style={{
                  ...theme.type.caption,
                  color: theme.palette.regolith800,
                  marginTop: theme.space[1] / 2,
                }}
              >
                {product.business}
              </Text>
              {product.promotion === undefined ? null : (
                // q996 · the creative's own words, under the product they promote.
                <View testID="card-promotion" style={{ marginTop: theme.space[1] / 2 }}>
                  <Text
                    numberOfLines={2}
                    style={{
                      ...theme.type.caption,
                      fontFamily: theme.fonts.display.semibold,
                      color: theme.palette.bone,
                    }}
                  >
                    {product.promotion.headline}
                  </Text>
                  {product.promotion.coBrandLabel === undefined ? null : (
                    <View
                      style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[1] }}
                    >
                      {/* q998 · the partner's logo; decorative, the label names it. */}
                      {product.promotion.coBrandLogoUrl === undefined ? null : (
                        <Image
                          source={{ uri: product.promotion.coBrandLogoUrl }}
                          accessible={false}
                          resizeMode="contain"
                          style={{ width: theme.space[4], height: theme.space[4] }}
                          testID="card-co-brand-logo"
                        />
                      )}
                      <Text
                        numberOfLines={1}
                        style={{ ...theme.type.caption, color: theme.palette.regolith800 }}
                      >
                        {product.promotion.coBrandLabel}
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </View>

            <View
              style={{
                paddingHorizontal: theme.space[2],
                paddingVertical: theme.space[1] + 2,
                borderRadius: theme.radius.sm,
                backgroundColor: theme.colors.glass,
                borderWidth: 1,
                borderColor: theme.colors.borderStrong,
              }}
            >
              <Text style={{ ...theme.type.price, color: theme.palette.bone }}>{price}</Text>
            </View>
          </View>
        </View>
      </Pressable>
    </Animated.View>
  );
}
