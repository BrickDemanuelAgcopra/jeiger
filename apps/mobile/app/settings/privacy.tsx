/**
 * Privacy (`PROF-5`, and the discoverability half of feature map §2).
 *
 * ## Field-level privacy lives with the field
 *
 * `PROF-5`'s per-field visibility is on the **profile editor**, beside the
 * answer it governs — `PATCH /me/profile/fields/:key/visibility`. That is
 * deliberate and not a layout accident: a privacy screen listing twenty fields
 * away from their values is a screen where somebody hides the wrong one. What
 * belongs *here* is the settings that are about the account as a whole.
 *
 * ## Each of these is a column on `profiles`, written through one PATCH
 *
 * `ProfilePrivacy` is a small object, so the whole of it is written together —
 * unlike the per-field visibility, where a full-document write would revert
 * another device's change. Four switches is one screenful, and the user sees
 * the state they are saving.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { ProfilePrivacy, ProfileView } from '@jeiger/contracts';
import { Card, Select, Switch, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { myProfile, updateMyProfile } from '@/lib/api/profile';

/**
 * Who may start a direct message.
 *
 * `DM_CONTROLS`' own values, in its order, so a fourth added upstream shows up
 * here as a compile error rather than as a missing option.
 */
const DM_OPTIONS: Readonly<Record<ProfilePrivacy['dmControl'], string>> = {
  anyone: 'Anyone',
  matches: 'People I have matched with',
  friends: 'Friends only',
  none: 'Nobody',
};

export default function PrivacyScreen() {
  const theme = useTheme();
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      setProfile(await myProfile());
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
      <Screen testID="privacy-screen">
        <ScreenHeader title="Privacy" />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (profile === null) {
    return (
      <Screen testID="privacy-screen">
        <ScreenHeader title="Privacy" />
        <Loading />
      </Screen>
    );
  }

  const write = async (change: Partial<ProfilePrivacy>): Promise<void> => {
    try {
      setProfile(await updateMyProfile({ privacy: { ...profile.privacy, ...change } }));
      setNotice('Saved.');
    } catch (caught) {
      setNotice(describeError(caught));
      void read();
    }
  };

  return (
    <Screen testID="privacy-screen">
      <ScreenHeader title="Privacy" subtitle="Who can find you, and who can write to you." />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <Card>
          <View style={{ gap: theme.space[3] }}>
            {/*
              Three of the four `ProfilePrivacy` fields, and each one hides
              content the user had to write first — which is why they all ship
              *off* (`DEFAULT_PROFILE_PRIVACY`): they hide nothing until there
              is something to hide.
            */}
            <Switch
              label="Hide the groups I belong to"
              checked={profile.privacy.hideGroups}
              onChange={(next) => void write({ hideGroups: next })}
              testID="privacy-hide-groups"
            />
            <Switch
              label="Hide my interests"
              checked={profile.privacy.hideInterests}
              onChange={(next) => void write({ hideInterests: next })}
              testID="privacy-hide-interests"
            />
            <Switch
              label="Hide my stats"
              checked={profile.privacy.hideStats}
              onChange={(next) => void write({ hideStats: next })}
              testID="privacy-hide-stats"
            />
            {/* `RPS-7` (P64): the one setting that hides a name from strangers. */}
            <Switch
              label="Keep me off the RPS leaderboards"
              checked={profile.privacy.hideFromLeaderboard}
              onChange={(next) => void write({ hideFromLeaderboard: next })}
              testID="privacy-hide-from-leaderboard"
            />
          </View>
        </Card>

        <Card>
          <Select
            label="Who can message me"
            options={Object.entries(DM_OPTIONS).map(([value, label]) => ({ value, label }))}
            value={profile.privacy.dmControl}
            onChange={(next) => void write({ dmControl: next as ProfilePrivacy['dmControl'] })}
            testID="privacy-dm"
          />
        </Card>

        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {/* Points at where `PROF-5`'s per-field controls actually are. */}
          Individual answers — your height, your ethnicity — are hidden or shown beside the answer
          itself, on your profile.
        </Text>

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="privacy-notice"
          >
            {notice}
          </Text>
        )}
      </ScrollView>
    </Screen>
  );
}
