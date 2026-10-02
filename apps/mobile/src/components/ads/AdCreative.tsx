/**
 * What a sponsored card draws of an enterprise unit (q987, q996 · `ADS-3`;
 * ADR-144 §5, ADR-145 §3) — the web's search card treatment, on the phone.
 *
 * - `AdPromotion` — the creative's headline and body, filled for the location
 *   the unit was drawn as, and a co-branded variant's partner ("With Corner
 *   Café"); nothing for a card with no creative.
 * - `AdCallButton` — the campaign's call-tracking number, opened in the
 *   phone's dialler. It is never the listing's own number, so a call to it is
 *   counted for the advertiser; the number itself is the provider's to log,
 *   not the app's.
 */

import { Linking, Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { adCardPromotionOf, trackingPhoneHref, type AdCardCreative } from '@jeiger/contracts';
import { Icon, useTheme } from '@jeiger/ui-native';

import { AD_COPY } from '@/lib/cms-copy';

export function AdPromotion({ creative }: { readonly creative: AdCardCreative | undefined }) {
  const theme = useTheme();
  const promotion = adCardPromotionOf(creative);
  if (promotion === undefined) return null;
  return (
    <View style={{ gap: theme.space[1] }} testID="ad-promotion">
      <Text
        style={{
          ...theme.type.bodySm,
          color: theme.colors.foreground,
          fontFamily: theme.fonts.body.semibold,
        }}
      >
        {promotion.headline}
      </Text>
      {promotion.body === null ? null : (
        <Text
          numberOfLines={2}
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
        >
          {promotion.body}
        </Text>
      )}
      {promotion.partner === null ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[1] }}>
          {/* q998 · the partner's logo; decorative, the label names it. */}
          {promotion.partnerLogo === null ? null : (
            <Image
              source={{ uri: promotion.partnerLogo.url }}
              accessible={false}
              contentFit="contain"
              style={{ width: theme.space[4], height: theme.space[4] }}
              testID="ad-co-brand-logo"
            />
          )}
          <Text
            numberOfLines={1}
            style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
            testID="ad-co-brand"
          >
            {AD_COPY.coBrand(promotion.partner)}
          </Text>
        </View>
      )}
    </View>
  );
}

export function AdCallButton({
  trackingPhone,
  name,
  testID,
}: {
  readonly trackingPhone: string;
  readonly name: string;
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={AD_COPY.callNamed(name)}
      onPress={() => void Linking.openURL(trackingPhoneHref(trackingPhone))}
      hitSlop={8}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space[1],
        alignSelf: 'flex-start',
      }}
      testID={testID}
    >
      <Icon name="phone" size={16} color={theme.colors.foreground} />
      <Text
        style={{
          ...theme.type.bodySm,
          color: theme.colors.foreground,
          textDecorationLine: 'underline',
        }}
      >
        {AD_COPY.call}
      </Text>
    </Pressable>
  );
}
