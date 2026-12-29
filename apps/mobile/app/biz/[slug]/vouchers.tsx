/**
 * `jeiger://biz/:slug/vouchers` — the deals and gift certificates a listing
 * sells (TASK-338 · `PAY-4`; the web's `/biz/:slug/vouchers`).
 *
 * Each offer with what is paid, what it is worth, when its extra value ends
 * and its fine print — everything a person needs before paying. **The card
 * stays in the browser** (q474, q688): buying answers a Stripe client secret
 * and this app carries no card form, so the one button opens the site's page
 * for this listing, and a person who comes back finds what they bought under
 * "Your vouchers", which re-reads on focus.
 *
 * Empty while vouchers are closed (no `voucher.rules`), which is how they
 * ship: the listing screen offers this screen only when something is on sale.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link, useLocalSearchParams } from 'expo-router';
import type { VoucherOnSale } from '@jeiger/contracts';
import { Badge, Button, Card, formatMoney, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { business } from '@/lib/api/discovery';
import { voucherShopUrl, vouchersOnSale } from '@/lib/api/vouchers';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { openOnSite } from '@/lib/for-business';
import { MY_VOUCHERS_PATH, firstParam } from '@/lib/listing-routes';
import { voucherOfferExpiry, voucherRemaining, voucherTerms } from '@/lib/voucher-copy';

interface Loaded {
  readonly name: string;
  readonly slug: string;
  readonly offers: readonly VoucherOnSale[];
}

export default function BusinessVouchersScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ slug: string }>();
  const slug = firstParam(params.slug);

  const load = useCallback(async (): Promise<Loaded> => {
    const listing = await business(slug ?? '');
    return { name: listing.name, slug: listing.slug, offers: await vouchersOnSale(listing.id) };
  }, [slug]);
  const read = useDatingRead(load);
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  if (read.value === undefined) {
    return (
      <Screen testID="business-vouchers-screen">
        <ScreenHeader title="Deals and gift certificates" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { name, offers } = read.value;
  const shop = voucherShopUrl(read.value.slug);
  return (
    <Screen insetBottom testID="business-vouchers-screen">
      <ScreenHeader title="Deals and gift certificates" subtitle={name} />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
        <Text style={muted}>Buy now and spend it at the business, all at once or in parts.</Text>
        <Link href={MY_VOUCHERS_PATH} asChild>
          <Button variant="ghost" size="sm" testID="to-my-vouchers">
            Your vouchers
          </Button>
        </Link>
        {offers.length === 0 ? (
          <Text style={muted} testID="vouchers-none-on-sale">
            Nothing is on sale here right now.
          </Text>
        ) : (
          offers.map((offer) => (
            <Card variant="glass" key={offer.offerId} testID={`voucher-offer-${offer.offerId}`}>
              <View style={{ gap: theme.space[2] }}>
                <Text
                  accessibilityRole="header"
                  style={{ ...theme.type.h3, color: theme.colors.foreground }}
                >
                  {offer.title}
                </Text>
                <View style={{ flexDirection: 'row' }}>
                  <Badge size="sm">{offer.kind === 'deal' ? 'Deal' : 'Gift certificate'}</Badge>
                </View>
                <Text
                  style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
                  testID="voucher-terms"
                >
                  {voucherTerms(offer)}
                </Text>
                <Text style={muted} testID="voucher-expiry">
                  {voucherOfferExpiry(offer)}
                </Text>
                {offer.finePrint.length === 0 ? null : (
                  <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                    {offer.finePrint}
                  </Text>
                )}
                {offer.remaining === null ? null : (
                  <Text
                    style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
                    testID="voucher-remaining"
                  >
                    {voucherRemaining(offer.remaining)}
                  </Text>
                )}
                {offer.remaining === 0 ? null : (
                  <Button
                    variant="secondary"
                    size="sm"
                    accessibilityLabel={`Buy ${offer.title} for ${formatMoney(offer.paidMinor, offer.currency)} on the site`}
                    onPress={() => void openOnSite(shop)}
                    testID={`voucher-buy-${offer.offerId}`}
                  >
                    {`Buy for ${formatMoney(offer.paidMinor, offer.currency)}`}
                  </Button>
                )}
              </View>
            </Card>
          ))
        )}
        {offers.length === 0 ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            Paying opens JEIGER in your browser. What you buy appears under Your vouchers.
          </Text>
        )}
      </ScrollView>
    </Screen>
  );
}
