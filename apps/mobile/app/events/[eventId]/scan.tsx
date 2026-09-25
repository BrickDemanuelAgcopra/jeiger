/**
 * `jeiger://events/:eventId/scan` — the Instant Match scanner (`EVT-10`;
 * P87f · TASK-087f, over P87c's API; ADR-108).
 *
 * ## The camera decides nothing
 *
 * `onBarcodeScanned` fires **repeatedly** for as long as a code is in frame, so
 * the screen arms itself once and disarms on the first candidate it accepts —
 * otherwise one QR held up for a second is a dozen `POST`s against a route
 * whose throttle bucket is 120 an hour, and the second of them is
 * `code_used` against the match the first one just made.
 *
 * What counts as a candidate is `looksLikeDatingCode`, the same regular
 * expression the service applies before it does any lookup: a camera pointed at
 * a supermarket barcode, a Wi-Fi QR or somebody's boarding pass costs a string
 * comparison rather than a request. A code the shape check passes but the
 * server does not know is the API's own 404, which is deliberately the same
 * answer as a forged one.
 *
 * ## A typed code is not a fallback, it is the other half
 *
 * Every screen that shows one of these draws the characters underneath the QR,
 * because a cracked lens, a dark room and a person who would rather read it out
 * are all ordinary. There is no `expo-clipboard` in this app, so this is a
 * field rather than a paste button — and the field is also what a Detox run
 * drives, since an emulator's camera cannot be shown a picture.
 *
 * ## Nothing is decided here
 *
 * Whether the window is open, whether both people are on the attendee list,
 * whether either is in Date Mode, whether the pair may be shown to each other
 * at all — every one of those is the API's, asked in the order
 * `instantMatchDecision` states and then `assertSwipeable`. This screen sends a
 * string and draws the answer.
 */

import { useCallback, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { router, useLocalSearchParams } from 'expo-router';
import { looksLikeDatingCode, type InstantMatchResult } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/dating/parts';
import { Screen, ScreenHeader } from '@/components/Screen';
import { scanDatingCode } from '@/lib/api/instant-match';
import { refusalOf } from '@/lib/api/refusal';

export default function InstantMatchScanScreen() {
  const theme = useTheme();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const id = String(eventId);

  const [permission, requestPermission] = useCameraPermissions();
  const [camera, setCamera] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<InstantMatchResult | null>(null);
  const [refusal, setRefusal] = useState<{ code: string; message: string } | null>(null);

  /*
   * Ref rather than state: `onBarcodeScanned` fires from the native side many
   * times a second, and a state update scheduled by the first frame has not
   * landed by the second. A ref is read and written synchronously, which is
   * what makes "accept exactly one" true.
   */
  const armed = useRef(true);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const present = useCallback(
    async (code: string): Promise<void> => {
      setBusy(true);
      setRefusal(null);
      try {
        setResult(await scanDatingCode(id, code));
        setCamera(false);
      } catch (caught) {
        const refused = refusalOf(caught, 'That code could not be used.');
        setRefusal({ code: refused.code, message: refused.message });
      } finally {
        setBusy(false);
      }
    },
    [id],
  );

  const scanned = useCallback(
    ({ data }: { data: string }): void => {
      if (!armed.current) return;
      // Not one of ours: stay armed and say nothing, because a scanner that
      // complained about every poster in the room would be unusable.
      if (!looksLikeDatingCode(data.trim())) return;
      armed.current = false;
      void present(data.trim());
    },
    [present],
  );

  const openCamera = useCallback(async (): Promise<void> => {
    setRefusal(null);
    const granted = permission?.granted === true || (await requestPermission()).granted;
    if (!granted) {
      setRefusal({
        code: 'camera',
        message: 'The camera could not be used. Allow it in your phone’s settings.',
      });
      return;
    }
    armed.current = true;
    setCamera(true);
  }, [permission, requestPermission]);

  const retry = useCallback((): void => {
    setRefusal(null);
    armed.current = true;
  }, []);

  return (
    <Screen insetBottom testID="instant-match-scan-screen">
      <ScreenHeader title="Scan a code" />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        {result === null ? (
          <Text style={caption}>
            Ask them to show their Instant Match code, then point your camera at it — or type the
            characters underneath it.
          </Text>
        ) : (
          <View style={{ gap: theme.space[3] }} testID="instant-match-result">
            <Notice tone="uv">
              {result.created
                ? 'It’s a match. You can message each other now.'
                : 'You are already matched — this is the same match.'}
            </Notice>
            {result.match.conversationId === null ? (
              <Button
                onPress={() => router.push('/dating/matches')}
                testID="instant-match-see-matches"
              >
                See your matches
              </Button>
            ) : (
              <Button
                onPress={() =>
                  router.push(
                    `/messages/${encodeURIComponent(String(result.match.conversationId))}`,
                  )
                }
                testID="instant-match-open-chat"
              >
                Open the chat
              </Button>
            )}
          </View>
        )}

        {result !== null ? null : camera ? (
          <View style={{ gap: theme.space[2] }}>
            <CameraView
              facing="back"
              // Only QR: anything else in frame is somebody's shopping.
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={busy ? undefined : scanned}
              style={{ width: '100%', aspectRatio: 3 / 4, borderRadius: theme.radius.card }}
              testID="instant-match-camera"
            />
            <Button variant="ghost" onPress={() => setCamera(false)} testID="instant-match-close">
              Close the camera
            </Button>
          </View>
        ) : (
          <Button variant="uv" onPress={() => void openCamera()} testID="instant-match-open-camera">
            Open the camera
          </Button>
        )}

        {result !== null ? null : (
          <View style={{ gap: theme.space[2] }}>
            <Input
              label="Or type their code"
              value={typed}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setTyped}
              testID="instant-match-typed"
            />
            <Button
              variant="secondary"
              loading={busy}
              disabled={typed.trim().length === 0}
              onPress={() => void present(typed.trim())}
              testID="instant-match-submit"
            >
              Use this code
            </Button>
          </View>
        )}

        {refusal === null ? null : refusal.code === 'mode' ? (
          <Notice
            tone="uv"
            testID="instant-match-mode-off"
            action={
              <Button size="sm" variant="uv" onPress={() => router.push('/settings')}>
                Go to settings
              </Button>
            }
          >
            Turn on Date Mode to use Instant Match here.
          </Notice>
        ) : (
          <Notice
            tone="warning"
            testID="instant-match-refused"
            action={
              <Button size="sm" variant="ghost" onPress={retry} testID="instant-match-retry">
                Try another code
              </Button>
            }
          >
            {refusal.message}
          </Notice>
        )}
      </ScrollView>
    </Screen>
  );
}
