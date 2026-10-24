/**
 * `/games/coins` — the coin balance, its history, and coin packs bought at the
 * store (P102c · TASK-102c · `RPS-8`, `PAY-1`; feature map §13 "coin wallet").
 * The phone half of the web's `/games/coins`.
 *
 * ## Packs are the store's
 *
 * On the phone a coin pack is a store product (P102b): the list is
 * `GET /me/coins/store-packs`, joined by the shared store session to the
 * prices the store returned, and the purchase goes through the store's sheet;
 * the server records it (`POST /me/store/purchases`, `kind: 'coins'`) and this
 * screen **re-reads** the balance when the session says it settled — nothing
 * is added locally (P73). The card route needs an SDK this app does not carry,
 * so there is no card form (the P87f rule). Only an adult is offered a pack:
 * the store takes the money before JEIGER hears of it (PRD §12 q1021).
 *
 * The history is one page of `GET /me/coins/ledger` at a time, "Older"
 * carrying the API's `next`.
 */

import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { CoinLedgerRow } from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { isRefused } from '@/lib/api/refusal';
import { coinLedger, coinStorePacks, myVirtualGoods } from '@/lib/api/virtual-goods';
import { STORE_UNAVAILABLE } from '@/lib/billing/copy';
import type { PurchasableCoinPack } from '@/lib/billing/store-logic';
import { useStoreSession } from '@/lib/billing/use-store-session';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  balanceSentence,
  coinsWord,
  ECONOMY_COPY,
  ELIGIBILITY_WORDS,
  LEDGER_WORDS,
} from '@/lib/economy-copy';

const when = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

export default function CoinsScreen() {
  const theme = useTheme();
  const read = useDatingRead(myVirtualGoods);
  const [rows, setRows] = useState<readonly CoinLedgerRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [packs, setPacks] = useState<readonly PurchasableCoinPack[] | null | undefined>(undefined);

  const readHistory = useCallback(async (before?: string): Promise<void> => {
    try {
      const page = await coinLedger(before);
      if (page === null || isRefused(page)) {
        if (before === undefined) setRows([]);
        setNext(null);
        return;
      }
      setRows((shown) => (before === undefined ? page.rows : [...shown, ...page.rows]));
      setNext(page.next);
      setHistoryError(null);
    } catch (caught) {
      setHistoryError(describeError(caught));
    }
  }, []);

  const { session, busy, notice, buy } = useStoreSession(() => {
    void read.reload();
    void readHistory();
  });

  useFocusEffect(
    useCallback(() => {
      void readHistory();
    }, [readHistory]),
  );

  const view =
    read.value === undefined || read.value === null || isRefused(read.value) ? null : read.value;
  const allowed = view?.eligibility.allowed === true;

  useEffect(() => {
    if (session == null || !allowed) return undefined;
    let live = true;
    void (async () => {
      try {
        const list = await coinStorePacks(session.store);
        const offered = list === null || isRefused(list) ? [] : await session.coinPacks(list.items);
        if (live) setPacks(offered);
      } catch {
        if (live) setPacks(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [session, allowed]);

  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  const body = { ...theme.type.body, color: theme.colors.foreground };
  const heading = { ...theme.type.h3, color: theme.colors.foreground };
  const header = (
    <ScreenHeader
      title={ECONOMY_COPY.coinsTitle}
      subtitle={ECONOMY_COPY.cosmeticsOnly}
      right={
        <Button size="sm" variant="secondary" onPress={() => router.push('/games/shop')}>
          Shop
        </Button>
      }
    />
  );

  if (read.value === undefined) {
    return (
      <Screen testID="coins-screen">
        {header}
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  if (view === null) {
    const refused = read.value !== null && isRefused(read.value) ? read.value : null;
    return (
      <Screen testID="coins-screen">
        {header}
        <Text style={{ ...caption, padding: theme.space[4] }} testID="economy-closed">
          {refused?.reason === 'flag'
            ? ECONOMY_COPY.closed
            : (refused?.message ?? ECONOMY_COPY.unreadable)}
        </Text>
      </Screen>
    );
  }

  return (
    <Screen testID="coins-screen">
      {header}
      <ScrollView
        testID="coins-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <Text style={heading} testID="coin-balance">
          {balanceSentence(view.coins.balance)}
        </Text>
        {view.eligibility.reason === null ? null : (
          <Text style={caption} testID="economy-age" accessibilityRole="alert">
            {ELIGIBILITY_WORDS[view.eligibility.reason]}
          </Text>
        )}

        {allowed ? (
          <>
            <Text style={heading} accessibilityRole="header">
              {ECONOMY_COPY.packsHeading}
            </Text>
            {session === undefined || (session !== null && packs === undefined) ? (
              <Loading />
            ) : session === null ? (
              <Text style={caption} testID="coins-store-unavailable">
                {STORE_UNAVAILABLE}
              </Text>
            ) : packs === null ? (
              <Text style={{ ...caption, color: theme.colors.danger }}>
                {ECONOMY_COPY.packsUnreadable}
              </Text>
            ) : packs === undefined || packs.length === 0 ? (
              <Text style={caption} testID="coins-no-packs">
                {ECONOMY_COPY.noPacks}
              </Text>
            ) : (
              <View style={{ gap: theme.space[2] }}>
                {packs.map((pack) => (
                  <Button
                    key={pack.productId}
                    variant="outline"
                    loading={busy === pack.productId}
                    disabled={busy !== null}
                    onPress={() => void buy(pack.productId)}
                    accessibilityLabel={`Buy ${coinsWord(pack.coins)} for ${pack.displayPrice}`}
                    testID={`coins-buy-${pack.pack}`}
                  >
                    {`${coinsWord(pack.coins)} · ${pack.displayPrice}`}
                  </Button>
                ))}
              </View>
            )}
            {notice === null ? null : (
              <Text style={caption} accessibilityLiveRegion="polite" testID="coins-notice">
                {notice}
              </Text>
            )}
            <Text style={caption}>{ECONOMY_COPY.noRefund}</Text>
          </>
        ) : null}

        <Text style={heading} accessibilityRole="header">
          {ECONOMY_COPY.historyHeading}
        </Text>
        {historyError !== null && rows.length === 0 ? (
          <ErrorState message={historyError} onRetry={() => void readHistory()} />
        ) : rows.length === 0 ? (
          <Text style={caption}>{ECONOMY_COPY.historyEmpty}</Text>
        ) : (
          <GlassSurface>
            <View style={{ gap: theme.space[2] }} testID="coins-ledger">
              {rows.map((row) => (
                <View
                  key={row.id}
                  accessible
                  style={{ flexDirection: 'row', justifyContent: 'space-between' }}
                >
                  <View style={{ flexShrink: 1 }}>
                    <Text style={body}>{LEDGER_WORDS[row.reason]}</Text>
                    <Text style={caption}>{when.format(new Date(row.createdAt))}</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={body}>
                      {row.delta > 0 ? `+${String(row.delta)}` : String(row.delta)}
                    </Text>
                    <Text style={caption}>{balanceSentence(row.balanceAfter)}</Text>
                  </View>
                </View>
              ))}
            </View>
          </GlassSurface>
        )}
        {next === null ? null : (
          <Button variant="ghost" onPress={() => void readHistory(next)} testID="coins-older">
            {ECONOMY_COPY.older}
          </Button>
        )}
      </ScrollView>
    </Screen>
  );
}
