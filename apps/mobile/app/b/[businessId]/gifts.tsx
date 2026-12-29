/**
 * The gift counter — `/b/:businessId/gifts` (TASK-312 · `HOME-5`, `BIZ-14`), and
 * what a gift alert opens. A voucher is redeemed here too (TASK-338 · `PAY-4`),
 * in a panel of its own: `VoucherCounter`.
 *
 * A scan only fills the field: redeeming pays the business and has no undo, so
 * it is always a press. The list is read again after every attempt, refused or
 * lost too, because it is where a member sees whether the gift went through.
 */

import { useCallback, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  dashboardPath,
  formatRedeemCode,
  giftItemName,
  normalizeRedeemCode,
  type BusinessGift,
} from '@jeiger/contracts';
import { Button, GlassSurface, Input, formatMoney, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { CodeScanner } from '@/components/business/CodeScanner';
import { LinkRow } from '@/components/business/LinkRow';
import { BookingCard, Line, Notice } from '@/components/business/parts';
import { VoucherCounter } from '@/components/business/VoucherCounter';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { businessGifts, redeemGift } from '@/lib/api/business-counter';
import { refusalOf } from '@/lib/api/refusal';
import { COUNTER_PAYOUT, COUNTER_STATUS, redeemRefusal } from '@/lib/business/counter-copy';
import { useRead } from '@/lib/business/use-read';
import { dashboardUrl, openOnSite } from '@/lib/for-business';

export default function BusinessGiftsScreen() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'gifts')}
      title="Gifts"
      permission="permission.gift.redeem"
    >
      {(business) => <Counter key={business.id} businessId={business.id} name={business.name} />}
    </BusinessFrame>
  );
}

function Counter({ businessId, name }: { readonly businessId: string; readonly name: string }) {
  const theme = useTheme();
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [redeemed, setRedeemed] = useState<BusinessGift | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Two presses in one frame both see `busy` false; the second would answer
  // "already redeemed" over the first one's success.
  const sending = useRef(false);

  const read = useCallback(() => businessGifts(businessId), [businessId]);
  const { state, reload } = useRead(read);

  const enter = (code: string): void => {
    setTyped(code);
    setTypedError(undefined);
    setProblem(null);
    setRedeemed(null);
  };

  const redeem = async (): Promise<void> => {
    if (sending.current) return;
    const code = normalizeRedeemCode(typed);
    if (code === null) {
      setTypedError('A gift code is 12 letters and numbers.');
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    setRedeemed(null);
    try {
      setRedeemed(await redeemGift(businessId, code));
      // A spent code left on the screen is one the next customer can read.
      setTyped('');
    } catch (caught) {
      setProblem(redeemRefusal(refusalOf(caught, 'The gift could not be redeemed. Try again.')));
    }
    await reload();
    sending.current = false;
    setBusy(false);
  };

  return (
    <Screen insetBottom testID="business-gifts">
      <ScreenHeader title="Gifts" subtitle={name} />
      <ScrollView
        contentContainerStyle={{ padding: theme.space[3], gap: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void reload().finally(() => setRefreshing(false));
            }}
          />
        }
      >
        <GlassSurface padding={theme.space[4]}>
          <View style={{ gap: theme.space[3] }}>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Scan the customer’s gift code or type it. Hand the product over once it says redeemed.
            </Text>
            <CodeScanner
              label="Scan a code"
              accepts={(data) => normalizeRedeemCode(data) !== null}
              onCode={(data) => enter(formatRedeemCode(normalizeRedeemCode(data) ?? data))}
              testID="gift-scan"
            />
            <Input
              label="Gift code"
              hint="Like K7Q2-9MZX-4TRB. Spaces and dashes don’t matter."
              {...(typedError === undefined ? {} : { error: typedError })}
              value={typed}
              onChangeText={enter}
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              maxLength={40}
              mono
              testID="gift-code-input"
            />
            <Button
              loading={busy}
              disabled={typed.trim() === ''}
              onPress={() => void redeem()}
              testID="gift-redeem"
            >
              Redeem
            </Button>
            <Notice message={problem} testID="gift-problem" />
            <Notice
              message={redeemed === null ? null : redeemedMessage(redeemed)}
              tone="success"
              testID="gift-redeemed"
            />
          </View>
        </GlassSurface>

        <VoucherCounter businessId={businessId} />

        <Text
          accessibilityRole="header"
          style={{ ...theme.type.title, color: theme.colors.foreground }}
        >
          Gifts for your products
        </Text>
        {state.kind === 'loading' ? (
          <Loading />
        ) : state.kind === 'failed' ? (
          <ErrorState message={state.message} onRetry={() => void reload()} />
        ) : (
          <>
            <Notice message={state.stale} testID="gifts-stale" />
            {state.value.items.length === 0 ? (
              <EmptyState icon="gift" title="No gifts yet" testID="gifts-empty" />
            ) : (
              state.value.items.map((gift) => <GiftRow key={gift.id} gift={gift} />)
            )}
            {state.value.total > state.value.items.length ? (
              <Line
                muted
                parts={[
                  `The newest ${String(state.value.items.length)} of ${String(state.value.total)}`,
                ]}
              />
            ) : null}
          </>
        )}

        <LinkRow
          icon="gift"
          label="Redeem a sponsored offer’s code"
          detail="The 8-character code from one of your brand’s ads"
          external
          onPress={() => void openOnSite(dashboardUrl(dashboardPath(businessId, 'gifts')))}
          testID="gifts-dashboard"
        />
      </ScrollView>
    </Screen>
  );
}

function redeemedMessage(gift: BusinessGift): string {
  const payout = formatMoney(gift.payout, gift.currency);
  return gift.payoutStatus === 'paid'
    ? `Redeemed: ${giftItemName(gift)}. ${payout} is on its way to your payout account.`
    : `Redeemed: ${giftItemName(gift)}. Your ${payout} payout hasn’t gone through yet; it will be retried.`;
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

function GiftRow({ gift }: { readonly gift: BusinessGift }) {
  return (
    <BookingCard
      title={giftItemName(gift)}
      status={COUNTER_STATUS[gift.status]}
      testID={`gift-${gift.id}`}
    >
      <Line
        muted
        parts={[
          `You are paid ${formatMoney(gift.payout, gift.currency)}`,
          gift.status === 'redeemed' ? COUNTER_PAYOUT[gift.payoutStatus] : null,
          gift.redeemedAt === null ? null : `Redeemed ${day(gift.redeemedAt)}`,
          gift.status === 'active' && gift.expiresAt !== null
            ? `Expires ${day(gift.expiresAt)}`
            : null,
        ]}
      />
    </BookingCard>
  );
}
