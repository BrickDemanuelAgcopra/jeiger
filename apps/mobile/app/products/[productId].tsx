/**
 * A product, with every `HOME-3` card action as a real control.
 *
 * The screen a masonry card opens, and the one the `rate` action routes to:
 * a star picker inside a menu row would be a second, worse composer for the
 * same review, so both paths end here.
 *
 * ## `can()` decides what is offered, and this screen never reads a plan
 *
 * `PRODUCT_CARD_ACTION_FEATURE_KEYS` maps each gated action to its feature key,
 * and `gateAll` resolves them in one round trip. `Gate` then renders allow,
 * upgrade-prompt or nothing — which is the three-way split `gateOutcome`
 * defines, and the reason `flag`, `geo`, `mode` and `role` denials *hide*
 * rather than disable: a disabled button with no explanation advertises an
 * unreleased feature or names a country restriction.
 *
 * Create Event is the exception (owner, 2026-10-26, PRD §12 q1254, TASK-200):
 * everyone sees it and both its children, and a child refused for one of those
 * four is drawn disabled **with** its explanation (`cardCreateEventReasons`).
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import {
  AD_UNIT_PARAM,
  PRODUCT_CARD_ACTION_FEATURE_KEYS,
  gateOutcome,
  type Decision,
  type FeatureKey,
  type GateOutcome,
  type Product,
} from '@jeiger/contracts';
import { Badge, Button, formatMoney, GlassSurface, Icon, useTheme } from '@jeiger/ui-native';

import { Gate } from '@/components/Gate';
import { ProductEvents } from '@/components/ProductEvents';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { product } from '@/lib/api/discovery';
import { giftCheckoutUrl } from '@/lib/api/gifts';
import {
  cardCreateEventReasons,
  createEventDraft,
  recordProductAction,
  type CreateEventAction,
} from '@/lib/api/feed';
import { rememberAdHandoff } from '@/lib/ad-handoff';
import { canAll } from '@/lib/can';
import { shareUrlFor } from '@/lib/deep-links';
import { useAnalyticsView } from '@/lib/use-analytics-view';

/** Whether a `Gate` with this outcome draws anything. */
const offered = (outcome: GateOutcome | undefined): boolean =>
  outcome !== undefined && outcome !== 'hide';

/** The gated actions, as feature keys. Ungated ones are not asked about. */
const GATED_KEYS = Object.values(PRODUCT_CARD_ACTION_FEATURE_KEYS) as readonly FeatureKey[];

export default function ProductScreen() {
  const theme = useTheme();
  const { productId, [AD_UNIT_PARAM]: unitParam } = useLocalSearchParams<{
    productId: string;
    [AD_UNIT_PARAM]?: string;
  }>();
  // P89 · `HOME-6`: one product view per visit (`product.view`).
  useAnalyticsView('product.view', productId);

  const [item, setItem] = useState<Product | null>(null);
  const [gates, setGates] = useState<Partial<Record<FeatureKey, GateOutcome>>>({});
  // q1254: why a Create Event child is refused outright, drawn under it.
  const [refusals, setRefusals] = useState<Partial<Record<CreateEventAction, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // q1290: Create Event expands to Create Meetup Event and Set Up a Date.
  const [creating, setCreating] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (productId === undefined) return;
    setError(null);

    try {
      // One round trip for every gate, which is what `can.ts`'s memo and
      // coalescing are for — a `Gate` per control resolving its own key would
      // be six requests for one screen.
      const [next, decisions] = await Promise.all([
        product(productId),
        canAll(GATED_KEYS).catch((): Partial<Record<FeatureKey, Decision>> => ({})),
      ]);
      // q987 · a sponsored press's unit id, for the listing's Website button.
      rememberAdHandoff(next.businessId, unitParam);
      setItem(next);
      const outcomes: Partial<Record<FeatureKey, GateOutcome>> = {};
      for (const [key, decision] of Object.entries(decisions) as [FeatureKey, Decision][]) {
        outcomes[key] = gateOutcome(decision);
      }
      setGates(outcomes);
      const meetup = decisions['event.create.meetup'];
      const date = decisions['event.create.date'];
      setRefusals(
        cardCreateEventReasons({
          ...(meetup === undefined ? {} : { 'create-meetup-event': meetup }),
          ...(date === undefined ? {} : { 'create-date-event': date }),
        }),
      );
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [productId, unitParam]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (error !== null) {
    return (
      <Screen testID="product-screen">
        <ScreenHeader title="Product" />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (item === null) {
    return (
      <Screen testID="product-screen">
        <ScreenHeader title="Product" />
        <Loading />
      </Screen>
    );
  }

  const act = async (run: () => Promise<void>, message: string): Promise<void> => {
    try {
      await run();
      setNotice(message);
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  const draft = async (type: 'meetup' | 'date'): Promise<void> => {
    // PRD §12 q450: a Date Event asks who it is with before the draft exists.
    if (type === 'date') {
      router.push({ pathname: '/events/date-with', params: { productId: item.id } });
      return;
    }
    try {
      const created = await createEventDraft({ fromProductId: item.id, type });
      router.push({ pathname: '/events/new', params: { draftId: created.id } });
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  return (
    <Screen scroll insetBottom testID="product-screen">
      <ScreenHeader title={item.name} />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <GlassSurface>
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.price, color: theme.colors.foreground }}>
              {/* Integer minor units, formatted through `Intl` — CLAUDE.md
                  forbids float money, and the card does the same. */}
              {item.priceMinor === null
                ? 'Price on request'
                : formatMoney(item.priceMinor, item.currency)}
            </Text>
            {item.description === null ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {item.description}
              </Text>
            )}
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Badge size="sm" mono>
                {item.stockStatus}
              </Badge>
              {item.featured ? (
                <Badge tone="ember" size="sm">
                  Featured
                </Badge>
              ) : null}
            </View>
          </View>
        </GlassSurface>

        <View style={{ gap: theme.space[2] }}>
          <Button
            fullWidth
            onPress={() => void act(() => recordProductAction(item.id, { type: 'like' }), 'Liked.')}
            testID="product-like"
          >
            Like
          </Button>

          <Button
            variant="secondary"
            fullWidth
            onPress={() =>
              void act(
                () => recordProductAction(item.id, { type: 'wishlist' }),
                'Saved to your wishlist.',
              )
            }
            testID="product-wishlist"
          >
            Save to wishlist
          </Button>

          <Button
            variant="secondary"
            fullWidth
            onPress={() =>
              void act(
                () => recordProductAction(item.id, { type: 'share' }),
                shareUrlFor(`/products/${item.id}`) ?? 'Could not build a link.',
              )
            }
            testID="product-share"
          >
            Share
          </Button>

          {/* q1290: one Create Event; each child keeps its own gate and upgrade
            message. q1254: a child refused outright is drawn disabled with its
            reason, so Create Event shows whenever either child has an answer. */}
          {offered(gates['event.create.meetup']) ||
          offered(gates['event.create.date']) ||
          Object.keys(refusals).length > 0 ? (
            <Button
              variant="secondary"
              fullWidth
              expanded={creating}
              iconLeft={<Icon name="calendar-plus" size={16} color={theme.colors.foreground} />}
              iconRight={
                <Icon
                  name={creating ? 'chevron-down' : 'chevron-right'}
                  size={16}
                  color={theme.colors.foregroundSubtle}
                />
              }
              onPress={() => setCreating((open) => !open)}
              testID="product-create-event"
            >
              Create Event
            </Button>
          ) : null}

          {creating ? (
            <>
              {refusals['create-meetup-event'] === undefined ? (
                <Gate
                  outcome={gates['event.create.meetup']}
                  upgradeMessage="Creating Meetup Events needs a different plan."
                  testID="gate-meetup"
                >
                  <Button
                    variant="secondary"
                    fullWidth
                    onPress={() => void draft('meetup')}
                    testID="product-meetup"
                  >
                    Create Meetup Event
                  </Button>
                </Gate>
              ) : (
                <RefusedChild
                  label="Create Meetup Event"
                  reason={refusals['create-meetup-event']}
                  variant="secondary"
                  testID="product-meetup"
                />
              )}

              {refusals['create-date-event'] === undefined ? (
                <Gate
                  outcome={gates['event.create.date']}
                  upgradeMessage="Creating Date Events needs a different plan."
                  testID="gate-date"
                >
                  <Button
                    variant="uv"
                    fullWidth
                    onPress={() => void draft('date')}
                    testID="product-date"
                  >
                    Set Up a Date
                  </Button>
                </Gate>
              ) : (
                <RefusedChild
                  label="Set Up a Date"
                  reason={refusals['create-date-event']}
                  variant="uv"
                  testID="product-date"
                />
              )}
            </>
          ) : null}

          <Gate
            outcome={gates['gift.send']}
            upgradeMessage="Gifting needs a different plan."
            testID="gate-gift"
          >
            <Button
              variant="secondary"
              fullWidth
              // P76 · `HOME-5`: opens the web checkout in the system browser;
              // the phone takes no card for a gift (PRD §12 q474, q688).
              onPress={() =>
                void WebBrowser.openBrowserAsync(giftCheckoutUrl(String(productId))).then(() =>
                  setNotice(
                    'Finished paying? Your gift appears under Profile ▸ Gifts ▸ Gifts you sent.',
                  ),
                )
              }
              testID="product-gift"
            >
              Gift this
            </Button>
          </Gate>
        </View>

        {/* TASK-132b · HOME-8: the events that use this product as their Theme. */}
        <ProductEvents productId={item.id} />

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="product-notice"
          >
            {notice}
          </Text>
        )}
      </View>
    </Screen>
  );
}

/**
 * A Create Event child `can()` refused outright (q1254): drawn, explained and
 * inert — never hidden, never a press that silently fails.
 */
function RefusedChild({
  label,
  reason,
  variant,
  testID,
}: {
  readonly label: string;
  readonly reason: string;
  readonly variant: 'secondary' | 'uv';
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[1] }}>
      <Button
        variant={variant}
        fullWidth
        disabled
        accessibilityLabel={`${label} — ${reason}`}
        testID={testID}
      >
        {label}
      </Button>
      <Text
        style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
        testID={`${testID}-reason`}
      >
        {reason}
      </Text>
    </View>
  );
}
