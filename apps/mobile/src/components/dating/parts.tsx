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
 * ## Buying credits is a store purchase (P78)
 *
 * `BuyMore` offers the packs the store sells for that kind, at the store's own
 * localised price, through the one store session (`lib/billing`). The server
 * records the purchase and credits the wallet; the screen then re-reads the
 * wallet (`onBought`) rather than adding the credits itself. Where there is no
 * store to buy from — no native module, no packs mapped for this store — it is
 * one sentence, never a disabled button (which reads as "you may not") and never
 * a link to the web's checkout, which App Store and Play rules forbid for
 * digital goods (q440).
 */

import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router, usePathname, type Href } from 'expo-router';
import {
  plansPath,
  splitMinutes,
  minutesLeft,
  VERIFICATION_DEEP_LINK,
  type ConsumableKind,
  type DateModeRequirement,
} from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import type { Refused } from '@/lib/api/dating';
import { useStoreSession } from '@/lib/billing/use-store-session';
import { BUY_MORE_UNAVAILABLE, timeLeftSentence, upgradeSentence } from '@/lib/dating/copy';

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
        ) : reason === 'plan' || reason === 'quota' ? (
          // TASK-094i: a plan or allowance denial leads to the plan screen, as
          // the web's `UpgradeNotice` does (P94a) — the one path, `plansPath`.
          <Button
            size="sm"
            variant="uv"
            onPress={() => router.push(plansPath() as Href)}
            testID="upgrade-see-plans"
          >
            See plans
          </Button>
        ) : undefined
      }
    >
      {upgradeSentence(feature, reason)}
    </Notice>
  );
}

/**
 * A `mode` refusal. When it names a missing photo verification (PRD §12 q453)
 * the switch is already on and "turn on Date Mode" would send somebody to a
 * setting that cannot help, so it says what the region asks for and opens
 * verification instead.
 */
export function ModeOffNotice({
  requires,
  testID,
  children,
}: {
  requires: DateModeRequirement | undefined;
  testID: string;
  children: ReactNode;
}) {
  if (requires === 'photo_verification') {
    return (
      <Notice
        tone="uv"
        testID="dating-needs-verification"
        action={
          <Button
            size="sm"
            variant="uv"
            onPress={() => router.push(VERIFICATION_DEEP_LINK as Href)}
            testID="dating-verify-photo"
          >
            Verify your photo
          </Button>
        }
      >
        Your region asks for a verified photo before you can use dating here.
      </Notice>
    );
  }
  return (
    <Notice
      tone="uv"
      testID={testID}
      action={
        <Button size="sm" variant="uv" onPress={() => router.push('/settings')}>
          Go to settings
        </Button>
      }
    >
      {children}
    </Notice>
  );
}

/** A whole section the API refused: Date Mode off gets its own sentence. */
export function RefusedSection({ refused, feature }: { refused: Refused; feature: string }) {
  if (refused.reason === 'mode') {
    return (
      <ModeOffNotice requires={refused.requires} testID="dating-mode-off">
        Turn on Date Mode to see people and matches.
      </ModeOffNotice>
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

/** The store's packs for one kind, or a sentence when there is none to buy. See the header. */
export function BuyMore({
  what,
  kind,
  onBought,
}: {
  what: string;
  kind: ConsumableKind;
  onBought?: () => void;
}) {
  const theme = useTheme();
  const { session, busy, notice, buy } = useStoreSession(onBought);
  if (session === undefined) return null;
  const packs = session?.packs.filter((pack) => pack.kind === kind) ?? [];

  if (packs.length === 0) {
    return (
      <Text
        style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
        testID="buy-more-unavailable"
        accessibilityLabel={`${what}: ${BUY_MORE_UNAVAILABLE}`}
      >
        {BUY_MORE_UNAVAILABLE}
      </Text>
    );
  }
  return (
    <View style={{ gap: theme.space[2] }} testID={`buy-more-${kind}`}>
      {packs.map((pack) => (
        <Button
          key={pack.productId}
          size="sm"
          variant="outline"
          loading={busy === pack.productId}
          disabled={busy !== null}
          onPress={() => void buy(pack.productId)}
          accessibilityLabel={`Buy ${pack.quantity} ${what} for ${pack.displayPrice}`}
          testID={`buy-pack-${pack.sku}`}
        >
          {`${pack.quantity} ${what} · ${pack.displayPrice}`}
        </Button>
      ))}
      {notice === null ? null : (
        <Text
          style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
          accessibilityLiveRegion="polite"
          testID="buy-more-notice"
        >
          {notice}
        </Text>
      )}
    </View>
  );
}
