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
 *
 * ## The data licensing answer is the person's, not the profile's
 *
 * TASK-106h (`MON-3`; PRD §12 q1117, the web's `/settings/privacy` at
 * TASK-106r): whether their activity may be counted in licensed, anonymised
 * datasets. It is its own row (`GET`/`PUT /me/data-licensing/consent`), asked
 * of no plan and no flag. The switch shows `included` — whether a release made
 * now would count them — and the sentence under it says whether that is their
 * own answer or the basis's rule for silence (`dataLicensingConsentState`).
 * Turning it stores the switch's state as their answer; nothing is optimistic,
 * so a refused change leaves the switch where the stored answer is.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  dataLicensingConsentState,
  type DataLicensingConsent,
  type ProfilePrivacy,
  type ProfileView,
} from '@jeiger/contracts';
import { GlassSurface, Select, Switch, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { myDataLicensingConsent, setDataLicensingConsent } from '@/lib/api/data-licensing';
import { myProfile, updateMyProfile } from '@/lib/api/profile';
import { DATA_LICENSING_COPY, DATA_LICENSING_STATE_WORDS } from '@/lib/settings-copy';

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
  // `undefined` while reading; `null` when the answer could not be read.
  const [consent, setConsent] = useState<DataLicensingConsent | null | undefined>(undefined);
  const [consentNotice, setConsentNotice] = useState<string | null>(null);
  const [savingConsent, setSavingConsent] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      // The consent read never throws: a missing answer is this section's
      // sentence, never the screen's error.
      const [nextProfile, nextConsent] = await Promise.all([myProfile(), myDataLicensingConsent()]);
      setProfile(nextProfile);
      setConsent(nextConsent);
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

  const answer = async (granted: boolean): Promise<void> => {
    setSavingConsent(true);
    const result = await setDataLicensingConsent(granted);
    setSavingConsent(false);
    if (result.ok) {
      setConsent(result.consent);
      setConsentNotice('Saved.');
    } else {
      setConsentNotice(result.message);
    }
  };

  return (
    <Screen testID="privacy-screen">
      <ScreenHeader title="Privacy" subtitle="Who can find you, and who can write to you." />

      <ScrollView
        testID="privacy-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <GlassSurface>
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
        </GlassSurface>

        <GlassSurface>
          <Select
            label="Who can message me"
            options={Object.entries(DM_OPTIONS).map(([value, label]) => ({ value, label }))}
            value={profile.privacy.dmControl}
            onChange={(next) => void write({ dmControl: next as ProfilePrivacy['dmControl'] })}
            testID="privacy-dm"
          />
        </GlassSurface>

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

        <GlassSurface testID="privacy-data-licensing">
          <View style={{ gap: theme.space[3] }}>
            <Text
              accessibilityRole="header"
              style={{ ...theme.type.title, color: theme.colors.foreground }}
            >
              {DATA_LICENSING_COPY.title}
            </Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {DATA_LICENSING_COPY.description}
            </Text>
            {consent === undefined ? null : consent === null ? (
              <Text
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
                testID="data-licensing-consent-unread"
              >
                {DATA_LICENSING_COPY.unread}
              </Text>
            ) : (
              <>
                <Switch
                  label={DATA_LICENSING_COPY.label}
                  checked={consent.included}
                  disabled={savingConsent}
                  onChange={(next) => void answer(next)}
                  testID="data-licensing-consent"
                />
                <Text
                  style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
                  testID={`data-licensing-consent-state-${dataLicensingConsentState(consent)}`}
                >
                  {DATA_LICENSING_STATE_WORDS[dataLicensingConsentState(consent)]}
                </Text>
              </>
            )}
            {consentNotice === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
                testID="data-licensing-consent-notice"
              >
                {consentNotice}
              </Text>
            )}
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {DATA_LICENSING_COPY.afterwards}
            </Text>
          </View>
        </GlassSurface>
      </ScrollView>
    </Screen>
  );
}
