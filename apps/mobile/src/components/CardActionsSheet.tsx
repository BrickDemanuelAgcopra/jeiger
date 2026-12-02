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
 * web's submenu does; each child keeps its own gate and padlock. Since q1254
 * (owner, 2026-10-26, TASK-200) everyone sees the row: a child `can()` refused
 * outright is drawn disabled with its reason (`createUnavailable`) rather than
 * dropped. The reveal is an opacity fade, skipped under Reduce Motion
 * (WCAG 2.3.3). Tapping the card already opens the product, so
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
 * is `hide` is not drawn — except a Create Event child, which q1254 draws
 * disabled with its reason: Set Up a Date for an account with Date Mode off
 * says "Turn on Date Mode to set up a date". An `upgrade`
 * control stays, with a padlock and "upgrade required" in its name: `plan` and
 * `quota` are reasons a person can act on, and hiding a paid feature makes it
 * undiscoverable (see `Gate`).
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import {
  PRODUCT_CARD_ACTIONS,
  occasionsForVenue,
  type EventOccasion,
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

/** TASK-251b · the venue entries, after Create Event's two children. */
export const OCCASION_PLACEMENT = {
  party: { label: 'Host a Party', icon: 'party-popper' },
  game: { label: 'Get a Friendly Game Going', icon: 'trophy' },
} as const satisfies Readonly<
  Record<EventOccasion, { readonly label: string; readonly icon: IconName }>
>;

type QuickAction = {
  [A in ProductCardAction]: (typeof PLACEMENT)[A]['where'] extends 'quick' ? A : never;
}[ProductCardAction];
type CreateAction = {
  [A in ProductCardAction]: (typeof PLACEMENT)[A]['where'] extends 'create' ? A : never;
}[ProductCardAction];

/**
 * The controls the sheet draws, in screen order, for one availability map. A
 * Create Event child with a reason not to work is drawn too (q1254).
 */
export function sheetActionsFor(
  availability: Partial<Record<ProductCardAction, GateOutcome>>,
  createUnavailable: Partial<Record<CreateAction, string>> = {},
): {
  readonly quick: readonly QuickAction[];
  readonly create: readonly CreateAction[];
} {
  const offered = (action: ProductCardAction): boolean =>
    availability[action] !== 'hide' ||
    (createUnavailable as Partial<Record<ProductCardAction, string>>)[action] !== undefined;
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
  /**
   * TASK-200 (PRD §12 q1254): why `can()` refused a Create Event child
   * outright (`cardCreateEventReasons`). Given, the child is drawn disabled
   * with the sentence under it.
   */
  createUnavailable?: Partial<Record<CreateAction, string>>;
  onAction: (action: ProductCardAction, product: FeedProduct) => void;
  /**
   * TASK-251b (PRD §12 q1479): a venue's card adds Host a Party and, at a
   * sports venue, Get a Friendly Game Going under Create Event — a Meetup, so
   * under Create Meetup Event's gate and refusal. Absent, they are not drawn.
   */
  onOccasion?: (occasion: EventOccasion, product: FeedProduct) => void;
  onClose: () => void;
  /** The viewer likes this product now (TASK-182, q1292): drawn filled, named "Liked". */
  liked?: boolean;
  /** The product is in the viewer's Wishlist now. */
  wished?: boolean;
}

/** No Create Event child refused: one object, so the default is stable. */
const NONE_REFUSED: Partial<Record<CreateAction, string>> = {};

export function CardActionsSheet({
  product,
  availability,
  createUnavailable = NONE_REFUSED,
  onAction,
  onOccasion,
  onClose,
  liked = false,
  wished = false,
}: CardActionsSheetProps) {
  const theme = useTheme();
  const { quick, create } = sheetActionsFor(availability, createUnavailable);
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
  /** TASK-251b: the venue's entries, only where Create Meetup Event is offered. */
  const occasions =
    onOccasion === undefined || product === null || !create.includes('create-meetup-event')
      ? []
      : occasionsForVenue(product.venueKind);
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
              // Like and Wishlist are the viewer's state: named and filled as it is.
              const on = (action === 'like' && liked) || (action === 'wishlist' && wished);
              const label =
                action === 'like' && liked
                  ? 'Liked'
                  : action === 'wishlist' && wished
                    ? 'Wishlisted'
                    : place.label;
              return (
                <Button
                  key={action}
                  variant="secondary"
                  size="lg"
                  style={{ flex: 1, paddingHorizontal: 0 }}
                  accessibilityLabel={nameOf(action, label)}
                  onPress={press(action)}
                  testID={`card-action-${action}`}
                  iconRight={padlock(action, theme.colors.foregroundSubtle)}
                >
                  <Icon
                    name={place.icon}
                    size={18}
                    color={on ? theme.colors.brand : theme.colors.foreground}
                    fill={on ? theme.colors.brand : 'none'}
                  />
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
                  const reason = createUnavailable[action];
                  if (reason !== undefined) {
                    // q1254: drawn, explained and inert — never hidden, never a
                    // press that silently fails.
                    return (
                      <View key={action} style={{ flex: 1, gap: theme.space[1] }}>
                        <Button
                          variant={place.variant}
                          size="lg"
                          disabled
                          accessibilityLabel={`${place.label} — ${reason}`}
                          iconLeft={<Icon name={place.icon} size={16} color={onColor} />}
                          testID={`card-action-${action}`}
                        >
                          {place.label}
                        </Button>
                        <Text
                          style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
                          testID={`card-action-${action}-reason`}
                        >
                          {reason}
                        </Text>
                      </View>
                    );
                  }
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
            {creating && occasions.length > 0 ? (
              <Animated.View
                style={[{ gap: theme.space[2] }, revealStyle]}
                testID="card-action-occasions"
              >
                {occasions.map((occasion) => {
                  const { label, icon } = OCCASION_PLACEMENT[occasion];
                  const reason = createUnavailable['create-meetup-event'];
                  return (
                    <Button
                      key={occasion}
                      variant="secondary"
                      size="lg"
                      fullWidth
                      disabled={reason !== undefined}
                      accessibilityLabel={
                        reason === undefined
                          ? nameOf('create-meetup-event', label)
                          : `${label} — ${reason}`
                      }
                      iconLeft={<Icon name={icon} size={16} color={theme.colors.foreground} />}
                      iconRight={padlock('create-meetup-event', theme.colors.foreground)}
                      onPress={() => {
                        if (product !== null) onOccasion?.(occasion, product);
                      }}
                      testID={`card-action-occasion-${occasion}`}
                    >
                      {label}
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
