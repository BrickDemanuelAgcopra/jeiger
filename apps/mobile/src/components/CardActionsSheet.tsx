/**
 * `HOME-3`'s card menu, as a bottom sheet.
 *
 * On the web this is a dropdown; on a phone it is a sheet, and
 * `packages/ui-native`'s `ProductCard` says so — it renders **Share** and
 * **Visit Site** on the tile and emits `onMore` for the rest, leaving the sheet
 * to the caller. This is that sheet.
 *
 * ## The menu is built from the availability map, not from a list
 *
 * `MasonryPage.actions` carries a decision per action, and
 * `PRODUCT_CARD_ACTIONS` is the closed vocabulary. So the rows are the
 * *intersection*: every catalogued action whose outcome is not `hide`. A
 * hard-coded list of six rows would go stale the day a seventh action is added
 * — and `MasonryActionsSchema`'s own comment makes that the point of sending
 * ungated actions explicitly rather than letting a client decide which have
 * gates.
 *
 * ## Create Event is two rows, not one
 *
 * `PRODUCT_CARD_ACTIONS` has `create-meetup-event` and `create-date-event` as
 * separate members, and `event.ts` explains why: *"a caller cannot handle
 * 'create an event' while forgetting which kind — the two take different forms,
 * different entitlements and, for a Date Event, Date Mode."* A Date Event row
 * disappears for an account with Date Mode off, because its decision resolves
 * to `mode` → `hide`, which is the whole mechanism working.
 */

import { Pressable, Text, View } from 'react-native';
import {
  PRODUCT_CARD_ACTIONS,
  type FeedProduct,
  type GateOutcome,
  type ProductCardAction,
} from '@jeiger/contracts';
import { Icon, Sheet, useTheme, type IconName } from '@jeiger/ui-native';

/** The label and icon each action shows. The order here is the order on screen. */
const ROWS: Readonly<Record<ProductCardAction, { label: string; icon: IconName }>> = {
  open: { label: 'View product', icon: 'package' },
  like: { label: 'Like', icon: 'heart' },
  wishlist: { label: 'Save to a collection', icon: 'bookmark' },
  rate: { label: 'Rate it', icon: 'star' },
  gift: { label: 'Gift this', icon: 'gift' },
  'create-meetup-event': { label: 'Create a Meetup Event', icon: 'calendar-plus' },
  'create-date-event': { label: 'Create a Date Event', icon: 'calendar-heart' },
  share: { label: 'Share', icon: 'share-2' },
  visit: { label: 'Visit site', icon: 'external-link' },
};

/**
 * The two the tile already carries.
 *
 * Omitted from the sheet so the same action is not offered twice in two
 * places — `ProductCard` renders Share and Visit Site as overlay controls.
 */
const ON_THE_TILE: ReadonlySet<ProductCardAction> = new Set(['share', 'visit']);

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

  const actions = PRODUCT_CARD_ACTIONS.filter(
    (action) => !ON_THE_TILE.has(action) && availability[action] !== 'hide',
  );

  return (
    <Sheet
      open={product !== null}
      onClose={onClose}
      title={product?.name ?? ''}
      description={product?.business}
      testID="card-actions"
    >
      <View style={{ gap: theme.space[1] }}>
        {actions.map((action) => {
          const row = ROWS[action];
          // `upgrade` rows stay, with the padlock: `plan` and `quota` are the
          // reasons a person can act on, and hiding a paid feature makes it
          // undiscoverable. See `Gate`.
          const gated = availability[action] === 'upgrade';

          return (
            <Pressable
              key={action}
              testID={`card-action-${action}`}
              accessibilityRole="button"
              accessibilityLabel={gated ? `${row.label} — upgrade required` : row.label}
              onPress={() => {
                if (product !== null) onAction(action, product);
              }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                // The 44pt floor (WCAG 2.5.5); a menu row is the control most
                // often made too small.
                minHeight: theme.control.md,
                paddingHorizontal: theme.space[3],
                borderRadius: theme.radius.input,
                backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
              })}
            >
              <Icon name={row.icon} size={20} color={theme.colors.foregroundMuted} />
              <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
                {row.label}
              </Text>
              {gated ? <Icon name="lock" size={16} color={theme.colors.foregroundSubtle} /> : null}
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}
