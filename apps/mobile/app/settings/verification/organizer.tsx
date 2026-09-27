/**
 * Settings ▸ Verification ▸ Organizer — `VER-2`'s organizer verification on the
 * phone (TASK-094i over P70's `/me/verification/organizer`; feature map §30;
 * the web's `/settings/verification/organizer`, P94b; PRD §12 q436: every
 * verification notice lands on the Verification screen, and this is below it).
 *
 * ## Where the account stands
 *
 * `organizerVerificationStanding` (contracts) over the account's own requests
 * at this moment: the newest request decides whatever order they arrive in, and
 * an approval whose document has expired reads as expired before the sweep has
 * rewritten the row. The form is drawn only when nothing is pending — the API's
 * own refusal (`already_pending`) — so a rejected, expired or even approved
 * account can send a new document. A reviewer's note is shown as written.
 *
 * ## Documents are photographed, then uploaded, then named
 *
 * The phone carries a camera and no file picker (the project photos' reasoning,
 * P94f), so each document is a picture taken with the back camera and
 * `exif: false`. On Send each picture is uploaded as `verification` media owned
 * by the account — private, seen by the account and the reviewer only — and
 * `POST /me/verification/organizer` names them. After a refusal the ids already
 * uploaded are **re-sent** rather than uploaded again (P94b), until the set of
 * pictures changes. The number of documents is the submit schema's own bound
 * (`VERIFICATION_DOCUMENTS_MAX`), so the screen cannot offer one the API would
 * refuse.
 */

import { useCallback, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import {
  organizerVerificationStanding,
  VERIFICATION_DOCUMENTS_MAX,
  type OrganizerVerification,
} from '@jeiger/contracts';
import { Badge, Button, Card, Input, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { uploadMedia } from '@/lib/api/media';
import { refusalOf } from '@/lib/api/refusal';
import { myOrganizerVerifications, submitOrganizerVerification } from '@/lib/api/verification';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { myUserId } from '@/lib/session/me';
import {
  expiryOf,
  ORGANIZER_COPY,
  ORGANIZER_STATUS_WORDS,
  organizerRequestSentence,
  standingSentence,
} from '@/lib/settings-copy';

export default function OrganizerVerificationScreen() {
  const theme = useTheme();
  const read = useDatingRead(myOrganizerVerifications);
  const [submitted, setSubmitted] = useState(false);

  const onSent = useCallback(() => {
    setSubmitted(true);
    void read.reload();
  }, [read]);

  if (read.value === undefined) {
    return (
      <Screen testID="organizer-verification-screen">
        <ScreenHeader title={ORGANIZER_COPY.title} />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={ORGANIZER_COPY.unreadable} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const rows = read.value;
  const standing = organizerVerificationStanding(rows, new Date());
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  const heading = { ...theme.type.h3, color: theme.colors.foreground };

  return (
    <Screen insetBottom testID="organizer-verification-screen">
      <ScreenHeader title={ORGANIZER_COPY.title} subtitle={ORGANIZER_COPY.intro} />
      <ScrollView
        testID="organizer-verification-scroll"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <View style={{ gap: theme.space[1] }}>
          <Text style={heading} accessibilityRole="header">
            {ORGANIZER_COPY.standingHeading}
          </Text>
          <Text
            style={{ ...theme.type.body, color: theme.colors.foreground }}
            testID={`organizer-standing-${standing.state}`}
          >
            {standingSentence(standing)}
          </Text>
          {standing.latest?.note == null ? null : (
            <Text style={caption}>{`${ORGANIZER_COPY.note} ${standing.latest.note}`}</Text>
          )}
          {submitted ? (
            <Text style={caption} accessibilityLiveRegion="polite" testID="organizer-submitted">
              {ORGANIZER_COPY.submitted}
            </Text>
          ) : null}
        </View>

        {standing.canSubmit ? (
          <DocumentsForm again={standing.state !== 'none'} onSent={onSent} />
        ) : (
          <Text style={caption} testID="organizer-pending">
            {ORGANIZER_COPY.pending}
          </Text>
        )}

        {rows.length === 0 ? null : (
          <View style={{ gap: theme.space[2] }}>
            <Text style={heading} accessibilityRole="header">
              {ORGANIZER_COPY.historyHeading}
            </Text>
            {rows.map((row) => (
              <OrganizerRequestRow key={row.id} row={row} />
            ))}
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

function OrganizerRequestRow({ row }: { readonly row: OrganizerVerification }) {
  const theme = useTheme();
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  return (
    <Card>
      <View style={{ gap: theme.space[1] }} testID={`organizer-request-${row.id}`}>
        <Badge size="sm">{ORGANIZER_STATUS_WORDS[row.status]}</Badge>
        <Text style={caption}>{organizerRequestSentence(row)}</Text>
        {row.reference === null ? null : <Text style={caption}>{row.reference}</Text>}
        {row.note === null ? null : (
          <Text style={caption}>{`${ORGANIZER_COPY.note} ${row.note}`}</Text>
        )}
      </View>
    </Card>
  );
}

function DocumentsForm({
  again,
  onSent,
}: {
  readonly again: boolean;
  readonly onSent: () => void;
}) {
  const theme = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [pictures, setPictures] = useState<readonly string[]>([]);
  const [reference, setReference] = useState('');
  const [expiry, setExpiry] = useState('');
  const [dateError, setDateError] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The ids a refused attempt already uploaded, for the same pictures (P94b).
  const uploaded = useRef<{
    readonly uris: readonly string[];
    readonly ids: readonly string[];
  } | null>(null);
  const full = pictures.length >= VERIFICATION_DOCUMENTS_MAX;

  const open = async () => {
    setProblem(null);
    const granted = permission?.granted === true || (await requestPermission()).granted;
    if (!granted) {
      setProblem('The camera could not be used. Allow it in your phone’s settings.');
      return;
    }
    setCameraOpen(true);
  };

  const capture = async () => {
    try {
      // `exif: false`: nothing about the device or the place travels with it.
      const picture = await camera.current?.takePictureAsync({ quality: 0.8, exif: false });
      if (picture === undefined) return;
      setPictures((current) => [...current, picture.uri].slice(0, VERIFICATION_DOCUMENTS_MAX));
      setCameraOpen(false);
    } catch {
      setProblem('The picture could not be taken.');
      setCameraOpen(false);
    }
  };

  const send = async () => {
    setProblem(null);
    if (pictures.length === 0) {
      setProblem(ORGANIZER_COPY.pick);
      return;
    }
    const expiresAt = expiryOf(expiry);
    if (expiresAt === false) {
      setDateError(ORGANIZER_COPY.badDate);
      return;
    }
    setDateError(undefined);
    setSending(true);
    try {
      const same =
        uploaded.current !== null &&
        uploaded.current.uris.length === pictures.length &&
        uploaded.current.uris.every((uri, index) => uri === pictures[index]);
      let ids: readonly string[];
      if (same && uploaded.current !== null) {
        ids = uploaded.current.ids;
      } else {
        const owner = await myUserId();
        if (owner === null) throw new Error('No account.');
        ids = (
          await Promise.all(
            pictures.map((uri) => uploadMedia({ uri, ownerType: 'verification', ownerId: owner })),
          )
        ).map((media) => media.id);
        uploaded.current = { uris: pictures, ids };
      }
      const trimmed = reference.trim();
      await submitOrganizerVerification({
        documentMediaIds: [...ids],
        ...(trimmed.length === 0 ? {} : { reference: trimmed }),
        ...(expiresAt === null ? {} : { expiresAt }),
      });
      uploaded.current = null;
      setPictures([]);
      setReference('');
      setExpiry('');
      onSent();
    } catch (caught) {
      setProblem(refusalOf(caught, 'Your documents could not be sent.').message);
    } finally {
      setSending(false);
    }
  };

  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };

  return (
    <View style={{ gap: theme.space[2] }} testID="organizer-form">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }} accessibilityRole="header">
        {again ? ORGANIZER_COPY.formAgain : ORGANIZER_COPY.formHeading}
      </Text>
      <Text style={caption}>{ORGANIZER_COPY.explain}</Text>
      <Text style={caption} testID="organizer-document-count">
        {`${pictures.length} of up to ${VERIFICATION_DOCUMENTS_MAX} documents`}
      </Text>

      {pictures.length === 0 ? null : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {pictures.map((uri, index) => (
            <View key={uri} style={{ gap: theme.space[1] }} testID="organizer-document">
              <Image
                source={{ uri }}
                style={{ width: 96, height: 96, borderRadius: theme.radius.card }}
                accessibilityLabel={`Document ${index + 1}`}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove document ${index + 1}`}
                onPress={() => setPictures((current) => current.filter((entry) => entry !== uri))}
                disabled={sending}
              >
                <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>Remove</Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {cameraOpen ? (
        <View style={{ gap: theme.space[2] }}>
          <CameraView
            ref={camera}
            facing="back"
            mode="picture"
            style={{ width: '100%', aspectRatio: 3 / 4, borderRadius: theme.radius.card }}
            testID="organizer-camera"
          />
          <Button onPress={() => void capture()} testID="organizer-capture">
            Take picture
          </Button>
          <Button variant="ghost" onPress={() => setCameraOpen(false)}>
            Cancel
          </Button>
        </View>
      ) : full ? null : (
        <Button
          variant="outline"
          disabled={sending}
          onPress={() => void open()}
          testID="organizer-open-camera"
        >
          {pictures.length === 0 ? 'Photograph a document' : 'Photograph another'}
        </Button>
      )}

      <Input
        label={ORGANIZER_COPY.reference}
        value={reference}
        onChangeText={setReference}
        maxLength={120}
        testID="organizer-reference"
      />
      <Input
        label={ORGANIZER_COPY.expiresOn}
        hint={ORGANIZER_COPY.expiresOnHint}
        value={expiry}
        onChangeText={setExpiry}
        error={dateError}
        autoCapitalize="none"
        keyboardType="numbers-and-punctuation"
        maxLength={10}
        testID="organizer-expiry"
      />
      {problem === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          testID="organizer-problem"
        >
          {problem}
        </Text>
      )}
      <Button
        variant="uv"
        loading={sending}
        disabled={cameraOpen}
        onPress={() => void send()}
        testID="organizer-submit"
      >
        {ORGANIZER_COPY.submit}
      </Button>
    </View>
  );
}
