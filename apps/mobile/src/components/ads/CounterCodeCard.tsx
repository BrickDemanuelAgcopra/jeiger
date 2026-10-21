/**
 * "Buying in store?" — a sponsored visit's counter code (q987 · `ADS-3`;
 * ADR-144 §5; TASK-101p), the web's `CounterCode` on the phone.
 *
 * Drawn only on a listing this session reached from an organization's
 * sponsored press (`adHandoffOf`). The code is minted on press, never on
 * arrival, and set large in the mono face, grouped in fours, so it can be
 * read across a counter; the location's staff redeem it in the business
 * console, which credits the ad — never the visitor.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatCounterCode, type AdCounterCode } from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { adHandoffOf } from '@/lib/ad-handoff';
import { counterCode } from '@/lib/api/ads';
import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import { AD_COPY } from '@/lib/cms-copy';

export function CounterCodeCard({ businessId }: { readonly businessId: string }) {
  const theme = useTheme();
  const unitId = adHandoffOf(businessId);
  const [code, setCode] = useState<AdCounterCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  if (unitId === undefined) return null;

  const show = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      setCode(await counterCode(unitId));
    } catch (caught) {
      const reason = caught instanceof ApiError ? caught.denyReason : undefined;
      setError(
        reason === 'unknown_unit' || reason === 'outside_window'
          ? AD_COPY.counter.expired
          : describeError(caught),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <GlassSurface testID="counter-code">
      <View style={{ gap: theme.space[2] }}>
        <Text
          accessibilityRole="header"
          style={{
            ...theme.type.bodySm,
            color: theme.colors.foreground,
            fontFamily: theme.fonts.body.semibold,
          }}
        >
          {AD_COPY.counter.heading}
        </Text>
        {code === null ? (
          <>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {AD_COPY.counter.explain}
            </Text>
            {error === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ ...theme.type.bodySm, color: theme.colors.danger }}
                testID="counter-code-error"
              >
                {error}
              </Text>
            )}
            <Button
              variant="secondary"
              loading={pending}
              onPress={() => void show()}
              testID="counter-code-show"
            >
              {AD_COPY.counter.show}
            </Button>
          </>
        ) : (
          <>
            <Text
              accessibilityLabel={AD_COPY.counter.codeLabel(code.code.split('').join(' '))}
              selectable
              style={{
                ...theme.type.title,
                fontFamily: theme.fonts.mono.bold,
                color: theme.colors.foreground,
              }}
              testID="counter-code-value"
            >
              {formatCounterCode(code.code)}
            </Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {AD_COPY.counter.validUntil(
                new Date(code.expiresAt).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
              )}
            </Text>
          </>
        )}
      </View>
    </GlassSurface>
  );
}
