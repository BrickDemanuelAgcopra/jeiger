/**
 * The small pieces every dating screen shares (P73): the section switcher, the
 * upgrade notice, the refused section, the countdown and the buy-more
 * placeholder.
 *
 * ## The upgrade notice says which step refused, never what to buy
 *
 * `can()` answers with a step (PDD §6) and the notice words that step. A
 * `mode` refusal is the one with an action the person can take here — turn
 * Date Mode on — so it links to Settings; every other step is a sentence. No
 * plan name appears anywhere in this app (CLAUDE.md), and there is no plan
 * screen to link to yet (TASK-094 on the web).
 *
 * ## Buying credits is a placeholder until TASK-078
 *
 * Store purchases (Apple and Google consumables, receipt validation, the
 * webhook that credits the wallet) are TASK-078's. Until then `BuyMore` is a
 * sentence in the place the button will go — not a disabled button, which
 * would read as "you may not", and not a link to the web's checkout, which
 * App Store and Play rules forbid for digital goods.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { splitMinutes, minutesLeft } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import type { Refused } from '@/lib/api/dating';
import { BUY_MORE_PLACEHOLDER, timeLeftSentence, upgradeSentence } from '@/lib/dating/copy';

/** The dating sections, in the web's order. Paths are the deep-link space. */
export const DATING_SECTIONS = [
  { path: '/dating', label: 'People', testID: 'dating-tab-people' },
  { path: '/dating/discover', label: 'Discover', testID: 'dating-tab-discover' },
  { path: '/dating/liked-you', label: 'Liked You', testID: 'dating-tab-liked-you' },
  { path: '/dating/matches', label: 'Matches', testID: 'dating-tab-matches' },
  { path: '/dating/filters', label: 'Filters', testID: 'dating-tab-filters' },
  { path: '/dating/settings', label: 'Travel & Snooze', testID: 'dating-tab-settings' },
  { path: '/dating/safety', label: 'Safety', testID: 'dating-tab-safety' },
] as const;

export function DatingTabs() {
  const theme = useTheme();
  const pathname = usePathname();

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      contentContainerStyle={{ gap: theme.space[2], paddingHorizontal: theme.space[4] }}
      style={{ flexGrow: 0, paddingVertical: theme.space[2] }}
    >
      {DATING_SECTIONS.map((section) => {
        const current = pathname === section.path;
        return (
          <Pressable
            key={section.path}
            accessibilityRole="tab"
            accessibilityState={{ selected: current }}
            onPress={() => {
              if (!current) router.replace(section.path as never);
            }}
            style={{
              paddingHorizontal: theme.space[3],
              paddingVertical: theme.space[2],
              borderRadius: theme.radius.pill,
              backgroundColor: current ? theme.colors.uvSoft : theme.colors.surface,
              borderWidth: 1,
              borderColor: current ? theme.colors.uv : theme.colors.border,
            }}
            testID={section.testID}
          >
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              {section.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A sentence in a tinted box — the notice every section uses for "not now". */
export function Notice({
  children,
  action,
  tone = 'neutral',
  testID,
}: {
  children: ReactNode;
  action?: ReactNode;
  tone?: 'neutral' | 'uv' | 'warning';
  testID?: string;
}) {
  const theme = useTheme();
  const background =
    tone === 'uv'
      ? theme.colors.uvSoft
      : tone === 'warning'
        ? theme.colors.warningSoft
        : theme.colors.surfaceMuted;

  return (
    <View
      accessibilityRole="text"
      style={{
        gap: theme.space[2],
        padding: theme.space[3],
        borderRadius: theme.radius.card,
        backgroundColor: background,
      }}
      testID={testID}
    >
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{children}</Text>
      {action}
    </View>
  );
}

/** A control the pipeline refused, drawn as the step's sentence. */
export function UpgradeNotice({
  feature,
  reason,
  testID,
}: {
  feature: string;
  reason: string | undefined;
  testID?: string;
}) {
  return (
    <Notice
      tone="uv"
      testID={testID ?? 'upgrade-notice'}
      action={
        reason === 'mode' ? (
          <Button size="sm" variant="uv" onPress={() => router.push('/settings')}>
            Turn on Date Mode
          </Button>
        ) : undefined
      }
    >
      {upgradeSentence(feature, reason)}
    </Notice>
  );
}

/** A whole section the API refused: Date Mode off gets its own sentence. */
export function RefusedSection({ refused, feature }: { refused: Refused; feature: string }) {
  if (refused.reason === 'mode') {
    return (
      <Notice
        tone="uv"
        testID="dating-mode-off"
        action={
          <Button size="sm" variant="uv" onPress={() => router.push('/settings')}>
            Go to settings
          </Button>
        }
      >
        Turn on Date Mode to see people and matches.
      </Notice>
    );
  }
  if (refused.reason !== undefined)
    return <UpgradeNotice feature={feature} reason={refused.reason} />;
  return <Notice testID="dating-refused">{refused.message}</Notice>;
}

/**
 * "23 h 12 min left to write first." — minutes, never a clock time (the P60
 * rule), ticking every 30 s from the first paint.
 */
export function Countdown({ expiresAt, testID }: { expiresAt: string; testID?: string }) {
  const theme = useTheme();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const { hours, minutes } = splitMinutes(minutesLeft(expiresAt, now));
  return (
    <Text
      style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
      testID={testID ?? 'match-countdown'}
    >
      {timeLeftSentence(hours, minutes)}
    </Text>
  );
}

/** Where "buy more" goes once TASK-078 wires store purchases. See the header. */
export function BuyMore({ what }: { what: string }) {
  const theme = useTheme();
  return (
    <Text
      style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
      testID="buy-more-placeholder"
      accessibilityLabel={`${what}: ${BUY_MORE_PLACEHOLDER}`}
    >
      {BUY_MORE_PLACEHOLDER}
    </Text>
  );
}
