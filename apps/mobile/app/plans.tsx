/**
 * `/plans` — the phone's plan screen (TASK-094i · `PLAN-1`, `PAY-1` mobile;
 * feature map §29 "consumer plans", §39 "Pay-to-remove-ads conversion"; the
 * web's `/plans`, P94a).
 *
 * Where every upgrade prompt on the phone leads — `UpgradeNotice` for a `plan`
 * or `quota` denial, an ad slot's **Remove ads** (`plansPath({ promptId })`),
 * Settings ▸ Plans & purchases — and what a web link to `/plans` opens when
 * Android's association hands it to the app. It replaces P94h's redirect and
 * P78's Purchases screen, whose three parts it keeps (your plan, the plans,
 * Restore purchases); `/settings/purchases` now redirects here.
 *
 * ## Two sources, and which one says what
 *
 * - `GET /plans?audience=consumer` names the plans, describes them and says
 *   which is the free tier. Its **price is never drawn**: it is the web's card
 *   price, and on the phone the only price is the store's own (App Store and
 *   Play rules; `StoreCatalogSchema`'s note).
 * - The store session (P78) says which of those plans **this device's store
 *   sells** and at what localised price.
 *
 * Which control each card offers is `storePlanControlOf` (contracts) over the
 * plan, the live subscription, and whether the store sold it — never a plan's
 * name or slug. With a subscription live, no card offers a purchase: a second
 * store product beside a live one bills twice, so the card sends the person to
 * where the live one is managed. A plan the store does not sell says only that
 * — store rules forbid pointing a buyer at another way to pay.
 *
 * ## The two query values
 *
 * `?plan=` highlights one card (a denial's `upgradePath` is a plan id);
 * `?promptId=` only adds the sentence about ad-free plans. Neither is rendered
 * as text, and the prompt is sent nowhere: a store purchase cannot carry it
 * (PRD §12 q852).
 */

import { useCallback, useRef, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import {
  plansPath,
  planScreenLiveOf,
  storeManageUrl,
  storePlanControlOf,
  type BillingSubscription,
  type PublicPlan,
} from '@jeiger/contracts';
import { Badge, Button, Card, GlassSurface, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { newIdempotencyKey } from '@/lib/api/idempotency';
import { consumerPlans } from '@/lib/api/plans';
import { mySubscriptions } from '@/lib/api/store';
import {
  intervalWord,
  manageLabel,
  STORE_UNAVAILABLE,
  subscriptionSentence,
} from '@/lib/billing/copy';
import {
  adPromptOf,
  highlightedPlanOf,
  planControlSentence,
  PLANS_COPY,
  SUBSCRIPTION_STATUS_WORDS,
} from '@/lib/billing/plan-copy';
import { restoreSentence } from '@/lib/billing/purchase-flow';
import { useStoreSession } from '@/lib/billing/use-store-session';
import { useSession } from '@/lib/session/use-session';

interface PlanReads {
  readonly plans: readonly PublicPlan[] | null;
  /** `null` when signed in and the read failed — then nothing is offered. */
  readonly subscriptions: readonly BillingSubscription[] | null;
}

export default function PlansScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ plan?: string; promptId?: string }>();
  const highlighted = highlightedPlanOf(params.plan);
  const adPrompt = adPromptOf(params.promptId);
  const signedIn = useSession().status === 'signed-in';
  const [reads, setReads] = useState<PlanReads | undefined>(undefined);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const restoreKey = useRef<string | null>(null);

  const read = useCallback(async () => {
    const [plans, subscriptions] = await Promise.all([
      consumerPlans().catch(() => null),
      signedIn ? mySubscriptions().catch(() => null) : Promise.resolve([]),
    ]);
    setReads({ plans, subscriptions });
  }, [signedIn]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  // A purchase nudges and the API answers (P73): re-read, never patch.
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

  if (reads === undefined || session === undefined) {
    return (
      <Screen testID="plans-screen">
        <ScreenHeader title={PLANS_COPY.title} />
        <Loading />
      </Screen>
    );
  }
  if (reads.plans === null) {
    return (
      <Screen testID="plans-screen">
        <ScreenHeader title={PLANS_COPY.title} />
        <ErrorState message={PLANS_COPY.loadFailed} onRetry={() => void read()} />
      </Screen>
    );
  }

  const { live } = planScreenLiveOf(reads.subscriptions ?? []);
  const soldHere = new Map((session?.plans ?? []).map((plan) => [plan.planId, plan]));
  const nameOf = (planId: string): string =>
    reads.plans?.find((plan) => plan.id === planId)?.name ??
    session?.plans.find((plan) => plan.planId === planId)?.name ??
    PLANS_COPY.unknownPlan;
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  const body = { ...theme.type.body, color: theme.colors.foreground };
  const heading = { ...theme.type.h3, color: theme.colors.foreground };

  const manage = (subscription: Pick<BillingSubscription, 'store' | 'storeProductId'>) => {
    if (session != null && subscription.store === session.store) {
      void session.manage(subscription.storeProductId);
    } else if (subscription.store !== 'web') {
      void Linking.openURL(storeManageUrl(subscription.store));
    }
  };

  return (
    <Screen testID="plans-screen">
      <ScreenHeader title={PLANS_COPY.title} subtitle={PLANS_COPY.intro} />
      <ScrollView
        testID="plans-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        {adPrompt === undefined ? null : (
          <Text style={caption} testID="plans-ad-note">
            {PLANS_COPY.adPromptNote}
          </Text>
        )}

        {signedIn ? (
          <GlassSurface>
            <View style={{ gap: theme.space[2] }} testID="plans-current">
              <Text style={heading} accessibilityRole="header">
                {PLANS_COPY.currentHeading}
              </Text>
              {reads.subscriptions === null ? (
                <Text accessibilityRole="alert" style={{ ...caption, color: theme.colors.danger }}>
                  {PLANS_COPY.subscriptionsFailed}
                </Text>
              ) : live === undefined ? (
                <Text style={caption}>{PLANS_COPY.none}</Text>
              ) : (
                <View style={{ gap: theme.space[1] }} testID={`subscription-${live.id}`}>
                  <Text style={body}>
                    {`${nameOf(live.planId)} — ${SUBSCRIPTION_STATUS_WORDS[live.status]}`}
                  </Text>
                  <Text style={caption}>{subscriptionSentence(live)}</Text>
                  {live.store === 'web' || live.perpetual ? (
                    live.store === 'web' ? (
                      <Text style={caption}>{manageLabel('web')}</Text>
                    ) : null
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onPress={() => manage(live)}
                      testID={`manage-${live.id}`}
                    >
                      {manageLabel(live.store)}
                    </Button>
                  )}
                </View>
              )}
            </View>
          </GlassSurface>
        ) : null}

        {signedIn && reads.subscriptions === null ? null : reads.plans.length === 0 ? (
          <Text style={caption}>{PLANS_COPY.empty}</Text>
        ) : (
          <View style={{ gap: theme.space[3] }} testID="plans-list">
            <Text style={heading} accessibilityRole="header">
              {PLANS_COPY.listHeading}
            </Text>
            {session === null && signedIn ? (
              <Text style={caption} testID="plans-store-unavailable">
                {STORE_UNAVAILABLE}
              </Text>
            ) : null}
            {reads.plans.map((plan) => {
              const product = soldHere.get(plan.id);
              const control = storePlanControlOf({
                plan,
                live,
                signedIn,
                soldHere: product !== undefined,
                deviceStore: session?.store ?? null,
              });
              const sentence = planControlSentence(control, live?.store);
              return (
                <Card variant="glass" key={plan.id}>
                  <View
                    style={{ gap: theme.space[2] }}
                    testID={`plan-${plan.id}`}
                    accessibilityLabel={
                      highlighted === plan.id ? `${plan.name}, suggested` : undefined
                    }
                  >
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: theme.space[2],
                      }}
                    >
                      <Text style={heading}>{plan.name}</Text>
                      {highlighted === plan.id ? (
                        <Badge tone="uv" size="sm" testID="plan-suggested">
                          {PLANS_COPY.suggested}
                        </Badge>
                      ) : null}
                    </View>
                    {plan.isDefault ? (
                      <Text style={body}>Free</Text>
                    ) : product === undefined ? null : (
                      <Text style={body} testID={`plan-price-${plan.id}`}>
                        {`${product.displayPrice} ${intervalWord(product.interval)}`}
                      </Text>
                    )}
                    {plan.description === null ? null : (
                      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                        {plan.description}
                      </Text>
                    )}
                    {sentence === null ? null : (
                      <Text style={caption} testID={`plan-control-${plan.id}`}>
                        {sentence}
                      </Text>
                    )}
                    {(control === 'subscribe' || control === 'buy') && product !== undefined ? (
                      <Button
                        variant="uv"
                        loading={busy === product.productId}
                        disabled={busy !== null}
                        onPress={() => void buy(product.productId)}
                        accessibilityLabel={
                          control === 'buy'
                            ? `Buy ${plan.name} for ${product.displayPrice}`
                            : `Subscribe to ${plan.name}, ${product.displayPrice} ${intervalWord(product.interval)}`
                        }
                        testID={`plan-buy-${plan.id}`}
                      >
                        {control === 'buy' ? `Buy ${plan.name}` : `Choose ${plan.name}`}
                      </Button>
                    ) : null}
                    {control === 'change_in_store' && live !== undefined && live.store !== 'web' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onPress={() => manage(live)}
                        testID={`plan-manage-${plan.id}`}
                      >
                        {manageLabel(live.store)}
                      </Button>
                    ) : null}
                    {control === 'sign_in' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onPress={() =>
                          router.push(
                            `/(auth)/login?next=${encodeURIComponent(plansPath({ planId: plan.id }))}` as Href,
                          )
                        }
                        testID={`plan-sign-in-${plan.id}`}
                      >
                        Sign in to choose this plan
                      </Button>
                    ) : null}
                  </View>
                </Card>
              );
            })}
            {notice === null ? null : (
              <Text style={caption} accessibilityLiveRegion="polite" testID="plans-notice">
                {notice}
              </Text>
            )}
          </View>
        )}

        {signedIn ? (
          <GlassSurface>
            <View style={{ gap: theme.space[2] }}>
              <Button
                variant="secondary"
                onPress={() => router.push('/settings/wallet' as Href)}
                testID="plans-wallet"
              >
                {PLANS_COPY.wallet}
              </Button>
              <Text style={caption}>{PLANS_COPY.walletHint}</Text>
            </View>
          </GlassSurface>
        ) : null}

        {session == null ? null : (
          <GlassSurface>
            <View style={{ gap: theme.space[2] }}>
              <Button
                variant="secondary"
                loading={restoring}
                onPress={() => void restore()}
                testID="purchases-restore"
              >
                Restore purchases
              </Button>
              <Text style={caption}>{PLANS_COPY.restoreHint}</Text>
              {restoreNotice === null ? null : (
                <Text style={caption} accessibilityLiveRegion="polite" testID="restore-notice">
                  {restoreNotice}
                </Text>
              )}
            </View>
          </GlassSurface>
        )}
      </ScrollView>
    </Screen>
  );
}
