/**
 * Plans & purchases (P78 · `PAY-1` mobile, `PLAN-1`; ADR-086 §7).
 *
 * Three things, each the API's or the store's answer rather than the phone's:
 *
 * - **Your plan** — `GET /me/subscriptions`, whatever bills it. A store
 *   subscription is managed in the store (JEIGER cannot cancel Apple's or
 *   Google's billing — the API answers 409 `managed_by_store`), so its only
 *   control is the store's own subscriptions page. A web one says where it is
 *   managed.
 * - **Plans** — the catalogue the API maps to store products, at the store's
 *   own localised price. A plan already held is not offered again.
 * - **Restore purchases** — everything the store says this device owns, sent
 *   in one call. Its idempotency key is minted on the tap and reused only if
 *   that tap's request failed.
 *
 * The fuller plan screen the upgrade notices will link to is TASK-094's.
 */

import { useCallback, useRef, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { storeManageUrl, type BillingSubscription } from '@jeiger/contracts';
import { Button, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { newIdempotencyKey } from '@/lib/api/idempotency';
import { mySubscriptions } from '@/lib/api/store';
import {
  intervalWord,
  LIVE_STATUSES,
  manageLabel,
  STORE_UNAVAILABLE,
  subscriptionSentence,
} from '@/lib/billing/copy';
import { restoreSentence } from '@/lib/billing/purchase-flow';
import { useStoreSession } from '@/lib/billing/use-store-session';

export default function PurchasesScreen() {
  const theme = useTheme();
  const [subscriptions, setSubscriptions] = useState<readonly BillingSubscription[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const restoreKey = useRef<string | null>(null);

  const read = useCallback(async () => {
    try {
      setSubscriptions(await mySubscriptions());
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const { session, busy, notice, buy } = useStoreSession(() => void read());

  const restore = async () => {
    if (session == null) return;
    setRestoring(true);
    setRestoreNotice(null);
    restoreKey.current ??= newIdempotencyKey();
    try {
      const result = await session.restore(restoreKey.current);
      restoreKey.current = null;
      setRestoreNotice(restoreSentence(result));
      await read();
    } catch (caught) {
      // The key stays: tapping again is a retry of the same restore.
      setRestoreNotice(describeError(caught));
    } finally {
      setRestoring(false);
    }
  };

  if (error !== null && subscriptions === null) {
    return (
      <Screen testID="purchases-screen">
        <ScreenHeader title="Plans & purchases" />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }
  if (subscriptions === null || session === undefined) {
    return (
      <Screen testID="purchases-screen">
        <ScreenHeader title="Plans & purchases" />
        <Loading />
      </Screen>
    );
  }

  const live = subscriptions.filter((subscription) => LIVE_STATUSES.has(subscription.status));
  const held = new Set(live.map((subscription) => subscription.planId));
  const offered = (session?.plans ?? []).filter((plan) => !held.has(plan.planId));
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  const heading = { ...theme.type.h3, color: theme.colors.foreground };

  const manage = (subscription: BillingSubscription) => {
    if (session != null && subscription.store === session.store) {
      void session.manage(subscription.storeProductId);
    } else if (subscription.store !== 'web') {
      void Linking.openURL(storeManageUrl(subscription.store));
    }
  };

  return (
    <Screen testID="purchases-screen">
      <ScreenHeader title="Plans & purchases" />
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <Card>
          <View style={{ gap: theme.space[2] }} testID="purchases-current">
            <Text style={heading} accessibilityRole="header">
              Your plan
            </Text>
            {live.length === 0 ? (
              <Text style={caption}>You are not subscribed to a plan.</Text>
            ) : (
              live.map((subscription) => {
                const name =
                  session?.plans.find((plan) => plan.planId === subscription.planId)?.name ??
                  'Your plan';
                return (
                  <View
                    key={subscription.id}
                    style={{ gap: theme.space[1] }}
                    testID={`subscription-${subscription.id}`}
                  >
                    <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                      {name}
                    </Text>
                    <Text style={caption}>{subscriptionSentence(subscription)}</Text>
                    {subscription.store === 'web' ? (
                      <Text style={caption}>{manageLabel('web')}</Text>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onPress={() => manage(subscription)}
                        testID={`manage-${subscription.id}`}
                      >
                        {manageLabel(subscription.store)}
                      </Button>
                    )}
                  </View>
                );
              })
            )}
          </View>
        </Card>

        <Card>
          <View style={{ gap: theme.space[2] }} testID="purchases-plans">
            <Text style={heading} accessibilityRole="header">
              Plans
            </Text>
            {session === null ? (
              <Text style={caption} testID="purchases-unavailable">
                {STORE_UNAVAILABLE}
              </Text>
            ) : offered.length === 0 ? (
              <Text style={caption}>There is no other plan to buy here.</Text>
            ) : (
              offered.map((plan) => (
                <Button
                  key={plan.productId}
                  variant="uv"
                  loading={busy === plan.productId}
                  disabled={busy !== null}
                  onPress={() => void buy(plan.productId, 'subscription')}
                  accessibilityLabel={`Subscribe to ${plan.name}, ${plan.displayPrice} ${intervalWord(plan.interval)}`}
                  testID={`subscribe-${plan.planId}`}
                >
                  {`${plan.name} · ${plan.displayPrice} ${intervalWord(plan.interval)}`}
                </Button>
              ))
            )}
            {notice === null ? null : (
              <Text style={caption} accessibilityLiveRegion="polite" testID="purchases-notice">
                {notice}
              </Text>
            )}
          </View>
        </Card>

        {session === null ? null : (
          <Card>
            <View style={{ gap: theme.space[2] }}>
              <Button
                variant="secondary"
                loading={restoring}
                onPress={() => void restore()}
                testID="purchases-restore"
              >
                Restore purchases
              </Button>
              <Text style={caption}>
                Bought on another phone, or reinstalled? This finds what the store says you own.
              </Text>
              {restoreNotice === null ? null : (
                <Text style={caption} accessibilityLiveRegion="polite" testID="restore-notice">
                  {restoreNotice}
                </Text>
              )}
            </View>
          </Card>
        )}
      </ScrollView>
    </Screen>
  );
}
