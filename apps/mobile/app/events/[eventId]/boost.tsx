/**
 * `jeiger://events/:eventId/boost` — the organizer's Event Boost (`EVT-10`;
 * P87f · TASK-087f, over P87a's API and beside P87e's web screen; ADR-106,
 * ADR-110).
 *
 * ## What is bought here, and what is not
 *
 * The catalogue, the prices, the boosts already bought and **stopping one** are
 * all native. Paying is not: `POST /me/ads/promotions` answers a Stripe
 * *client secret*, which has to be confirmed by a Stripe SDK, and this app
 * carries none — `@stripe/stripe-react-native` is a native module with a config
 * plugin, a rebuild and a device run behind it, and P73's rule is that a native
 * dependency is not done until it has run on one. P86c made exactly this call
 * for a ticket and P77's pay link for the same reason (PRD §12 q488); the
 * pending line asked for it to be made again here rather than inherited, and it
 * is: the phone opens `/events/:id/boost` in the system browser, where Stripe
 * Elements already runs and where the whole purchase form lives.
 *
 * So this screen deliberately draws **no purchase form**. Two forms for one
 * purchase, one of which cannot finish it, is worse than one — and it would put
 * a headline and a targeting choice in the person's hands twice.
 *
 * ## The flags are asked here, because the routes do not ask them
 *
 * `GET /ads/packages` is `@Public()` and ungated, and `GET /me/ads/promotions`
 * is never gated — the `ads` and `event_boost` flags are asked **in the service
 * at the buy** (P82b). So a screen that only read the catalogue would offer to
 * sell something that the next screen refuses. It asks `/flags/evaluate` for
 * itself and requires **both**, which is `PromotionService.boostsOn`'s own
 * rule.
 *
 * That answer and the guard's can disagree for the length of the flags cache,
 * so the flag decides what to **draw** and the purchase decides what
 * **happens**. The list half is never hidden either way: a boost bought before
 * the switch was turned off stays listed and stays cancellable, because turning
 * a capability off must stop new purchases rather than strand money somebody
 * already spent.
 *
 * ## Who sees it
 *
 * The organizer alone — `assertOrganizerOwned` admits nobody else (q660), so a
 * screen drawn for anybody else could only ever refuse. A deep link that lands
 * somebody who is not the organizer says so rather than drawing an empty list.
 */

import { useCallback, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  boostsForEvent,
  boostIsCounted,
  campaignCancellableByBuyer,
  isOrganizerEvent,
  type AdCampaign,
  type AdPackage,
  type EventView,
} from '@jeiger/contracts';
import { Badge, Button, Card, formatMoney, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/dating/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { cancelBoost, isRefused, myBoosts, promotionPackages, type Read } from '@/lib/api/ads';
import { event as readEvent } from '@/lib/api/events';
import { myFlagsOf } from '@/lib/api/flags';
import { refusalOf } from '@/lib/api/refusal';
import { BOOST_STATUS_LABELS, boostRefusalSentence } from '@/lib/boost-view';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { siteBaseUrl } from '@/lib/env';

interface BoostScreenData {
  readonly event: EventView | null;
  readonly on: boolean;
  readonly packages: Read<readonly AdPackage[]>;
  readonly boosts: Read<readonly AdCampaign[]>;
}

async function load(eventId: string): Promise<BoostScreenData> {
  const [event, flags, packages, boosts] = await Promise.all([
    readEvent(eventId),
    myFlagsOf(['ads', 'event_boost']),
    promotionPackages(),
    myBoosts(),
  ]);
  return { event, on: flags.ads && flags.event_boost, packages, boosts };
}

export default function BoostScreen() {
  const theme = useTheme();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const id = String(eventId);
  const read = useDatingRead(useCallback(() => load(id), [id]));

  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const stop = useCallback(
    async (campaignId: string): Promise<void> => {
      setBusy(campaignId);
      setMessage(null);
      try {
        await cancelBoost(campaignId);
        await read.reload();
        setMessage('That boost has been stopped.');
      } catch (caught) {
        const refusal = refusalOf(caught, 'This boost could not be stopped.');
        setMessage(boostRefusalSentence(refusal.code, refusal.message));
      } finally {
        setBusy(null);
      }
    },
    [read],
  );

  if (read.value === undefined) {
    return (
      <Screen testID="boost-screen">
        <ScreenHeader title="Boost" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { event, on, packages, boosts } = read.value;

  if (event === null) {
    return (
      <Screen testID="boost-screen">
        <ScreenHeader title="Boost" />
        <View style={{ padding: theme.space[4] }}>
          <Text style={caption} testID="boost-no-event">
            That event could not be found.
          </Text>
        </View>
      </Screen>
    );
  }

  // Spending on an event is the organizer's alone (q660). Drawing the screen
  // for anybody else would be offering something the API refuses.
  if (!isOrganizerEvent(event)) {
    return (
      <Screen testID="boost-screen">
        <ScreenHeader title="Boost" />
        <View style={{ padding: theme.space[4] }}>
          <Notice testID="boost-not-yours">
            Only the person who organizes an event can boost it.
          </Notice>
        </View>
      </Screen>
    );
  }

  const mine = isRefused(boosts) || boosts === null ? [] : boostsForEvent(boosts, id);
  const running = mine.filter((boost) => boostIsCounted(boost)).length;
  const onSale =
    isRefused(packages) || packages === null
      ? []
      : packages.filter((item) => item.kind === 'event_boost' && item.active);

  return (
    <Screen insetBottom testID="boost-screen">
      <ScreenHeader title="Boost" />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          A boost puts this event higher in search and on the pages people browse, for the days the
          package runs.
        </Text>

        {/*
         * The list is never gated, so it is drawn whatever the flags say — and
         * `isRefused` here can only be a `can()` step, which the API's own
         * sentence explains.
         */}
        {isRefused(boosts) ? (
          <Notice testID="boost-list-refused">
            {boostRefusalSentence(boosts.reason ?? 'unknown', boosts.message)}
          </Notice>
        ) : mine.length === 0 ? (
          <Text style={caption} testID="boost-none">
            You have not boosted this event.
          </Text>
        ) : (
          <View style={{ gap: theme.space[3] }} testID="boost-list">
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
              {running === 1
                ? '1 boost running or waiting'
                : `${String(running)} running or waiting`}
            </Text>
            {mine.map((boost) => (
              <Card variant="glass" key={boost.id} testID={`boost-${boost.id}`}>
                <View style={{ gap: theme.space[2] }}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: theme.space[2],
                    }}
                  >
                    <Text
                      style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}
                      testID={`boost-headline-${boost.id}`}
                    >
                      {boost.creative.headline}
                    </Text>
                    <Badge size="sm" testID={`boost-status-${boost.id}`}>
                      {BOOST_STATUS_LABELS[boost.status]}
                    </Badge>
                  </View>
                  {boost.priceMinor === null ? null : (
                    <Text style={caption}>
                      {`Paid ${formatMoney(boost.priceMinor, boost.currency)}`}
                    </Text>
                  )}
                  {boost.statusNote === null ? null : (
                    <Text style={caption}>{boost.statusNote}</Text>
                  )}
                  {/*
                   * Drawn exactly where `CampaignService.cancelOwn` accepts it,
                   * because `campaignCancellableByBuyer` is derived from the
                   * transition table the service asks (P81b).
                   */}
                  {campaignCancellableByBuyer(boost.status) ? (
                    <Button
                      size="sm"
                      variant="danger"
                      loading={busy === boost.id}
                      onPress={() => void stop(boost.id)}
                      testID={`boost-cancel-${boost.id}`}
                    >
                      Stop this boost
                    </Button>
                  ) : null}
                </View>
              </Card>
            ))}
          </View>
        )}

        {message === null ? null : (
          <Text accessibilityLiveRegion="polite" style={caption} testID="boost-message">
            {message}
          </Text>
        )}

        {/*
         * The buying half. Off is drawn as a sentence rather than as nothing,
         * because an organizer who came here on purpose deserves to know that
         * the feature is not running here rather than to find an empty screen.
         */}
        {!on ? (
          <Notice testID="boost-off">
            Boosting is not available here yet. Anything you have already bought keeps running.
          </Notice>
        ) : isRefused(packages) ? (
          <Notice testID="boost-catalogue-refused">
            {boostRefusalSentence(packages.reason ?? 'unknown', packages.message)}
          </Notice>
        ) : onSale.length === 0 ? (
          <Text style={caption} testID="boost-nothing-on-sale">
            Nothing is on sale where you are.
          </Text>
        ) : (
          <View style={{ gap: theme.space[3] }} testID="boost-packages">
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>On sale</Text>
            {onSale.map((item) => {
              /*
               * The **one** price the API sent, and nothing resolves it here.
               * `GET /ads/packages` has already run `packagePriceFor` against
               * the country the edge gave it and narrowed `prices` to a single
               * entry, so the row a buyer in GB is shown carries `country:
               * 'GB'`. Calling `packagePriceFor(prices, undefined)` here would
               * ask that list for its *global* row and find none — a package
               * priced per market would render with no price at all, which is
               * q681 wearing a different hat. `apps/web`'s panel reads
               * `prices[0]` for the same reason.
               */
              const price = item.prices[0];
              return (
                <Card variant="glass" key={item.id} testID={`boost-package-${item.code}`}>
                  <View style={{ gap: theme.space[1] }}>
                    <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                      {item.name}
                    </Text>
                    {item.description === null ? null : (
                      <Text style={caption}>{item.description}</Text>
                    )}
                    <Text style={caption}>
                      {price === undefined
                        ? `${String(item.durationDays)} days`
                        : `${formatMoney(price.amountMinor, price.currency)} · ${String(item.durationDays)} days`}
                    </Text>
                  </View>
                </Card>
              );
            })}
            <Button
              variant="uv"
              onPress={() => void Linking.openURL(`${siteBaseUrl()}/events/${id}/boost`)}
              testID="boost-buy"
            >
              Buy a boost in your browser
            </Button>
            <Text style={caption}>
              Paying happens in your browser, where your card details go straight to our payment
              provider. You will come back to a boost waiting to be checked.
            </Text>
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}
