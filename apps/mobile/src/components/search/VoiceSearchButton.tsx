/**
 * Say a search out loud (`SRCH-2`, feature map §5 row 3; TASK-094g — the twin
 * of the web's `voice-search.tsx`).
 *
 * ## Nothing is recorded until somebody presses it
 *
 * The microphone permission is asked on the press, never when the tab opens,
 * and recording stops on the second press or after {@link MAX_SECONDS} —
 * whichever is first. `expo-audio`'s `HIGH_QUALITY` preset writes AAC in an
 * MPEG-4 container, which `upload.allowed_audio_mime_types` names; the API
 * decides by the bytes, never by a name or type this phone supplies.
 *
 * ## Nothing is kept, here or there
 *
 * The API transcribes and discards; this deletes the recorder's file the
 * moment the request is over, whatever it answered — a recording of somebody's
 * voice in the app's cache is the last thing that should outlive the search.
 *
 * ## A refusal is a sentence
 *
 * Voice refuses rather than degrading (q567): 503 when it is off or no speech
 * provider is configured, 413 too long, 415 not audio. `voiceRefusalSentence`
 * words them — by status for a 5xx, which carries no message of its own (q680).
 */

import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import { File } from 'expo-file-system';
import type { VoiceSearchResult } from '@jeiger/contracts';
import { Button, Icon, useTheme } from '@jeiger/ui-native';

import { ApiError } from '@/lib/api/client';
import { voiceSearch } from '@/lib/api/discovery';
import { VOICE_COPY, voiceRefusalSentence } from '@/lib/qa-copy';

/** Long enough for a sentence; `search.voice.maxBytes` is the API's real bound. */
export const MAX_SECONDS = 15;

type Phase = 'idle' | 'recording' | 'sending';

/** Remove the recorder's file. Best-effort: a cache file that will not delete is not an error. */
function discard(uri: string | null): void {
  if (uri === null) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // The OS clears the cache directory on its own schedule.
  }
}

export function VoiceSearchButton({
  onResult,
}: {
  /** A transcript that is not empty, with what it was understood as. */
  onResult: (result: VoiceSearchResult) => void;
}) {
  const theme = useTheme();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopping = useRef(false);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const stop = async (): Promise<void> => {
    // The timer and a press can both arrive; the first one sends.
    if (stopping.current) return;
    stopping.current = true;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setPhase('sending');

    let uri: string | null = null;
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false });
      uri = recorder.uri;
      if (uri === null) throw new Error('No recording.');

      const result = await voiceSearch(uri);
      if (result.text.trim().length === 0) setMessage(VOICE_COPY.heardNothing);
      else onResult(result);
    } catch (caught) {
      setMessage(
        caught instanceof ApiError
          ? voiceRefusalSentence(caught.status, caught.message)
          : VOICE_COPY.failed,
      );
    } finally {
      discard(uri);
      stopping.current = false;
      setPhase('idle');
    }
  };

  const start = async (): Promise<void> => {
    setMessage(null);
    try {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) {
        setMessage(VOICE_COPY.noMicrophone);
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
    } catch {
      setMessage(VOICE_COPY.noMicrophone);
      return;
    }
    setPhase('recording');
    timer.current = setTimeout(() => void stop(), MAX_SECONDS * 1_000);
  };

  const status =
    message ??
    (phase === 'recording'
      ? VOICE_COPY.recording
      : phase === 'sending'
        ? VOICE_COPY.sending
        : null);

  return (
    <View style={{ gap: theme.space[1] }}>
      <Button
        variant={phase === 'recording' ? 'danger' : 'secondary'}
        iconLeft={<Icon name="mic" />}
        loading={phase === 'sending'}
        disabled={phase === 'sending'}
        onPress={() => void (phase === 'recording' ? stop() : start())}
        accessibilityLabel={phase === 'recording' ? VOICE_COPY.stop : VOICE_COPY.start}
        testID="voice-search"
      >
        {phase === 'recording' ? 'Stop' : 'Voice'}
      </Button>
      {status === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          testID="voice-search-status"
          style={{
            ...theme.type.caption,
            color: message === null ? theme.colors.foregroundMuted : theme.colors.foreground,
          }}
        >
          {status}
        </Text>
      )}
    </View>
  );
}
