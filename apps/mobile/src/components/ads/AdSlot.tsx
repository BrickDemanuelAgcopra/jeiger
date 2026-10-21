/**
 * A sponsored slot on a screen (TASK-094h · `ADS-1`, `ADS-2`; feature map §26
 * "Placements: … event page, group page, … product feed", §39
 * "Pay-to-remove-ads conversion") — the phone's twin of the web's `AdSlot`
 * (P94a).
 *
 * It asks `GET /ads/serve` for the screen's placement once, on mount, and
 * draws what came back; `adSlotOutcome` (contracts) decides which of three
 * things that is, so the two surfaces cannot draw one answer differently:
 *
 * - **units** — each labelled "Sponsored" in text (and first in its
 *   accessible name), with **Remove ads** beside them when the serve minted a
 *   prompt;
 * - **ad-free** — one quiet line, rather than a gap nobody can explain (q841);
 * - **nothing** — no units, or any failure: nothing is drawn at all.
 *
 * ## Where Remove ads goes
 *
 * `plansPath({ promptId })`, the one helper every upgrade prompt links. On the
 * phone `/plans` is the store's plan screen, and a store purchase cannot carry
 * the prompt (the store verify takes none, q819) — so the id is dropped there
 * and the upgrade is simply not attributed to this serve (PRD §12 q852).
 *
 * ## A click is reported, then the screen navigates
 *
 * `reportAdClick` never waits and never throws: the destination is always a
 * screen on JEIGER (q503), and a click that could not be reported is one
 * nobody is charged for. An organization's unit carries its id there
 * (`jeiger_unit`, q987) for the listing's Website button to hand on, draws its
 * co-brand partner (q996), and offers its call-tracking number (q987).
 */

import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { Image } from 'expo-image';
import {
  adSlotOutcome,
  adUnitImage,
  handoffUnitOf,
  plansPath,
  withAdUnit,
  type AdServeResponse,
  type AdUnit,
} from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { AdCallButton } from '@/components/ads/AdCreative';
import { adSlot, reportAdClick, type AdSlotFacts } from '@/lib/api/ads';
import { AD_COPY } from '@/lib/cms-copy';

export function AdSlot(facts: AdSlotFacts) {
  const theme = useTheme();
  const { placement, pageSubjectId, categoryId, locationId, count } = facts;
  /*
   * The answer is tagged with the facts it answers for and drawn only while
   * they match (P88g's rule): a screen that re-renders for another subject
   * never shows the previous subject's units while the new serve is in flight.
   */
  const tag = [placement, pageSubjectId, categoryId, locationId, count].join('|');
  const [answer, setAnswer] = useState<{ tag: string; slot: AdServeResponse } | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const slot = await adSlot({ placement, pageSubjectId, categoryId, locationId, count });
      if (live) setAnswer({ tag, slot });
    })();
    return () => {
      live = false;
    };
  }, [tag, placement, pageSubjectId, categoryId, locationId, count]);

  if (answer === null || answer.tag !== tag) return null;
  const slot = answer.slot;
  const outcome = adSlotOutcome(slot);

  if (outcome.kind === 'nothing') return null;
  if (outcome.kind === 'ad-free') {
    return (
      <Text
        style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
        testID="ad-free-note"
      >
        {AD_COPY.adFree}
      </Text>
    );
  }

  const { upgradePrompt } = outcome;
  return (
    <View style={{ gap: theme.space[2] }} testID={`ad-slot-${placement}`}>
      {outcome.units.map((unit) => (
        <AdUnitCard key={unit.impressionId} unit={unit} />
      ))}
      {upgradePrompt === null ? null : (
        <Pressable
          accessibilityRole="link"
          onPress={() => router.push(plansPath({ promptId: upgradePrompt.promptId }) as Href)}
          hitSlop={8}
          style={{ alignSelf: 'flex-start' }}
          testID="remove-ads"
        >
          <Text
            style={{
              ...theme.type.caption,
              color: theme.colors.foregroundMuted,
              textDecorationLine: 'underline',
            }}
          >
            {AD_COPY.removeAds}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/** One sponsored unit. `sponsored` is the literal `true` on the wire, so every unit is labelled. */
function AdUnitCard({ unit }: { readonly unit: AdUnit }) {
  const theme = useTheme();
  const image = adUnitImage(unit);

  return (
    <Pressable
      accessibilityRole="link"
      // The label leads the name, and the visible headline is inside it.
      accessibilityLabel={`${AD_COPY.sponsored}: ${unit.headline}`}
      onPress={() => {
        reportAdClick(unit.impressionId);
        router.push(withAdUnit(unit.destination, handoffUnitOf(unit)) as Href);
      }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        gap: theme.space[3],
        padding: theme.space[3],
        borderRadius: theme.radius.card,
        borderWidth: 1,
        // Card-glass colours, in place for the link this unit is (TASK-117u4).
        borderColor: theme.colors.borderStrong,
        backgroundColor: pressed ? theme.colors.surfaceMuted : theme.colors.glass,
      })}
      testID="ad-unit"
    >
      {image === undefined ? null : (
        <Image
          source={{ uri: image.url }}
          accessible={false}
          style={{ width: 64, height: 64, borderRadius: theme.radius.input }}
          contentFit="cover"
        />
      )}
      <View style={{ flex: 1, gap: theme.space[1] }}>
        <Text
          style={{
            ...theme.type.caption,
            color: theme.colors.foregroundMuted,
            textTransform: 'uppercase',
          }}
          testID="ad-unit-label"
        >
          {AD_COPY.sponsored}
        </Text>
        <Text numberOfLines={1} style={{ ...theme.type.title, color: theme.colors.foreground }}>
          {unit.headline}
        </Text>
        {unit.body === null ? null : (
          <Text
            numberOfLines={2}
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          >
            {unit.body}
          </Text>
        )}
        {unit.coBrand === undefined ? null : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[1] }}>
            {/* q998 · the partner's logo; decorative, the label names it. */}
            {unit.coBrand.logo === undefined ? null : (
              <Image
                source={{ uri: unit.coBrand.logo.url }}
                accessible={false}
                contentFit="contain"
                style={{ width: theme.space[4], height: theme.space[4] }}
                testID="ad-unit-co-brand-logo"
              />
            )}
            <Text
              numberOfLines={1}
              style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
              testID="ad-unit-co-brand"
            >
              {AD_COPY.coBrand(unit.coBrand.name)}
            </Text>
          </View>
        )}
        <Text
          style={{
            ...theme.type.bodySm,
            color: theme.colors.foreground,
            textDecorationLine: 'underline',
          }}
        >
          {AD_COPY.cta[unit.cta]}
        </Text>
        {unit.trackingPhone === undefined ? null : (
          <AdCallButton
            trackingPhone={unit.trackingPhone}
            name={unit.headline}
            testID="ad-unit-call"
          />
        )}
      </View>
    </Pressable>
  );
}
