/**
 * The composer's extras — GIF, Question Game, voice note (P71 · `SOC-2`; P73
 * on the phone, the twin of the web's `composer-extras.tsx`).
 *
 * Each is offered only where its flag resolves on for this viewer
 * (`chat_gifs`, `question_game`, `voice_notes` — the caller reads them with
 * `myFlagsOf`), and each ends in the **one** send path the text composer uses,
 * as ids and keys: `{ type: 'gif', gifId }`, `{ type: 'question', key }` or
 * `{ type: 'question', text }`, `{ type: 'voice', mediaId }`. The server
 * re-resolves every one of them; nothing a sender picks travels as a URL.
 *
 * ## The voice note
 *
 * `expo-audio`'s `HIGH_QUALITY` preset writes **AAC in an MPEG-4 container
 * (`.m4a`)** on both platforms — the format P71's audio allow-list names. The
 * file is uploaded as conversation media with `purpose: 'voice'` (the API
 * checks the bytes against the audio list and transcodes), then sent by id.
 * The microphone permission is asked when the person presses Record, never
 * before.
 */

import { useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import type { Gif, SendMessageExtra } from '@jeiger/contracts';
import { Button, Icon, Input, Sheet, useTheme } from '@jeiger/ui-native';

import { questions, searchGifs } from '@/lib/api/chat-extras';
import { refusalOf } from '@/lib/api/dating';
import { uploadMedia } from '@/lib/api/media';

export interface ExtrasOffered {
  readonly gifs: boolean;
  readonly questions: boolean;
  readonly voice: boolean;
}

export function ComposerExtras({
  conversationId,
  offered,
  disabled,
  onSend,
}: {
  conversationId: string;
  offered: ExtrasOffered;
  disabled: boolean;
  /** The screen's one send path. Resolves once the message is stored or refused. */
  onSend: (extra: SendMessageExtra) => Promise<void>;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState<'gif' | 'question' | null>(null);

  if (!offered.gifs && !offered.questions && !offered.voice) return null;

  return (
    <View
      style={{ flexDirection: 'row', gap: theme.space[2], paddingHorizontal: theme.space[4] }}
      testID="composer-extras"
    >
      {offered.gifs ? (
        <Button size="sm" variant="ghost" disabled={disabled} onPress={() => setOpen('gif')}>
          GIF
        </Button>
      ) : null}
      {offered.questions ? (
        <Button size="sm" variant="ghost" disabled={disabled} onPress={() => setOpen('question')}>
          Question Game
        </Button>
      ) : null}
      {offered.voice ? (
        <VoiceRecorder conversationId={conversationId} disabled={disabled} onSend={onSend} />
      ) : null}

      <GifSheet
        open={open === 'gif'}
        onClose={() => setOpen(null)}
        onPick={async (gif) => {
          setOpen(null);
          await onSend({ type: 'gif', gifId: gif.id });
        }}
      />
      <QuestionSheet
        open={open === 'question'}
        onClose={() => setOpen(null)}
        onAsk={async (extra) => {
          setOpen(null);
          await onSend(extra);
        }}
      />
    </View>
  );
}

function GifSheet({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (gif: Gif) => Promise<void>;
}) {
  const theme = useTheme();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<readonly Gif[]>([]);
  const [error, setError] = useState<string | null>(null);

  const search = async (): Promise<void> => {
    setError(null);
    try {
      setItems(await searchGifs(q.trim()));
    } catch (caught) {
      setError(refusalOf(caught, 'GIFs could not be loaded.').message);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Search GIFs" testID="gif-sheet">
      <View style={{ gap: theme.space[2] }}>
        <Input
          value={q}
          onChangeText={setQ}
          placeholder="Search GIFs"
          accessibilityLabel="Search GIFs"
          returnKeyType="search"
          onSubmitEditing={() => void search()}
        />
        <Button size="sm" disabled={q.trim() === ''} onPress={() => void search()}>
          Search
        </Button>
        {error === null ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{error}</Text>
        )}
        <FlatList
          data={items}
          horizontal
          keyExtractor={(gif) => gif.id}
          contentContainerStyle={{ gap: theme.space[2] }}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Send GIF: ${item.title === '' ? 'GIF' : item.title}`}
              onPress={() => void onPick(item)}
            >
              <Image
                source={{ uri: item.stillUrl ?? item.url }}
                style={{
                  width: theme.space[24],
                  height: theme.space[24],
                  borderRadius: theme.radius.sm,
                }}
              />
            </Pressable>
          )}
        />
        {items.length === 0 ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            Powered by GIPHY
          </Text>
        )}
      </View>
    </Sheet>
  );
}

function QuestionSheet({
  open,
  onClose,
  onAsk,
}: {
  open: boolean;
  onClose: () => void;
  onAsk: (extra: SendMessageExtra) => Promise<void>;
}) {
  const theme = useTheme();
  const [list, setList] = useState<readonly { key: string; text: string }[] | null>(null);
  const [own, setOwn] = useState('');

  const load = async (): Promise<void> => {
    try {
      setList(await questions());
    } catch {
      setList([]);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Question Game" testID="question-sheet">
      <View style={{ gap: theme.space[2] }}>
        {list === null ? (
          <Button size="sm" variant="outline" onPress={() => void load()}>
            Show questions
          </Button>
        ) : list.length === 0 ? (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            No questions yet — ask your own.
          </Text>
        ) : (
          list.map((question) => (
            <Button
              key={question.key}
              size="sm"
              variant="secondary"
              onPress={() => void onAsk({ type: 'question', key: question.key })}
            >
              {question.text}
            </Button>
          ))
        )}
        <Input label="Ask your own question" value={own} onChangeText={setOwn} maxLength={2000} />
        <Button
          size="sm"
          disabled={own.trim() === ''}
          onPress={() => {
            const text = own.trim();
            setOwn('');
            void onAsk({ type: 'question', text });
          }}
        >
          Ask
        </Button>
      </View>
    </Sheet>
  );
}

function VoiceRecorder({
  conversationId,
  disabled,
  onSend,
}: {
  conversationId: string;
  disabled: boolean;
  onSend: (extra: SendMessageExtra) => Promise<void>;
}) {
  const theme = useTheme();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [phase, setPhase] = useState<'idle' | 'recording' | 'sending'>('idle');
  const [error, setError] = useState<string | null>(null);

  const start = async (): Promise<void> => {
    setError(null);
    const { granted } = await requestRecordingPermissionsAsync();
    if (!granted) {
      setError('The microphone could not be used.');
      return;
    }
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    setPhase('recording');
  };

  const stopAndSend = async (): Promise<void> => {
    setPhase('sending');
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false });
      const uri = recorder.uri;
      if (uri === null) throw new Error('No recording.');
      const media = await uploadMedia({
        uri,
        name: 'voice.m4a',
        type: 'audio/mp4',
        ownerType: 'conversation',
        ownerId: conversationId,
        purpose: 'voice',
      });
      await onSend({ type: 'voice', mediaId: media.id });
    } catch (caught) {
      setError(refusalOf(caught, 'The voice note could not be uploaded.').message);
    } finally {
      setPhase('idle');
    }
  };

  return (
    <View style={{ gap: theme.space[1] }}>
      {phase === 'recording' ? (
        <Button
          size="sm"
          variant="danger"
          iconLeft={<Icon name="send" />}
          onPress={() => void stopAndSend()}
          accessibilityLabel="Stop and send"
        >
          Recording…
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || phase === 'sending'}
          loading={phase === 'sending'}
          onPress={() => void start()}
        >
          Voice note
        </Button>
      )}
      {error === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {error}
        </Text>
      )}
    </View>
  );
}
