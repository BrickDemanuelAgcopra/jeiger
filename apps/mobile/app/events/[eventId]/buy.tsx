/**
 * `jeiger://events/:eventId/buy` — what a ticket costs, and where to pay for
 * it (`RSVP-4`; P86c · TASK-086c; feature map §14 row 5, Consumer column).
 *
 * ## The prices are native; the card is not
 *
 * Choosing and pricing are this screen's: the tiers, the early-bird line, the
 * quantity, the promo code and the quote — all of it read from the same routes
 * the web calls, with the same arithmetic, because `quoteTickets` writes
 * nothing and holds nothing and may be asked as often as somebody likes.
 *
 * **Paying opens the web checkout.** `POST …/tickets/orders` answers a Stripe
 * *client secret*, which has to be confirmed by a Stripe SDK, and this app
 * carries none: `@stripe/stripe-react-native` is a native module with a config
 * plugin, a rebuild and a Detox run behind it, and P73's rule is that a native
 * dependency is not done until it has run on a device. Adding one inside a
 * prompt that already spans four surfaces would be adding it untested. So the
 * phone hands the person to `/events/:id/buy` in the system browser — where
 * Stripe Elements already runs, and where the pay link (`/pay`) was
 * deliberately sent for the same reason (PRD §12 q488) — and the wallet, which
 * settles the payment on read, shows the ticket when they come back.
 *
 * Whether the phone should take the card itself is a question with store-policy
 * and native-build consequences that no document states, and it is recorded
 * rather than answered here.
 *
 * ## Three answers, three screens
 *
 * A **refusal** (`ticketing_unavailable` where the flag is off in this
 * country, or a `can()` step) is the API's sentence; `null` or an empty list
 * is "nothing on sale"; tiers are the chooser. An empty price list must never
 * stand in for the first of those.
 */

import { useCallback, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Badge, Button, Card, formatMoney, GlassSurface, Input, useTheme } from '@jeiger/ui-native';
import { ticketPriceAt, type TicketQuote, type TicketTier } from '@jeiger/contracts';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, quoteTickets, ticketTiers } from '@/lib/api/attendance';
import { describeError } from '@/lib/api/describe';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { siteBaseUrl } from '@/lib/env';

export default function BuyTicketsScreen() {
  const theme = useTheme();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const load = useCallback(() => ticketTiers(String(eventId)), [eventId]);
  const read = useDatingRead(load);

  const [quantities, setQuantities] = useState<Readonly<Record<string, number>>>({});
  const [promoCode, setPromoCode] = useState('');
  const [quote, setQuote] = useState<TicketQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const price = useCallback(async (): Promise<void> => {
    const lines = Object.entries(quantities)
      .filter(([, quantity]) => quantity > 0)
      .map(([tierId, quantity]) => ({ tierId, quantity }));
    if (lines.length === 0) {
      setError('Choose at least one ticket.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const priced = await quoteTickets(String(eventId), {
        lines,
        promoCode: promoCode.trim().length === 0 ? null : promoCode.trim(),
      });
      if (priced === null) setError('That basket could not be priced.');
      else if (isRefused(priced)) setError(priced.message);
      else setQuote(priced);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [eventId, promoCode, quantities]);

  return (
    <Screen insetBottom testID="buy-tickets-screen">
      <ScreenHeader title="Tickets" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : isRefused(read.value) ? (
        <View style={{ padding: theme.space[4] }}>
          <Text style={caption} testID="tickets-refused">
            {read.value.message}
          </Text>
        </View>
      ) : read.value === null || read.value.length === 0 ? (
        <View style={{ padding: theme.space[4] }}>
          <Text style={caption} testID="tickets-none">
            Nothing is on sale for this event yet.
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          {read.value.map((tier) => (
            <TierRow
              key={tier.id}
              tier={tier}
              quantity={quantities[tier.id] ?? 0}
              onChange={(quantity) => {
                setQuantities((current) => ({ ...current, [tier.id]: quantity }));
                setQuote(null);
              }}
            />
          ))}

          <Input
            label="Promo code"
            value={promoCode}
            autoCapitalize="characters"
            autoCorrect={false}
            onChangeText={(value) => {
              setPromoCode(value);
              setQuote(null);
            }}
            testID="promo-code"
          />

          <Button
            variant="secondary"
            loading={busy}
            onPress={() => void price()}
            testID="ticket-quote"
          >
            Price it
          </Button>

          {error === null ? null : (
            <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
              {error}
            </Text>
          )}

          {quote === null ? null : <QuoteSummary quote={quote} />}

          {quote === null ? null : (
            <Button
              testID="ticket-buy"
              onPress={() => void Linking.openURL(`${siteBaseUrl()}/events/${String(eventId)}/buy`)}
            >
              {`Pay ${formatMoney(quote.totalMinor, quote.currency)} in your browser`}
            </Button>
          )}
          {quote === null ? null : (
            <Text style={caption}>
              Card details are taken on the JEIGER website. Your ticket appears here once the
              payment has settled.
            </Text>
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

function TierRow({
  tier,
  quantity,
  onChange,
}: {
  readonly tier: TicketTier;
  readonly quantity: number;
  readonly onChange: (quantity: number) => void;
}): React.JSX.Element {
  const theme = useTheme();
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const soldOut = tier.remaining !== null && tier.remaining <= 0;
  /*
   * The same switch the server prices with, so "£20 until Friday" is one rule
   * and not two that can disagree. It takes `Date`s and the wire carries ISO
   * strings, so the row is adapted rather than the function widened: a helper
   * that accepted either would be a helper that could be given the wrong one.
   */
  const { unitPriceMinor: unit, earlyBird } = ticketPriceAt(
    {
      priceMinor: tier.priceMinor,
      earlyBirdPriceMinor: tier.earlyBirdPriceMinor,
      earlyBirdUntil: tier.earlyBirdUntil === null ? null : new Date(tier.earlyBirdUntil),
    },
    new Date(),
  );

  return (
    <Card variant="glass" testID="tier-row">
      <View style={{ gap: theme.space[2] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
            {tier.name}
          </Text>
          <Text style={{ ...theme.type.body, color: theme.colors.foreground }} testID="tier-price">
            {formatMoney(unit, tier.currency)}
          </Text>
        </View>
        {tier.description === null ? null : <Text style={caption}>{tier.description}</Text>}
        {earlyBird && tier.earlyBirdUntil !== null ? (
          <Text style={caption}>
            {`Early bird until ${new Date(tier.earlyBirdUntil).toLocaleDateString()}, then ${formatMoney(tier.priceMinor, tier.currency)}`}
          </Text>
        ) : null}
        {tier.remaining === null ? null : (
          <View style={{ flexDirection: 'row' }}>
            <Badge size="sm" testID="tier-remaining">
              {soldOut ? 'Sold out' : `${tier.remaining} left`}
            </Badge>
          </View>
        )}
        <Input
          label="How many"
          keyboardType="number-pad"
          editable={!soldOut}
          value={String(quantity)}
          onChangeText={(value) => {
            const parsed = Number(value.replaceAll(/\D/gu, ''));
            const max =
              tier.remaining === null
                ? tier.maxPerOrder
                : Math.min(tier.maxPerOrder, tier.remaining);
            onChange(Number.isFinite(parsed) ? Math.min(parsed, max) : 0);
          }}
          testID="tier-quantity"
        />
      </View>
    </Card>
  );
}

function QuoteSummary({ quote }: { readonly quote: TicketQuote }): React.JSX.Element {
  const theme = useTheme();
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const money = (minor: number): string => formatMoney(minor, quote.currency);

  return (
    <GlassSurface testID="ticket-quote-summary">
      <View style={{ gap: theme.space[1] }}>
        {quote.lines.map((line) => (
          <Text key={line.tierId} style={caption}>
            {`${line.tierName} × ${line.quantity} · ${money(line.lineMinor)}`}
          </Text>
        ))}
        {quote.discountMinor === 0 ? null : (
          <Text style={caption} testID="quote-discount">
            {`Discount${quote.promoCode === null ? '' : ` (${quote.promoCode})`} · −${money(quote.discountMinor)}`}
          </Text>
        )}
        {/* An exempt buyer's fee is never resolved, so it has no line (q651). */}
        {quote.feeExempt ? null : (
          <Text style={caption} testID="quote-fee">
            {`Service fee · ${money(quote.serviceFeeMinor)}`}
          </Text>
        )}
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }} testID="quote-total">
          {`Total · ${money(quote.totalMinor)}`}
        </Text>
        {quote.promoRejection === null ? null : (
          <Text style={caption} testID="promo-rejected">
            {`That code was not applied: ${quote.promoRejection.replaceAll('_', ' ')}.`}
          </Text>
        )}
      </View>
    </GlassSurface>
  );
}
