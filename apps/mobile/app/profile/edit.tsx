/**
 * The profile editor — rendered from the field catalogue (`PROF-1`, `PROF-3`,
 * `PROF-5`).
 *
 * ## The form is data
 *
 * `GET /profile-fields` answers with the fields this account may fill in **for
 * its country**: the type, the options, whether it is required *here*, and the
 * limits. That is `PROF-3` — a catalogue an administrator edits — and `GEO-2`'s
 * region rules are why the list differs between countries (Opening Moves is
 * mandatory in Canada).
 *
 * So the screen groups by `section`, orders by `position`, and renders each
 * field through `ProfileFieldEditor`. A hard-coded form would be wrong three
 * ways at once: it would miss a field added in the console, show one restricted
 * to another country, and enforce its own idea of "required".
 *
 * ## Every field saves on its own
 *
 * `PUT /me/profile/fields/:key` is per field, and so is the visibility
 * `PATCH`. That is not a limitation to work around: a profile with twenty
 * answers, saved as one document, means a stale screen silently reverting the
 * answer somebody gave on their laptop. Saving per field also means a 422 on
 * one answer does not lose the other nineteen.
 *
 * The trade is that there is no "Save" button, and the screen has to say so —
 * an editor with no visible commit reads as broken until it tells you it has
 * already saved.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type {
  MediaView,
  ProfileFieldValueView,
  ProfileFieldVisibility,
  ProfileView,
} from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { ProfileAiInsights } from '@/components/profile/AiInsights';
import { ProfileFieldEditor } from '@/components/ProfileFieldEditor';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { catalogOptions, type CatalogOption } from '@/lib/api/discovery';
import { gate } from '@/lib/can';
import {
  myProfile,
  profileFieldCatalogue,
  profileGallery,
  setFieldVisibility,
  setProfileField,
  updateMyProfile,
  type CatalogueField,
} from '@/lib/api/profile';

export default function EditProfileScreen() {
  const theme = useTheme();

  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [fields, setFields] = useState<readonly CatalogueField[]>([]);
  const [catalogs, setCatalogs] = useState<Readonly<Record<string, readonly CatalogOption[]>>>({});
  const [values, setValues] = useState<Readonly<Record<string, ProfileFieldValueView>>>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  /*
   * §33's guidance and photo feedback (`PROF-4`). One capability for both —
   * §29 sells one cell — resolved once for the screen, and `allow` only: a
   * boolean the account does not carry has nothing to prompt about here, and
   * `AiAnswer` words the refusal if the button is pressed anyway.
   */
  const [allowInsights, setAllowInsights] = useState(false);
  const [photos, setPhotos] = useState<readonly MediaView[]>([]);

  const read = useCallback(async (): Promise<void> => {
    try {
      const [next, catalogue] = await Promise.all([myProfile(), profileFieldCatalogue()]);
      setProfile(next);
      setFields(catalogue);
      /*
       * The album, for the photo panel: a note is shown beside the picture it
       * is about, and with nothing to look at the ask is not offered at all.
       * Softened, because a gallery that will not load is not a reason to
       * refuse to edit a bio.
       */
      setPhotos(await profileGallery(next.userId).catch(() => []));

      // Index the answers by key, so a field renders its own value without
      // scanning the list per field.
      const indexed: Record<string, ProfileFieldValueView> = {};
      for (const value of next.fields) indexed[value.fieldKey] = value;
      setValues(indexed);

      /*
       * Resolve each referenced catalogue **once**.
       *
       * Several fields point at the same one (interests, causes, looking-to),
       * so the set is deduplicated before fetching. A per-field fetch would be
       * a dozen requests for a screen that needs three.
       */
      const referenced = new Set(
        catalogue.flatMap((field) =>
          field.options.source === 'catalog' ? [field.options.catalog] : [],
        ),
      );

      const resolved: Record<string, readonly CatalogOption[]> = {};
      await Promise.all(
        [...referenced].map(async (name) => {
          // A catalogue that fails to load leaves its field with no options
          // rather than failing the screen: the label and the privacy control
          // are still useful.
          resolved[name] = await catalogOptions(name).catch(() => []);
        }),
      );
      setCatalogs(resolved);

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

  useEffect(() => {
    void gate('photo.insights').then((outcome) => setAllowInsights(outcome === 'allow'));
  }, []);

  /** Grouped by `section` and ordered by `position` — the catalogue's own shape. */
  const sections = useMemo(() => {
    const grouped = new Map<string, CatalogueField[]>();

    // `.sort()` on a copy, not `.toSorted()`: the Hermes in this React Native
    // has no `Array.prototype.toSorted`, and this line runs during **render**,
    // so it took the whole screen down with "undefined is not a function".
    // `FinalizationRegistry` was the same lesson (PRD §12 q441): a builtin is
    // verified against the engine, not the specification — and nothing had
    // ever opened this screen on a device until P84f put a feature on it.
    const ordered = [...fields];
    ordered.sort((left, right) => left.position - right.position);
    for (const field of ordered) {
      const bucket = grouped.get(field.section) ?? [];
      bucket.push(field);
      grouped.set(field.section, bucket);
    }

    return [...grouped.entries()];
  }, [fields]);

  const saveField = async (field: CatalogueField, value: unknown): Promise<void> => {
    setErrors((previous) => ({ ...previous, [field.key]: '' }));

    try {
      const written = await setProfileField(field.key, { value });
      setValues((previous) => ({ ...previous, [field.key]: written }));
      setSaved(field.label);
    } catch (caught) {
      const perField = fieldErrorsOf(caught);
      setErrors((previous) => ({
        ...previous,
        // The API's message for this field if it named one, and its general
        // message otherwise — never a client-invented "invalid".
        [field.key]: perField['value'] ?? describeError(caught),
      }));
    }
  };

  const saveVisibility = async (
    field: CatalogueField,
    visibility: ProfileFieldVisibility,
  ): Promise<void> => {
    try {
      const written = await setFieldVisibility(field.key, visibility);
      setValues((previous) => ({ ...previous, [field.key]: written }));
      setSaved(`${field.label} visibility`);
    } catch (caught) {
      setErrors((previous) => ({ ...previous, [field.key]: describeError(caught) }));
    }
  };

  if (phase === 'loading') {
    return (
      <Screen testID="edit-profile-screen">
        <ScreenHeader title="Your profile" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="edit-profile-screen">
        <ScreenHeader title="Your profile" />
        <ErrorState message={error ?? 'Could not load your profile.'} onRetry={() => void read()} />
      </Screen>
    );
  }

  return (
    <Screen testID="edit-profile-screen">
      <ScreenHeader title="Your profile" subtitle="Changes save as you make them." />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[12],
          gap: theme.space[6],
        }}
        keyboardShouldPersistTaps="handled"
        testID="profile-form"
      >
        {saved === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
            testID="profile-saved"
          >
            Saved {saved}.
          </Text>
        )}

        {/* The two fields that are columns on `profiles` rather than catalogue
            entries, so they are the one hand-written part of this form. */}
        <BasicFields profile={profile} onSaved={(label) => setSaved(label)} />

        {sections.map(([section, group]) => (
          <View key={section} style={{ gap: theme.space[4] }}>
            <Text
              accessibilityRole="header"
              style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
            >
              {section}
            </Text>

            {group.map((field) => (
              <ProfileFieldEditor
                key={field.key}
                field={field}
                value={values[field.key]}
                catalogs={catalogs}
                {...(errors[field.key] === undefined || errors[field.key] === ''
                  ? {}
                  : { error: errors[field.key] })}
                onChange={(value) => void saveField(field, value)}
                onVisibilityChange={(visibility) => void saveVisibility(field, visibility)}
              />
            ))}
          </View>
        ))}

        {/*
          `PROF-4`'s guidance, photo feedback and Best Photo (P84c's routes,
          P84f's surface). At the foot of the editor because the advice is
          about the fields above it and this is where somebody acts on it —
          `apps/web` puts the same pair beside `/profile/preview`, which the
          phone does not have. Both are buttons, never reads: each asks a model
          and the photo one sends pixels (PRD §12 q601).
        */}
        {allowInsights ? <ProfileAiInsights photos={photos} /> : null}
      </ScrollView>
    </Screen>
  );
}

/**
 * Display name and bio.
 *
 * `PATCH /me/profile` rather than the per-field route, because these are
 * columns on `profiles` and not catalogue entries — and they have a Save button
 * because a display name that saved on every keystroke would be twenty writes
 * and twenty chances for `DisplayNameIssue` to fire mid-word.
 */
function BasicFields({
  profile,
  onSaved,
}: {
  profile: ProfileView | null;
  onSaved: (label: string) => void;
}) {
  const theme = useTheme();
  const [displayName, setDisplayName] = useState(profile?.displayName ?? '');
  const [bio, setBio] = useState(profile?.bio ?? '');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    setBusy(true);
    setErrors({});

    try {
      await updateMyProfile({
        displayName: displayName.trim() === '' ? null : displayName.trim(),
        bio: bio.trim() === '' ? null : bio.trim(),
      });
      onSaved('your name and bio');
    } catch (caught) {
      const perField = fieldErrorsOf(caught);
      setErrors(
        Object.keys(perField).length > 0 ? perField : { displayName: describeError(caught) },
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[3] }}>
      <Input
        label="Display name"
        value={displayName}
        onChangeText={setDisplayName}
        {...(errors['displayName'] === undefined ? {} : { error: errors['displayName'] })}
        testID="profile-display-name"
      />
      <Input
        label="Bio"
        value={bio}
        onChangeText={setBio}
        multiline
        {...(errors['bio'] === undefined ? {} : { error: errors['bio'] })}
        testID="profile-bio"
      />
      <Button variant="secondary" loading={busy} onPress={() => void save()} testID="profile-save">
        Save name and bio
      </Button>
    </View>
  );
}
