'use client';

/**
 * The composer's extras (P72 · `SOC-2`, over P71's routes): a GIF search, the
 * Question Game and a voice recorder. Each ends in one `SendMessageExtra` — ids
 * and keys only — handed to the thread, which sends it through the same Server
 * Action, the same first-move gate and the same Review Before You Send as a
 * typed message.
 *
 * Each is offered only when its flag resolves on for this person
 * (`chat_gifs`, `question_game`, `voice_notes`), read server-side per request.
 */

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { GifSearchResultSchema, type Gif, type SendMessageExtra } from '@jeiger/contracts';
import { z } from 'zod';

import { uploadMedia } from '@/lib/client/upload-media';
import { useReducedMotion } from '@/lib/client/use-reduced-motion';

export interface ExtrasEnabled {
  readonly gifs: boolean;
  readonly questions: boolean;
  readonly voice: boolean;
}

export function ComposerExtras({
  enabled,
  conversationId,
  disabled,
  onSend,
}: {
  readonly enabled: ExtrasEnabled;
  readonly conversationId: string;
  readonly disabled: boolean;
  readonly onSend: (extra: SendMessageExtra) => void;
}): React.JSX.Element | null {
  const t = useTranslations('messages.extras');
  if (!enabled.gifs && !enabled.questions && !enabled.voice) return null;

  return (
    <div className="flex flex-col gap-2">
      {enabled.gifs ? (
        <details className="rounded-md border border-border p-2">
          <summary className="cursor-pointer text-sm">{t('gif')}</summary>
          <GifPicker disabled={disabled} onPick={(gif) => onSend({ type: 'gif', gifId: gif.id })} />
        </details>
      ) : null}
      {enabled.questions ? (
        <details className="rounded-md border border-border p-2">
          <summary className="cursor-pointer text-sm">{t('question')}</summary>
          <QuestionPicker disabled={disabled} onAsk={onSend} />
        </details>
      ) : null}
      {enabled.voice ? (
        <details className="rounded-md border border-border p-2">
          <summary className="cursor-pointer text-sm">{t('voice')}</summary>
          <VoiceRecorder
            conversationId={conversationId}
            disabled={disabled}
            onRecorded={(mediaId) => onSend({ type: 'voice', mediaId })}
          />
        </details>
      ) : null}
    </div>
  );
}

function GifPicker({
  disabled,
  onPick,
}: {
  readonly disabled: boolean;
  readonly onPick: (gif: Gif) => void;
}): React.JSX.Element {
  const t = useTranslations('messages.extras');
  const reduced = useReducedMotion();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<readonly Gif[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [searching, setSearching] = useState(false);

  const search = async (): Promise<void> => {
    const q = query.trim();
    if (q.length === 0) return;
    setSearching(true);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/chat-extras/gifs?${new URLSearchParams({ q }).toString()}`,
      );
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = z.looseObject({ message: z.string() }).safeParse(payload);
        setError(message.success ? message.data.message : t('gifFailed'));
        setItems([]);
        return;
      }
      setItems(GifSearchResultSchema.parse(payload).items);
    } catch {
      setError(t('gifFailed'));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex gap-2">
        <label className="sr-only" htmlFor="gif-query">
          {t('gifSearch')}
        </label>
        <input
          id="gif-query"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void search();
            }
          }}
          placeholder={t('gifSearch')}
          className="flex-1 rounded-input border border-border bg-surface-sunken px-2 py-1 text-sm"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => void search()}
          disabled={searching}
        >
          {t('search')}
        </Button>
      </div>
      {error === undefined ? null : (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      {items.length === 0 ? null : (
        <ul className="grid grid-cols-3 gap-2" aria-label={t('gifResults')}>
          {items.map((gif) => (
            <li key={gif.id}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onPick(gif)}
                aria-label={t('sendGif', { title: gif.title.length > 0 ? gif.title : t('gifAlt') })}
                className="block w-full"
              >
                <img
                  src={reduced && gif.stillUrl !== null ? gif.stillUrl : gif.url}
                  alt=""
                  className="aspect-square w-full rounded object-cover"
                  loading="lazy"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="type-caption text-foreground-subtle">{t('poweredByGiphy')}</p>
    </div>
  );
}

const QuestionListSchema = z.object({
  items: z.array(z.object({ key: z.string(), text: z.string() })),
});

function QuestionPicker({
  disabled,
  onAsk,
}: {
  readonly disabled: boolean;
  readonly onAsk: (extra: SendMessageExtra) => void;
}): React.JSX.Element {
  const t = useTranslations('messages.extras');
  const [items, setItems] = useState<readonly { key: string; text: string }[] | null>(null);
  const [own, setOwn] = useState('');

  const load = async (): Promise<void> => {
    try {
      const response = await fetch('/api/chat-extras/questions');
      setItems(response.ok ? QuestionListSchema.parse(await response.json()).items : []);
    } catch {
      setItems([]);
    }
  };

  return (
    <div className="mt-2 flex flex-col gap-2">
      {items === null ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => void load()}
          className="self-start"
        >
          {t('showQuestions')}
        </Button>
      ) : items.length === 0 ? (
        <p className="type-caption text-foreground-subtle">{t('noQuestions')}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.key}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => onAsk({ type: 'question', key: item.key })}
              >
                {item.text}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const text = own.trim();
          if (text.length === 0) return;
          onAsk({ type: 'question', text });
          setOwn('');
        }}
      >
        <label className="sr-only" htmlFor="own-question">
          {t('ownQuestion')}
        </label>
        <input
          id="own-question"
          value={own}
          onChange={(event) => setOwn(event.target.value)}
          placeholder={t('ownQuestion')}
          maxLength={2000}
          className="flex-1 rounded-input border border-border bg-surface-sunken px-2 py-1 text-sm"
        />
        <Button type="submit" size="sm" disabled={disabled}>
          {t('ask')}
        </Button>
      </form>
    </div>
  );
}

/**
 * Record with `MediaRecorder` (the browser's own container — WebM or MP4, which
 * P71's `voice` purpose admits even though they sniff as video), upload as
 * `purpose: 'voice'` media owned by the conversation, then send the id. The
 * two-minute ceiling is `media.max_voice_note_seconds` on the server; nothing
 * here restates it.
 */
function VoiceRecorder({
  conversationId,
  disabled,
  onRecorded,
}: {
  readonly conversationId: string;
  readonly disabled: boolean;
  readonly onRecorded: (mediaId: string) => void;
}): React.JSX.Element {
  const t = useTranslations('messages.extras');
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const [state, setState] = useState<'idle' | 'recording' | 'uploading'>('idle');
  const [error, setError] = useState<string | undefined>(undefined);
  const supported = typeof window !== 'undefined' && 'MediaRecorder' in window;

  const start = async (): Promise<void> => {
    setError(undefined);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const next = new MediaRecorder(stream);
      chunks.current = [];
      next.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.current.push(event.data);
      };
      next.onstop = () => {
        for (const track of stream.getTracks()) track.stop();
        void upload(new Blob(chunks.current, { type: next.mimeType }));
      };
      recorder.current = next;
      next.start();
      setState('recording');
    } catch {
      setError(t('micDenied'));
    }
  };

  const upload = async (blob: Blob): Promise<void> => {
    setState('uploading');
    const extension = blob.type.includes('mp4') ? 'm4a' : 'webm';
    const uploaded = await uploadMedia({
      file: blob,
      fileName: `voice-note.${extension}`,
      ownerType: 'conversation',
      ownerId: conversationId,
      purpose: 'voice',
    });
    setState('idle');
    if (uploaded.ok) onRecorded(uploaded.id);
    else setError(uploaded.message ?? t('voiceUploadFailed'));
  };

  if (!supported) return <p className="mt-2 type-caption">{t('voiceUnsupported')}</p>;

  return (
    <div className="mt-2 flex flex-col gap-2">
      {state === 'recording' ? (
        <Button
          type="button"
          size="sm"
          variant="danger"
          onClick={() => recorder.current?.stop()}
          className="self-start"
        >
          {t('stopAndSend')}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => void start()}
          disabled={disabled || state === 'uploading'}
          className="self-start"
        >
          {state === 'uploading' ? t('uploading') : t('record')}
        </Button>
      )}
      {state === 'recording' ? <p className="type-caption">{t('recording')}</p> : null}
      {error === undefined ? null : (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
