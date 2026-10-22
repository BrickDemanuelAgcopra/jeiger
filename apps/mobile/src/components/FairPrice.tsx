/**
 * Feature map §39 "fair-price estimate" on the phone (TASK-106h · `MON-3`;
 * ADR-162) — the twin of the web's `components/business/fair-price.tsx`.
 *
 * The typical price ranges each Certified Partner program the listing belongs
 * to publishes for the listing's country. This is where somebody decides
 * whether to ask for a quote, so it carries the same Request a quote the
 * action row draws, exactly when that row draws it. Nothing here is a price
 * the business must charge — the ranges are the program's, each in its own
 * currency — and the copy says so: a range read as a quote would be a promise
 * nobody made.
 */

import { Text, View } from 'react-native';
import type { FairPriceEstimates } from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { FAIR_PRICE_COPY, fairPriceRangeText } from '@/lib/certified-copy';

export function FairPrice({
  programs,
  onRequestQuote,
}: {
  /** One block per program, each with at least one range (`fairPricesShown`). */
  readonly programs: readonly FairPriceEstimates[];
  /** Request Quote, when the action row draws it. */
  readonly onRequestQuote?: (() => void) | undefined;
}) {
  const theme = useTheme();
  if (programs.length === 0) return null;

  return (
    <GlassSurface testID="biz-fair-price">
      <View style={{ gap: theme.space[3] }}>
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.title, color: theme.colors.foreground }}
        >
          {FAIR_PRICE_COPY.heading}
        </Text>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          {FAIR_PRICE_COPY.explainer}
        </Text>

        {programs.map((program) => (
          <View
            key={program.programId}
            style={{ gap: theme.space[1] }}
            testID={`biz-fair-price-${program.programId}`}
          >
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              {program.name}
            </Text>
            {program.estimates.map((estimate) => (
              <View
                key={estimate.key}
                // One sentence for a screen reader, not two cells read apart.
                accessible
                accessibilityLabel={`${estimate.label}: ${fairPriceRangeText(estimate)}`}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  gap: theme.space[3],
                }}
                testID={`biz-fair-price-${program.programId}-${estimate.key}`}
              >
                <Text
                  style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted, flex: 1 }}
                >
                  {estimate.label}
                </Text>
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                  {fairPriceRangeText(estimate)}
                </Text>
              </View>
            ))}
          </View>
        ))}

        {onRequestQuote === undefined ? null : (
          <Button variant="secondary" onPress={onRequestQuote} testID="biz-fair-price-quote">
            {FAIR_PRICE_COPY.requestQuote}
          </Button>
        )}
      </View>
    </GlassSurface>
  );
}
