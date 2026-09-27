/**
 * Photo and ID verification — `VER-1` (P73; the web's `/settings/verification`).
 *
 * Where every verification notice deep-links (`VERIFICATION_DEEP_LINK`): the
 * approval, the rejection with its reason, "please verify again", and a match
 * asking. Each kind shows its status (`VERIFICATION_STATUS_COPY` over the
 * contracts' statuses), why it cannot start (`blockedReason`, `retryAt`), and
 * its one action.
 *
 * ## The selfie is taken here, with the front camera
 *
 * An in-app `CameraView`, not the system picker: the check compares a person
 * with their profile photos, and a picker would offer the gallery — the one
 * place an old or borrowed photo lives. The picture is uploaded as an ordinary
 * media item with the private owner type `verification` (the owner is the
 * person), then `POST /me/verification/photo` names it. The server reads the
 * bytes, strips EXIF and decides nothing: a person reviews it (P70).
 *
 * ## The ID check is the provider's page
 *
 * `POST /me/verification/id` answers a provider session URL, opened in the
 * system browser. A deployment with no provider answers `unavailable` and the
 * screen says so.
 */

import { useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Image } from 'expo-image';
import * as WebBrowser from 'expo-web-browser';
import {
  VERIFICATION_REJECTION_MESSAGES,
  type IdDocumentType,
  type MyVerification,
} from '@jeiger/contracts';
import { Badge, Button, Select, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/dating/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { refusalOf } from '@/lib/api/dating';
import { uploadMedia } from '@/lib/api/media';
import {
  myVerification,
  startIdVerification,
  startPhotoVerification,
} from '@/lib/api/verification';
import {
  ID_DOCUMENT_COPY,
  VERIFICATION_BLOCKED_COPY,
  VERIFICATION_STATUS_COPY,
} from '@/lib/dating/copy';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { myUserId } from '@/lib/session/me';

type KindSummary = MyVerification['photo'] | MyVerification['id'];

function KindStatus({ summary }: { summary: KindSummary }) {
  const theme = useTheme();
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  if (!summary.available) return <Text style={caption}>Not available where you are.</Text>;
  if (summary.verified) {
    return (
      <Badge tone="success" size="sm" testID="verified-badge">
        Verified.
      </Badge>
    );
  }
  return (
    <View style={{ gap: theme.space[1] }}>
      {summary.latest === null ? null : (
        <Text style={caption}>
          {VERIFICATION_STATUS_COPY[summary.latest.status]}
          {summary.latest.rejectionCode === null
            ? ''
            : ` ${VERIFICATION_REJECTION_MESSAGES[summary.latest.rejectionCode]}`}
        </Text>
      )}
      {summary.blockedReason === null || summary.blockedReason === 'already_verified' ? null : (
        <Text style={caption}>{VERIFICATION_BLOCKED_COPY[summary.blockedReason]}</Text>
      )}
      {summary.retryAt === null ? null : (
        <Text style={caption}>
          {`You can try again ${new Date(summary.retryAt).toLocaleString()}.`}
        </Text>
      )}
    </View>
  );
}

export default function VerificationScreen() {
  const theme = useTheme();
  const read = useDatingRead(myVerification);

  return (
    <Screen insetBottom testID="verification-screen">
      <ScreenHeader title="Verification" subtitle="Show matches you are who your photos say." />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView
          testID="verification-scroll"
          contentContainerStyle={{ padding: theme.space[4], gap: theme.space[6] }}
        >
          <PhotoSection summary={read.value.photo} onDone={() => void read.reload()} />
          <IdSection summary={read.value.id} onDone={() => void read.reload()} />
          {/*
            TASK-094i · `VER-2`: organizer verification lives below this screen
            (q436: every verification notice lands here), as on the web.
          */}
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
              Organizer verification
            </Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Running events? Send a document that shows who you are as an organizer.
            </Text>
            <Button
              variant="outline"
              onPress={() => router.push('/settings/verification/organizer' as Href)}
              testID="organizer-verification-link"
            >
              Organizer verification
            </Button>
          </View>
        </ScrollView>
      )}
    </Screen>
  );
}

function PhotoSection({
  summary,
  onDone,
}: {
  summary: MyVerification['photo'];
  onDone: () => void;
}) {
  const theme = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [phase, setPhase] = useState<'idle' | 'camera' | 'preview' | 'sending' | 'sent'>('idle');
  const [photo, setPhoto] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = async (): Promise<void> => {
    setError(null);
    const granted = permission?.granted === true || (await requestPermission()).granted;
    if (!granted) {
      setError('The camera could not be used. Allow it in your phone’s settings.');
      return;
    }
    setPhase('camera');
  };

  const capture = async (): Promise<void> => {
    try {
      // `exif: false`: nothing about the device or place travels with the selfie.
      const picture = await camera.current?.takePictureAsync({ quality: 0.8, exif: false });
      if (picture === undefined) return;
      setPhoto(picture.uri);
      setPhase('preview');
    } catch {
      setError('The picture could not be taken.');
      setPhase('idle');
    }
  };

  const submit = async (): Promise<void> => {
    if (photo === null) return;
    setPhase('sending');
    setError(null);
    try {
      const owner = await myUserId();
      if (owner === null) throw new Error('No account.');
      const media = await uploadMedia({
        uri: photo,
        ownerType: 'verification',
        ownerId: owner,
      });
      await startPhotoVerification(media.id);
      setPhase('sent');
      setPhoto(null);
      onDone();
    } catch (caught) {
      setError(refusalOf(caught, 'Your selfie could not be uploaded.').message);
      setPhase('preview');
    }
  };

  return (
    <View style={{ gap: theme.space[3] }} testID="photo-verification">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Photo verification</Text>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        Take a selfie. A person compares it with the photos on your profile.
      </Text>
      {summary.requiredForDateMode && !summary.verified ? (
        <Notice tone="uv">Date Mode needs a photo verification where you are.</Notice>
      ) : null}
      <KindStatus summary={summary} />

      {phase === 'sent' ? (
        <Notice testID="selfie-submitted">Thank you — your selfie is being reviewed.</Notice>
      ) : null}
      {error === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {error}
        </Text>
      )}

      {!summary.canStart ? null : phase === 'camera' ? (
        <View style={{ gap: theme.space[2] }}>
          <CameraView
            ref={camera}
            facing="front"
            mode="picture"
            style={{ width: '100%', aspectRatio: 3 / 4, borderRadius: theme.radius.card }}
            testID="selfie-camera"
          />
          <Button onPress={() => void capture()} testID="selfie-capture">
            Take selfie
          </Button>
          <Button variant="ghost" onPress={() => setPhase('idle')}>
            Cancel
          </Button>
        </View>
      ) : phase === 'preview' || phase === 'sending' ? (
        <View style={{ gap: theme.space[2] }}>
          {photo === null ? null : (
            <Image
              source={{ uri: photo }}
              style={{ width: '100%', aspectRatio: 3 / 4, borderRadius: theme.radius.card }}
              accessibilityLabel="Your selfie"
            />
          )}
          <Button
            loading={phase === 'sending'}
            onPress={() => void submit()}
            testID="selfie-submit"
          >
            Submit selfie
          </Button>
          <Button variant="ghost" disabled={phase === 'sending'} onPress={() => void open()}>
            Take it again
          </Button>
        </View>
      ) : (
        <Button variant="uv" onPress={() => void open()} testID="selfie-open">
          Take a selfie
        </Button>
      )}
    </View>
  );
}

function IdSection({ summary, onDone }: { summary: MyVerification['id']; onDone: () => void }) {
  const theme = useTheme();
  const [document, setDocument] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const session = await startIdVerification(document as IdDocumentType);
      await WebBrowser.openBrowserAsync(session.url);
      onDone();
    } catch (caught) {
      setError(refusalOf(caught, 'ID verification could not be started.').message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[3] }} testID="id-verification">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>ID verification</Text>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        Verify a government ID with our verification partner.
      </Text>
      <KindStatus summary={summary} />
      {error === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {error}
        </Text>
      )}
      {!summary.canStart || summary.acceptedDocuments.length === 0 ? null : (
        <>
          <Select
            label="Document"
            placeholder="Choose…"
            options={summary.acceptedDocuments.map((type) => ({
              value: type,
              label: ID_DOCUMENT_COPY[type],
            }))}
            value={document}
            onChange={setDocument}
          />
          <Button disabled={document === ''} loading={busy} onPress={() => void start()}>
            Start ID verification
          </Button>
        </>
      )}
    </View>
  );
}
