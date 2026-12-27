/**
 * Settings: Date Mode, the biometric lock, and the way to everything else
 * (`AUTH-4`, `AUTH-5`).
 *
 * ## Date Mode's precondition is the server's, and so is its explanation
 *
 * `AUTH-5` needs a verified phone before Date Mode can go on, and
 * `DatingModeResponse` carries `canEnable` and `blockedReason` — so the switch
 * is disabled with the *reason* rather than being offered and then refused with
 * `403 { reason: 'mode' }`. The precondition is checked server-side either way;
 * reading it here is what turns a refusal into an explanation.
 *
 * The **effects** of turning it off are also on the response
 * (`offEffects`), because they are a `dating.mode_off_effects` config row. So
 * the confirmation copy is whatever an administrator decided, and adding a
 * fifth effect does not need a store release.
 *
 * ## The biometric lock is a screen lock, and the copy says so
 *
 * The token is already protected by the keychain's own `WHEN_UNLOCKED` class;
 * this prompt stops a handed-over unlocked phone from showing somebody's
 * messages. `biometrics.ts` explains why `requireAuthentication` on the
 * keychain entry itself would be the wrong mechanism, and why the passcode
 * fallback stays on.
 */

import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  LEGAL_DOCUMENT_KINDS,
  legalPath,
  PLANS_PATH,
  type DatingModeResponse,
} from '@jeiger/contracts';
import { GlassSurface, Icon, Switch, useTheme, type IconName } from '@jeiger/ui-native';

import { AppearanceSection } from '@/components/AppearanceSection';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { datingMode, setDatingMode } from '@/lib/api/profile';
import {
  biometricCapability,
  isBiometricLockEnabled,
  setBiometricLock,
  type BiometricCapability,
} from '@/lib/biometrics';
import { CMS_COPY, LEGAL_KIND_LABELS } from '@/lib/cms-copy';
import { buildProfile } from '@/lib/env';

const LINKS: readonly { href: string; label: string; icon: IconName; testID: string }[] = [
  {
    href: '/settings/notifications',
    label: 'Notifications',
    icon: 'bell',
    testID: 'settings-notifications',
  },
  { href: '/settings/devices', label: 'Devices', icon: 'send', testID: 'settings-devices' },
  // `PAY-1` mobile (P78): store plans and Restore purchases — the plan screen
  // at `/plans` since TASK-094i, which every upgrade prompt also opens.
  {
    href: PLANS_PATH,
    label: 'Plans & purchases',
    icon: 'star',
    testID: 'settings-purchases',
  },
  // `PAY-2` (TASK-094i): the consumables wallet — balances, lots, history, packs.
  { href: '/settings/wallet', label: 'Wallet', icon: 'hand-coins', testID: 'settings-wallet' },
  // `AUTH-3` (TASK-306): the code from the confirmation email.
  { href: '/settings/email', label: 'Confirm your email', icon: 'check', testID: 'settings-email' },
  { href: '/settings/privacy', label: 'Privacy', icon: 'lock', testID: 'settings-privacy' },
  /*
   * `PROF-6` (P87d's API, P87f's screens). Here as well as on a profile,
   * because withdrawing a link is something you go looking for after the
   * profile you shared is out of mind — and `DELETE /me/recommendations/:id` is
   * never gated, so it must stay reachable when the feature itself is off.
   */
  {
    href: '/settings/recommendations',
    label: 'Recommendations you sent',
    icon: 'share-2',
    testID: 'settings-recommendations',
  },
  // `VER-1` (P73) — also where every verification notice deep-links.
  {
    href: '/settings/verification',
    label: 'Verification',
    icon: 'check',
    testID: 'settings-verification',
  },
  {
    href: '/dating/settings',
    label: 'Travel, Snooze & Incognito',
    icon: 'moon',
    testID: 'settings-dating-visibility',
  },
  // Feature map §39 (TASK-094i): ask for help, and see what you asked.
  {
    href: '/settings/support',
    label: 'Help and support',
    icon: 'message-circle',
    testID: 'settings-support',
  },
  {
    href: '/settings/danger',
    label: 'Your data and account',
    icon: 'x',
    testID: 'settings-danger',
  },
];

export default function SettingsScreen() {
  const theme = useTheme();
  const [mode, setMode] = useState<DatingModeResponse | null>(null);
  const [biometrics, setBiometrics] = useState<BiometricCapability | null>(null);
  const [lockOn, setLockOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    setError(null);

    try {
      const [next, capability, enabled] = await Promise.all([
        datingMode(),
        biometricCapability(),
        isBiometricLockEnabled(),
      ]);
      setMode(next);
      setBiometrics(capability);
      setLockOn(enabled);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (error !== null) {
    return (
      <Screen testID="settings-screen">
        <ScreenHeader title="Settings" />
        <View style={{ paddingHorizontal: theme.space[4] }}>
          <AppearanceSection />
        </View>
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (mode === null || biometrics === null) {
    return (
      <Screen testID="settings-screen">
        <ScreenHeader title="Settings" />
        <View style={{ paddingHorizontal: theme.space[4] }}>
          <AppearanceSection />
        </View>
        <Loading />
      </Screen>
    );
  }

  const toggleMode = async (enabled: boolean): Promise<void> => {
    try {
      setMode(await setDatingMode({ enabled }));
      setNotice(enabled ? 'Date Mode is on.' : 'Date Mode is off.');
    } catch (caught) {
      setNotice(describeError(caught));
      // Re-read rather than assume: the server may have refused for a reason
      // the screen did not know about, and its answer is the truth.
      void read();
    }
  };

  return (
    <Screen testID="settings-screen">
      <ScreenHeader title="Settings" subtitle={`Connected to ${buildProfile()}`} />

      <ScrollView
        testID="settings-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <AppearanceSection />

        <GlassSurface>
          <View style={{ gap: theme.space[2] }}>
            <Switch
              label="Date Mode"
              // `uv` is the design system's colour for Date Mode specifically.
              tone="uv"
              checked={mode.enabled}
              disabled={!mode.canEnable && !mode.enabled}
              onChange={(next) => void toggleMode(next)}
              testID="date-mode"
            />

            {/*
              The server's reason, not an invented one. `phone_unverified` is
              the only value `AUTH-5` defines, and the copy names the fix.
            */}
            {!mode.canEnable && !mode.enabled ? (
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                {mode.blockedReason === 'phone_unverified'
                  ? 'Verify a phone number first — Date Mode needs one.'
                  : 'Date Mode is not available on this account yet.'}
              </Text>
            ) : null}

            {/*
              What switching it off does, from `dating.mode_off_effects`. Shown
              while it is on, because that is when the question arises.
            */}
            {mode.enabled ? (
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                Turning it off{' '}
                {[
                  mode.offEffects.hiddenFromCandidates ? 'hides you from Discover' : null,
                  mode.offEffects.pauseMatchTimers ? 'pauses match timers' : null,
                  mode.offEffects.chatsReadable ? 'keeps chats readable' : null,
                  mode.offEffects.chatsWritable
                    ? 'keeps chats open'
                    : 'closes chats to new messages',
                ]
                  .filter((effect): effect is string => effect !== null)
                  .join(', ')}
                .
              </Text>
            ) : null}
          </View>
        </GlassSurface>

        <GlassSurface>
          <View style={{ gap: theme.space[2] }}>
            <Switch
              label={`Lock JEIGER with ${biometrics.label}`}
              checked={lockOn}
              disabled={!biometrics.deviceSecured}
              onChange={(next) => {
                void (async () => {
                  const ok = await setBiometricLock(next);
                  setLockOn(ok ? next : lockOn);
                  if (!ok) setNotice('That did not verify, so the lock is unchanged.');
                })();
              }}
              testID="biometric-lock"
            />
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {biometrics.deviceSecured
                ? // Honest about what it is: the token is already encrypted by
                  // the keychain; this is a screen lock.
                  'Asks for your face, fingerprint or device passcode when you open the app.'
                : 'Set a device passcode first — there would be nothing to fall back to.'}
            </Text>
          </View>
        </GlassSurface>

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="settings-notice"
          >
            {notice}
          </Text>
        )}

        <GlassSurface padding={theme.space[2]}>
          {LINKS.map((link) => (
            <SettingsRow key={link.href} {...link} />
          ))}
        </GlassSurface>

        {/*
          TASK-094h · `CMS-1`: the legal documents, each the current version
          (`/legal/:kind`). Where to read what the consent prompt on Home asked
          about, and what is in force whether or not it asked.
        */}
        <GlassSurface padding={theme.space[2]}>
          <Text
            accessibilityRole="header"
            style={{
              ...theme.type.label,
              color: theme.colors.foregroundMuted,
              paddingHorizontal: theme.space[3],
            }}
          >
            {CMS_COPY.legalHeading}
          </Text>
          {LEGAL_DOCUMENT_KINDS.map((kind) => (
            <SettingsRow
              key={kind}
              href={legalPath(kind)}
              label={LEGAL_KIND_LABELS[kind]}
              icon="file-text"
              testID={`settings-legal-${kind}`}
            />
          ))}
        </GlassSurface>
      </ScrollView>
    </Screen>
  );
}

function SettingsRow({
  href,
  label,
  icon,
  testID,
}: {
  readonly href: string;
  readonly label: string;
  readonly icon: IconName;
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      onPress={() => router.push(href as never)}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space[3],
        minHeight: theme.control.md,
        paddingHorizontal: theme.space[3],
        borderRadius: theme.radius.input,
        backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
      })}
      testID={testID}
    >
      <Icon name={icon} size={18} color={theme.colors.foregroundMuted} />
      <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>{label}</Text>
      <Icon name="chevron-right" size={18} color={theme.colors.foregroundSubtle} />
    </Pressable>
  );
}
