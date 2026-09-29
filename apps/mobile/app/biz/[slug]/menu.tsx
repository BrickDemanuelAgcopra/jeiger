/**
 * `jeiger://biz/:slug/menu` — a restaurant's menus and its Order buttons
 * (P98c · TASK-098c · `RST-3`, feature map §22 row 5 "Consumer"; the web's
 * `/biz/:slug/menu`).
 *
 * The listing's Order button lands here: a restaurant may offer delivery,
 * takeout and catering through different providers, so each link is its own
 * button and the guest chooses. A tap records the referral (**no session** —
 * a surface, never a person, q887), then hands the provider's `https:` page to
 * the OS. A refusal — the link stopped, the provider switched off — is the
 * API's sentence, and nothing was ordered.
 *
 * Every price is minor units of the **menu's** currency, never converted; a
 * dish with no price says so. A dietary mark the catalogue retired is not
 * drawn (`dietaryLabelsFor`, q885), nor a photograph the Private Detector
 * covered — a dish row has no room for "View anyway" (P85a).
 */

import { useCallback, useState } from 'react';
import { Image, Linking, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  dietaryLabelsFor,
  type DietaryMark,
  type MediaView,
  type OrderingMode,
  type PublicMenu,
  type PublicOrdering,
} from '@jeiger/contracts';
import { Badge, Button, formatMoney, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { business, dietaryMarks } from '@/lib/api/discovery';
import { refusalOf } from '@/lib/api/refusal';
import { orderFrom, orderingOptions, publicMenus } from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';

const MODE_LABELS = {
  delivery: 'Order delivery',
  takeout: 'Order takeout',
  catering: 'Order catering',
} as const satisfies Record<OrderingMode, string>;

export default function MenuScreen() {
  const theme = useTheme();
  const { slug } = useLocalSearchParams<{ slug: string }>();

  const load = useCallback(async () => {
    const listing = await business(slug);
    const [menus, options, marks] = await Promise.all([
      publicMenus(listing.id),
      orderingOptions(listing.id),
      dietaryMarks(),
    ]);
    return { listing, menus, options, marks };
  }, [slug]);
  const read = useDatingRead(load);

  if (read.value === undefined) {
    return (
      <Screen testID="menu-screen">
        <ScreenHeader title="Menu" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { listing, menus, options, marks } = read.value;
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <Screen testID="menu-screen">
      <ScreenHeader title={`Menu · ${listing.name}`} />
      <ScrollView
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[5] }}
        testID="menu-scroll"
      >
        {options.length === 0 ? null : <OrderPanel businessId={listing.id} options={options} />}

        {menus.length === 0 ? (
          <Text style={caption} testID="menu-none">
            This restaurant has not published a menu here.
          </Text>
        ) : (
          menus.map((menu) => <MenuBlock key={menu.id} menu={menu} marks={marks} />)
        )}
      </ScrollView>
    </Screen>
  );
}

function OrderPanel({
  businessId,
  options,
}: {
  readonly businessId: string;
  readonly options: PublicOrdering['options'];
}): React.JSX.Element {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Two links in one mode read as two identical buttons, so a repeated mode
  // names its provider; `direct`, the restaurant's own page, is never named.
  const perMode = new Map<OrderingMode, number>();
  for (const option of options) perMode.set(option.mode, (perMode.get(option.mode) ?? 0) + 1);

  const order = async (linkId: string): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const referral = await orderFrom(businessId, linkId);
      await Linking.openURL(referral.url);
    } catch (caught) {
      setProblem(
        refusalOf(caught, 'This ordering link could not be opened. Nothing was ordered.').message,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID="menu-order">
      <Text style={theme.type.h3}>Order</Text>
      {options.map((option) => (
        <Button
          key={option.linkId}
          disabled={busy}
          onPress={() => void order(option.linkId)}
          testID={`menu-order-${option.mode}-${option.provider}`}
        >
          {(perMode.get(option.mode) ?? 0) > 1 && option.provider !== 'direct'
            ? `${MODE_LABELS[option.mode]} with ${option.provider}`
            : MODE_LABELS[option.mode]}
        </Button>
      ))}
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
        You will leave JEIGER to order from the restaurant&apos;s own ordering page or provider.
        JEIGER records that an order started here, never who you are.
      </Text>
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          testID="menu-order-problem"
        >
          {problem}
        </Text>
      )}
    </View>
  );
}

function MenuBlock({
  menu,
  marks,
}: {
  readonly menu: PublicMenu;
  readonly marks: readonly DietaryMark[];
}): React.JSX.Element {
  const theme = useTheme();
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <View style={{ gap: theme.space[3] }} testID={`menu-${menu.id}`}>
      <Text accessibilityRole="header" style={theme.type.h2}>
        {menu.name}
      </Text>
      {menu.description === null ? null : <Text style={muted}>{menu.description}</Text>}
      {menu.sections.map((section) => (
        <View key={section.id} style={{ gap: theme.space[2] }}>
          <Text accessibilityRole="header" style={theme.type.h3}>
            {section.name}
          </Text>
          {section.description === null ? null : <Text style={muted}>{section.description}</Text>}
          {section.items.map((dish) => {
            const labels = [
              ...(dish.popular ? ['Popular'] : []),
              ...(dish.available ? [] : ['Unavailable today']),
              ...dietaryLabelsFor(dish, marks),
            ];
            const photo = thumbUrlOf(dish.photos[0]);
            const price =
              dish.priceMinor === null
                ? 'Price on request'
                : formatMoney(dish.priceMinor, menu.currency);
            return (
              <View
                key={dish.id}
                accessible
                accessibilityLabel={`${dish.name}, ${price}${labels.length === 0 ? '' : `, ${labels.join(', ')}`}`}
                style={{ flexDirection: 'row', gap: theme.space[3] }}
                testID={`dish-${dish.id}`}
              >
                {photo === null ? null : (
                  <Image
                    source={{ uri: photo }}
                    accessibilityIgnoresInvertColors
                    testID={`dish-photo-${dish.id}`}
                    style={{ width: 64, height: 64, borderRadius: theme.radius.input }}
                  />
                )}
                <View style={{ flex: 1, gap: theme.space[1] }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ ...theme.type.body, flexShrink: 1 }}>{dish.name}</Text>
                    <Text style={theme.type.body} testID={`dish-price-${dish.id}`}>
                      {price}
                    </Text>
                  </View>
                  {dish.description === null ? null : <Text style={muted}>{dish.description}</Text>}
                  {labels.length === 0 ? null : (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[1] }}>
                      {labels.map((label) => (
                        <Badge key={label} size="sm">
                          {label}
                        </Badge>
                      ))}
                    </View>
                  )}
                </View>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** The smallest drawable rung — and none for a photograph the Private Detector covered. */
function thumbUrlOf(photo: MediaView | undefined): string | null {
  if (photo === undefined || photo.sensitive === true) return null;
  for (const rung of ['thumb', 'small', 'medium', 'large'] as const) {
    const variant = photo.variants[rung];
    const url = variant?.url ?? variant?.signedUrl;
    if (url !== undefined) return url;
  }
  return null;
}
