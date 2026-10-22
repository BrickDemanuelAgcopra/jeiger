/**
 * Per-category notification preferences (`NOT-1`).
 *
 * ## All six families, always
 *
 * `GET /me/notification-preferences` returns every family whether or not the
 * user has saved anything, with the shipped defaults filled in. Its own
 * controller says why: the screen renders a complete grid, and *"making the
 * client merge defaults would put the defaults in three clients that would then
 * disagree the day one of them changes"*.
 *
 * ## One family per write
 *
 * `PUT` takes a single family, deliberately: *"a full-document PUT from a stale
 * screen silently reverts a change made on another device, and the screen only
 * ever changes one row at a time anyway"*.
 *
 * ## A preference cannot switch off a transactional message, and the screen says so
 *
 * The seven Account templates ignore these toggles — a verification link the
 * user cannot receive makes the account unverifiable. So the Account row is
 * shown with that stated rather than rendered as a switch that appears to work
 * and does not.
 *
 * ## Consent is one family's switch (P90e · PRD §12 q742)
 *
 * `marketingOptIn` is stored per family, but only an opt-in family
 * (`isOptInCategory` — today `marketing`) reads it: there it is the consent
 * without which nothing in the family is sent (`notificationPreferenceAllows`).
 * On every other family it has decided nothing since P09, so this screen no
 * longer draws a "Marketing and offers" switch under them — a write sends the
 * stored value back unchanged. A family shows only the channels its templates
 * use (`notificationFamilyChannels`: no SMS under the marketing consent). The
 * web's settings page says the same thing in the same words.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  NOTIFICATION_CATEGORIES,
  isOptInCategory,
  notificationFamilyChannels,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationPreference,
} from '@jeiger/contracts';
import { Card, Switch, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { notificationPreferences, setNotificationPreference } from '@/lib/api/social';

/** How each family reads to a person. The keys are the contract's. */
const FAMILY_LABELS: Readonly<Record<NotificationCategory, string>> = {
  account: 'Your account',
  reviews_content: 'Reviews and replies',
  business: 'Businesses you follow',
  events: 'Events and invitations',
  dating: 'Dating',
  new: 'What’s new at JEIGER',
  // P90d · opt-in only: nothing arrives until its consent switch is on.
  marketing: 'News and offers from JEIGER',
};

/** The four channels, in the order the grid shows them. */
const CHANNELS: readonly { key: NotificationChannel; label: string }[] = [
  { key: 'push', label: 'Push' },
  { key: 'email', label: 'Email' },
  { key: 'sms', label: 'SMS' },
  { key: 'inbox', label: 'In app' },
];

/**
 * The one transactional family.
 *
 * `account` is the only family the catalogue marks transactional, and its
 * templates ignore the toggles. Naming it here rather than inferring it keeps
 * the screen honest: the *mechanism* is server-side and this is only the copy.
 */
const TRANSACTIONAL: NotificationCategory = 'account';

export default function NotificationSettingsScreen() {
  const theme = useTheme();
  const [preferences, setPreferences] = useState<readonly NotificationPreference[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    try {
      setPreferences(await notificationPreferences());
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (phase === 'loading') {
    return (
      <Screen testID="notification-settings-screen">
        <ScreenHeader title="Notifications" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="notification-settings-screen">
        <ScreenHeader title="Notifications" />
        <ErrorState
          message={error ?? 'Could not load your preferences.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  const write = async (
    preference: NotificationPreference,
    change: Partial<NotificationPreference>,
  ): Promise<void> => {
    try {
      setPreferences(await setNotificationPreference({ ...preference, ...change }));
    } catch (caught) {
      setNotice(describeError(caught));
      void read();
    }
  };

  return (
    <Screen testID="notification-settings-screen">
      <ScreenHeader
        title="Notifications"
        subtitle="Choose how JEIGER reaches you, per kind of thing."
      />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
        testID="preference-grid"
      >
        {NOTIFICATION_CATEGORIES.map((category) => {
          const preference = preferences.find((entry) => entry.category === category);
          if (preference === undefined) return null;

          const transactional = category === TRANSACTIONAL;
          const optIn = isOptInCategory(category);
          const offered = notificationFamilyChannels(category);

          return (
            <Card variant="glass" key={category} testID={`preferences-${category}`}>
              <View style={{ gap: theme.space[3] }}>
                <Text
                  accessibilityRole="header"
                  style={{ ...theme.type.title, color: theme.colors.foreground }}
                >
                  {FAMILY_LABELS[category]}
                </Text>

                {transactional ? (
                  <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                    Verification links, one-time codes, security alerts and billing always reach
                    you. Turning these off would lock you out of your own account.
                  </Text>
                ) : null}

                {optIn ? (
                  <View style={{ gap: theme.space[1] }}>
                    <Switch
                      label="Send me news and offers from JEIGER"
                      checked={preference.marketingOptIn}
                      onChange={(next) => void write(preference, { marketingOptIn: next })}
                      testID={`pref-${category}-consent`}
                    />
                    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                      Off until you turn it on. Campaigns go only to people who have agreed, and you
                      can turn this off here or from any campaign email.
                    </Text>
                    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                      Where to send them once you agree:
                    </Text>
                  </View>
                ) : null}

                {CHANNELS.filter((channel) => offered.includes(channel.key)).map((channel) => (
                  <Switch
                    key={channel.key}
                    label={channel.label}
                    checked={preference[channel.key]}
                    disabled={transactional}
                    onChange={(next) => void write(preference, { [channel.key]: next })}
                    testID={`pref-${category}-${channel.key}`}
                  />
                ))}
              </View>
            </Card>
          );
        })}

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
            testID="preferences-error"
          >
            {notice}
          </Text>
        )}
      </ScrollView>
    </Screen>
  );
}
