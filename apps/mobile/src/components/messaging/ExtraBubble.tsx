/**
 * A message's structured half, drawn (P71 · `SOC-2`; P73 on the phone, the
 * twin of the web's `extra-bubble.tsx`).
 *
 * The payload is what the **server** built from ids and keys, so nothing here
 * trusts a sender: a GIF is the provider's https URL the API resolved, a voice
 * note is a media id whose audio only a participant can fetch, a question is
 * text frozen at send time, a verification request is written by the platform.
 *
 * - **GIF** — the animation, or its still frame under reduced motion, with the
 *   provider's attribution.
 * - **Voice** — fetched on demand (`GET /media/:id` answers a short-lived
 *   signed URL for a private owner type), played with `expo-audio`. "Still
 *   processing" while the transcode has no audio variant yet.
 * - **Question Game** — a labelled card.
 * - **Verification request** — the asker sees that they asked; the person
 *   asked gets "Verify now", to their own verification screen.
 */

import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { Image } from 'expo-image';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { VERIFICATION_DEEP_LINK, type MessagePayload } from '@jeiger/contracts';
import { Button, Icon, useReducedMotion, useTheme } from '@jeiger/ui-native';

import { mediaItem } from '@/lib/api/media';

export function ExtraBubble({ payload, mine }: { payload: MessagePayload; mine: boolean }) {
  const theme = useTheme();
  const reducedMotion = useReducedMotion();

  switch (payload.type) {
    case 'gif': {
      const still = reducedMotion && payload.gif.stillUrl !== null;
      return (
        <View style={{ gap: theme.space[1] }} testID="gif-bubble">
          <Image
            source={{ uri: still ? (payload.gif.stillUrl ?? payload.gif.url) : payload.gif.url }}
            style={{
              width: theme.space[24] * 2,
              aspectRatio: payload.gif.width / payload.gif.height,
              borderRadius: theme.radius.sm,
            }}
            accessibilityLabel={payload.gif.title === '' ? 'GIF' : payload.gif.title}
          />
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            Powered by GIPHY
          </Text>
        </View>
      );
    }
    case 'voice':
      return <VoiceNote mediaId={payload.mediaId} />;
    case 'question':
      return (
        <View style={{ gap: theme.space[1] }} testID="question-bubble">
          <Text style={{ ...theme.type.label, color: theme.colors.uv }}>Question Game</Text>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {payload.text}
          </Text>
        </View>
      );
    case 'verification_request':
      return (
        <View style={{ gap: theme.space[1] }} testID="verification-request">
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {mine
              ? 'You asked your match to verify their profile.'
              : 'Your match asked you to verify your profile.'}
          </Text>
          {mine ? null : (
            <Button
              size="sm"
              variant="uv"
              onPress={() => router.push(VERIFICATION_DEEP_LINK as Href)}
            >
              Verify now
            </Button>
          )}
        </View>
      );
  }
}

type VoiceState = 'idle' | 'loading' | 'playing' | 'processing' | 'failed';

function VoiceNote({ mediaId }: { mediaId: string }) {
  const theme = useTheme();
  const [state, setState] = useState<VoiceState>('idle');
  const player = useRef<AudioPlayer | null>(null);

  // A player holds a native resource; release it with the bubble.
  useEffect(
    () => () => {
      player.current?.remove();
      player.current = null;
    },
    [],
  );

  const play = async (): Promise<void> => {
    setState('loading');
    try {
      const media = await mediaItem(mediaId);
      const audio = media.variants.audio;
      const url = audio?.signedUrl ?? audio?.url;
      if (url === undefined) {
        setState('processing');
        return;
      }
      player.current?.remove();
      player.current = createAudioPlayer({ uri: url });
      player.current.play();
      setState('playing');
    } catch {
      setState('failed');
    }
  };

  return (
    <View style={{ gap: theme.space[1] }} testID="voice-bubble">
      <Button
        size="sm"
        variant="secondary"
        iconLeft={<Icon name="volume-2" />}
        loading={state === 'loading'}
        onPress={() => void play()}
        accessibilityLabel="Play voice note"
      >
        {state === 'failed' || state === 'processing' ? 'Try again' : 'Play voice note'}
      </Button>
      {state === 'processing' ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          Still processing — try again in a moment.
        </Text>
      ) : null}
      {state === 'failed' ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          This voice note cannot be played.
        </Text>
      ) : null}
    </View>
  );
}
