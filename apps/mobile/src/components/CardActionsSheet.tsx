/**
 * `HOME-3`'s card menu, as a bottom sheet — laid out as the design draws it
 * (TASK-117d · feature map §6, §12, §13).
 *
 * On the web this is a dropdown; on a phone it is a sheet, and
 * `packages/ui-native`'s `ProductCard` says so — it renders **Share** and
 * **Visit Site** on the tile and emits `onMore` for the rest, leaving the sheet
 * to the caller. This is that sheet.
 *
 * ## The design's five: four quick actions, then Create Event ▸ Meetup / Date
 *
 * The Claude Design React Native kit (`docs/design/Jeiger.zip`,
 * `ExampleApp.tsx`) draws the sheet as a row of four icon buttons — Like,
 * Wishlist, Rate, Gift this — and then the events. PRD §12 q1290 (owner,
 * 2026-10-25) makes those one **Create Event** row that expands to **Create
 * Meetup Event** and **Set Up a Date** (the UV one, Date Mode's colour), as the
 * web's submenu does; the row is drawn only when a child is, and each child
 * keeps its own gate and padlock. The reveal is an opacity fade, skipped under
 * Reduce Motion (WCAG 2.3.3). Tapping the card already opens the product, so
 * "View product" is not a row of its own.
 *
 * ## Every action has a place, and a new one is a type error
 *
 * `PLACEMENT` is keyed by the closed vocabulary (`PRODUCT_CARD_ACTIONS`), so a
 * seventh action added to contracts fails the typecheck here until somebody
 * decides where it goes — rather than silently not appearing.
 *
 * ## What is drawn is still the server's decision
 *
 * `MasonryPage.actions` carries a decision per action. A control whose outcome
 * is `hide` is not drawn — a Date Event disappears for an account with Date
 * Mode off, because its decision resolves to `mode` → `hide`. An `upgrade`
 * control stays, with a padlock and "upgrade required" in its name: `plan` and
 * `quota` are reasons a person can act on, and hiding a paid feature makes it
 * undiscoverable (see `Gate`).
 */

import { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import {
  PRODUCT_CARD_ACTIONS,
  type FeedProduct,
  type GateOutcome,
  type ProductCardAction,
} from '@jeiger/contracts';
import { Button, Icon, Sheet, useReducedMotion, useTheme, type IconName } from '@jeiger/ui-native';

type Placement =
  /** The row of icon buttons. */
  | { readonly where: 'quick'; readonly label: string; readonly icon: IconName }
  /** Under Create Event, once it is expanded. */
  | {
      readonly where: 'create';
      readonly label: string;
      readonly icon: IconName;
      readonly variant: 'secondary' | 'uv';
    }
  /** Not in the sheet: the tile carries it (Share, Visit Site) or the tap does (open). */
  | { readonly where: 'elsewhere' };

/** Where each action goes. The order of each group here is its order on screen. */
export const PLACEMENT = {
  like: { where: 'quick', label: 'Like', icon: 'heart' },
  wishlist: { where: 'quick', label: 'Wishlist', icon: 'bookmark' },
  rate: { where: 'quick', label: 'Rate', icon: 'star' },
  gift: { where: 'quick', label: 'Gift this', icon: 'gift' },
  'create-meetup-event': {
    where: 'create',
    label: 'Create Meetup Event',
    icon: 'users',
    variant: 'secondary',
  },
  'create-date-event': {
    where: 'create',
    label: 'Set Up a Date',
    icon: 'calendar-heart',
    variant: 'uv',
  },
  open: { where: 'elsewhere' },
  share: { where: 'elsewhere' },
  visit: { where: 'elsewhere' },
} as const satisfies Readonly<Record<ProductCardAction, Placement>>;

type QuickAction = {
  [A in ProductCardAction]: (typeof PLACEMENT)[A]['where'] extends 'quick' ? A : never;
}[ProductCardAction];
type CreateAction = {
  [A in ProductCardAction]: (typeof PLACEMENT)[A]['where'] extends 'create' ? A : never;
}[ProductCardAction];

/** The controls the sheet draws, in screen order, for one availability map. */
export function sheetActionsFor(availability: Partial<Record<ProductCardAction, GateOutcome>>): {
  readonly quick: readonly QuickAction[];
  readonly create: readonly CreateAction[];
} {
  const offered = (action: ProductCardAction): boolean => availability[action] !== 'hide';
  const keys = Object.keys(PLACEMENT) as ProductCardAction[];
  return {
    quick: keys.filter(
      (action): action is QuickAction => PLACEMENT[action].where === 'quick' && offered(action),
    ),
    create: keys.filter(
      (action): action is CreateAction => PLACEMENT[action].where === 'create' && offered(action),
    ),
  };
}

// Held to the vocabulary at load time as well as by the type: a placement
// table keyed by something contracts no longer lists is a stale table.
for (const action of Object.keys(PLACEMENT)) {
  if (!(PRODUCT_CARD_ACTIONS as readonly string[]).includes(action)) {
    throw new Error(`CardActionsSheet places an action contracts does not list: ${action}`);
  }
}

export interface CardActionsSheetProps {
  product: FeedProduct | null;
  availability: Partial<Record<ProductCardAction, GateOutcome>>;
  onAction: (action: ProductCardAction, product: FeedProduct) => void;
  onClose: () => void;
}

export function CardActionsSheet({
  product,
  availability,
  onAction,
  onClose,
}: CardActionsSheetProps) {
  const theme = useTheme();
  const { quick, create } = sheetActionsFor(availability);
  const reducedMotion = useReducedMotion();
  // Which product's Create Event is open: derived, so a new card — or the
  // sheet closing (`product` null) — starts collapsed without an effect.
  const [creatingFor, setCreatingFor] = useState<FeedProduct | null>(null);
  const creating = product !== null && creatingFor === product;
  const reveal = useSharedValue(0);

  useEffect(() => {
    const to = creating ? 1 : 0;
    reveal.set(reducedMotion ? to : withTiming(to, { duration: 180 }));
  }, [creating, reducedMotion, reveal]);
  const revealStyle = useAnimatedStyle(() => ({ opacity: reveal.get() }));

  const nameOf = (action: ProductCardAction, label: string): string =>
    availability[action] === 'upgrade' ? `${label} — upgrade required` : label;
  const press = (action: ProductCardAction) => () => {
    if (product !== null) onAction(action, product);
  };
  const padlock = (action: ProductCardAction, color: string) =>
    availability[action] === 'upgrade' ? <Icon name="lock" size={14} color={color} /> : undefined;

  return (
    <Sheet
      open={product !== null}
      onClose={onClose}
      title={product?.name ?? ''}
      description={product?.business}
      testID="card-actions"
    >
      <View style={{ gap: theme.space[3] }}>
        {quick.length === 0 ? null : (
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            {quick.map((action) => {
              const place = PLACEMENT[action];
              return (
                <Button
                  key={action}
                  variant="secondary"
                  size="lg"
                  style={{ flex: 1, paddingHorizontal: 0 }}
                  accessibilityLabel={nameOf(action, place.label)}
                  onPress={press(action)}
                  testID={`card-action-${action}`}
                  iconRight={padlock(action, theme.colors.foregroundSubtle)}
                >
                  <Icon name={place.icon} size={18} color={theme.colors.foreground} />
                </Button>
              );
            })}
          </View>
        )}

        {create.length === 0 ? null : (
          <>
            <Button
              variant="secondary"
              size="lg"
              fullWidth
              expanded={creating}
              accessibilityLabel="Create Event"
              iconLeft={<Icon name="calendar-plus" size={16} color={theme.colors.foreground} />}
              iconRight={
                <Icon
                  name={creating ? 'chevron-down' : 'chevron-right'}
                  size={16}
                  color={theme.colors.foregroundSubtle}
                />
              }
              onPress={() => setCreatingFor(creating ? null : product)}
              testID="card-action-create-event"
            >
              Create Event
            </Button>
            {creating ? (
              <Animated.View
                style={[{ flexDirection: 'row', gap: theme.space[2] }, revealStyle]}
                testID="card-action-create-children"
              >
                {create.map((action) => {
                  const place = PLACEMENT[action];
                  const onColor =
                    place.variant === 'uv' ? theme.colors.uvForeground : theme.colors.foreground;
                  return (
                    <Button
                      key={action}
                      variant={place.variant}
                      size="lg"
                      style={{ flex: 1 }}
                      accessibilityLabel={nameOf(action, place.label)}
                      iconLeft={<Icon name={place.icon} size={16} color={onColor} />}
                      iconRight={padlock(action, onColor)}
                      onPress={press(action)}
                      testID={`card-action-${action}`}
                    >
                      {place.label}
                    </Button>
                  );
                })}
              </Animated.View>
            ) : null}
          </>
        )}
      </View>
    </Sheet>
  );
}
