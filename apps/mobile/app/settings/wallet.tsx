/**
 * Settings ▸ Wallet — the consumables wallet (TASK-094i · `PAY-2`; feature map
 * §28 "Consumables: SuperSwipes, Spotlights, Notes packs, credits,
 * wallet/ledger, expiry"; the web's `/settings/wallet`, P94b).
 *
 * `GET /me/wallet` through dating's existing `wallet()` (one parser, and its
 * `Refused` keeps `can()`'s step). Per kind: what can be spent now, this
 * week's allowance from the plan (`walletAllowanceSummary`: a kind the plan
 * grants nothing of says so rather than drawing a zero that reads as "used
 * up", and an unlimited grant is a word, never a number), and the lots in the
 * API's own spending order — never re-sorted here. Then the recent ledger.
 *
 * ## Packs are the store's
 *
 * On the phone a pack is a store product (P78): the list is the store
 * session's, grouped by `consumablePacksByKind` so it is in the web's order,
 * at the store's localised price. A purchase goes through the store sheet; the
 * server records it and credits the wallet, and this screen **re-reads** the
 * wallet when the session says it settled — nothing is added locally (a
 * purchase nudges and the API answers, P73). Where there is no store to buy
 * from, the screen says so and everything else still shows.
 */

import { ScrollView, Text, View } from 'react-native';
import { consumablePacksByKind, walletAllowanceSummary } from '@jeiger/contracts';
import { Button, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, wallet } from '@/lib/api/dating';
import { STORE_UNAVAILABLE } from '@/lib/billing/copy';
import { useStoreSession } from '@/lib/billing/use-store-session';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  allowanceSentence,
  balanceSentence,
  KIND_WORDS,
  ledgerSentence,
  lotSentence,
  WALLET_COPY,
} from '@/lib/settings-copy';

export default function WalletScreen() {
  const theme = useTheme();
  const read = useDatingRead(wallet);
  const { session, busy, notice, buy } = useStoreSession(() => void read.reload());
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  const body = { ...theme.type.body, color: theme.colors.foreground };
  const heading = { ...theme.type.h3, color: theme.colors.foreground };

  if (read.value === undefined) {
    return (
      <Screen testID="wallet-screen">
        <ScreenHeader title={WALLET_COPY.title} />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const view = read.value === null || isRefused(read.value) ? null : read.value;
  const groups = session == null ? [] : consumablePacksByKind(session.packs, (pack) => pack.sku);

  return (
    <Screen testID="wallet-screen">
      <ScreenHeader title={WALLET_COPY.title} subtitle={WALLET_COPY.intro} />
      <ScrollView
        testID="wallet-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        {view === null ? (
          <Text
            accessibilityRole="alert"
            style={{ ...caption, color: theme.colors.danger }}
            testID="wallet-unreadable"
          >
            {WALLET_COPY.unreadable}
          </Text>
        ) : (
          <>
            <Text style={heading} accessibilityRole="header">
              {WALLET_COPY.balancesHeading}
            </Text>
            {view.kinds.map((kind) => (
              <Card variant="glass" key={kind.kind}>
                <View style={{ gap: theme.space[1] }} testID={`wallet-kind-${kind.kind}`}>
                  <Text style={heading}>{KIND_WORDS[kind.kind]}</Text>
                  <Text
                    style={{ ...theme.type.h2, color: theme.colors.foreground }}
                    testID={`wallet-available-${kind.kind}`}
                  >
                    {balanceSentence(kind.available, kind.allowance.unlimited)}
                  </Text>
                  <Text style={caption}>
                    {allowanceSentence(walletAllowanceSummary(kind.allowance))}
                  </Text>
                  {kind.lots.map((lot) => (
                    <Text key={lot.id} style={caption} testID="wallet-lot">
                      {lotSentence(lot)}
                    </Text>
                  ))}
                </View>
              </Card>
            ))}

            <Text style={heading} accessibilityRole="header">
              {WALLET_COPY.historyHeading}
            </Text>
            {view.ledger.length === 0 ? (
              <Text style={caption}>{WALLET_COPY.historyEmpty}</Text>
            ) : (
              <View style={{ gap: theme.space[1] }} testID="wallet-ledger">
                {view.ledger.map((entry) => (
                  <Text key={entry.id} style={body}>
                    {ledgerSentence(entry)}
                  </Text>
                ))}
              </View>
            )}
          </>
        )}

        <Text style={heading} accessibilityRole="header">
          {WALLET_COPY.packsHeading}
        </Text>
        {session === undefined ? (
          <Loading />
        ) : session === null ? (
          <Text style={caption} testID="wallet-store-unavailable">
            {STORE_UNAVAILABLE}
          </Text>
        ) : groups.length === 0 ? (
          <Text style={caption} testID="wallet-no-packs">
            {WALLET_COPY.noPacks}
          </Text>
        ) : (
          groups.map((group) => (
            <View
              key={group.kind}
              style={{ gap: theme.space[2] }}
              testID={`wallet-packs-${group.kind}`}
            >
              <Text style={body}>{KIND_WORDS[group.kind]}</Text>
              {group.packs.map((pack) => (
                <Button
                  key={pack.productId}
                  variant="outline"
                  loading={busy === pack.productId}
                  disabled={busy !== null}
                  onPress={() => void buy(pack.productId)}
                  accessibilityLabel={`Buy ${pack.quantity} ${KIND_WORDS[pack.kind]} for ${pack.displayPrice}`}
                  testID={`wallet-buy-${pack.sku}`}
                >
                  {`${pack.quantity} ${KIND_WORDS[pack.kind]} · ${pack.displayPrice}`}
                </Button>
              ))}
            </View>
          ))
        )}
        {notice === null ? null : (
          <Text style={caption} accessibilityLiveRegion="polite" testID="wallet-notice">
            {notice}
          </Text>
        )}
      </ScrollView>
    </Screen>
  );
}
