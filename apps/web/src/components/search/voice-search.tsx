'use client';

/**
 * Say a search out loud (`SRCH-2`, feature map §5 row 3 · P83d).
 *
 * ## Nothing is recorded until somebody presses the button
 *
 * `getUserMedia` is called on the press, not on mount, so the microphone
 * permission prompt appears when a reader asked for it rather than when they
 * happened to load a search page — and the tracks are stopped the moment the
 * recording ends, so the browser's "recording" indicator goes out.
 *
 * ## The transcript is not searched; the **interpretation** is
 *
 * `POST /search/voice` answers the transcript *and* what the phrase was
 * understood as, because the API parses it in the same call. Navigating to
 * `?q=<transcript>&nl=true` would throw that away and pay for a second model
 * call on every voice search, so this writes the interpretation into the URL
 * explicitly instead: the reader lands on an ordinary search whose filters are
 * visible in the address bar and removable with the ordinary chips.
 *
 * ## A refusal is a sentence, and there are four of them
 *
 * Voice is the one AI call on the search path that refuses rather than
 * degrading (PRD §12 q567): a recording with no transcript has nothing to
 * search. `off` and `unavailable` are 503, `too_large` is 413, an unrecognised
 * format is 415 — and the API's own message is rendered, because "that
 * recording is too long" is advice a reader can act on and a generic failure
 * is not.
 *
 * ## It is hidden for a signed-out reader, not disabled
 *
 * The route needs a session for a reason that is money rather than privacy
 * (q570), and a disabled microphone with no explanation is worse than no
 * microphone — the search box beside it works signed out, which is `SRCH-1`.
 */

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Icon, cn } from '@jeiger/ui';
import { VoiceSearchResultSchema } from '@jeiger/contracts';

import { CSRF_HEADER } from '@/lib/csrf-field';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { pinInterpretation } from '@/lib/search-params';

/** Long enough for a sentence; the API's own `search.voice.maxBytes` is the real bound. */
const MAX_SECONDS = 15;

type State = 'idle' | 'recording' | 'sending';

export function VoiceSearch(): React.JSX.Element {
  const t = useTranslations('search.voice');
  const router = useRouter();

  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState<string>('');
  const recorder = useRef<MediaRecorder | null>(null);

  const send = useCallback(
    async (blob: Blob) => {
      setState('sending');

      const form = new FormData();
      form.set('audio', blob, 'recording.webm');

      try {
        const response = await fetch('/api/search/voice', {
          method: 'POST',
          body: form,
          headers: { [CSRF_HEADER]: readCsrfCookie() ?? '' },
        });
        const payload: unknown = await response.json();

        if (!response.ok) {
          setError(messageOf(payload) ?? t('failed'));
          setState('idle');
          return;
        }

        const parsed = VoiceSearchResultSchema.safeParse(payload);
        if (!parsed.success || parsed.data.text.trim().length === 0) {
          // Silence transcribes to an empty string, which is not a failure of
          // anything — it just has nothing to search for.
          setError(t('heardNothing'));
          setState('idle');
          return;
        }

        const params = new URLSearchParams({ q: parsed.data.text.trim() });
        const next =
          parsed.data.interpretation === null
            ? params
            : pinInterpretation(params, parsed.data.interpretation);

        setState('idle');
        router.push(`/search?${next.toString()}`);
      } catch {
        setError(t('failed'));
        setState('idle');
      }
    },
    [router, t],
  );

  const start = useCallback(async () => {
    setError('');

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      // Refused, or no microphone. Either way there is nothing to record and
      // the browser has already said so in its own words.
      setError(t('noMicrophone'));
      return;
    }

    const chunks: Blob[] = [];
    const media = new MediaRecorder(stream);
    recorder.current = media;

    media.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    media.addEventListener('stop', () => {
      // Stopped here rather than on unmount: the indicator light staying on
      // after a search is the thing people notice and distrust.
      for (const track of stream.getTracks()) track.stop();
      recorder.current = null;
      void send(new Blob(chunks, { type: media.mimeType }));
    });

    media.start();
    setState('recording');
    globalThis.setTimeout(() => {
      if (media.state === 'recording') media.stop();
    }, MAX_SECONDS * 1_000);
  }, [send, t]);

  const stop = useCallback(() => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={state === 'recording' ? stop : () => void start()}
        disabled={state === 'sending'}
        aria-pressed={state === 'recording'}
        aria-label={t(state === 'recording' ? 'stop' : 'start')}
        data-testid="voice-search"
        className={cn(
          'rounded-full border border-border px-3',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          state === 'recording' && 'bg-danger-soft',
          state === 'sending' && 'opacity-60',
        )}
      >
        <Icon name={state === 'sending' ? 'loader-circle' : 'mic'} className="size-4" />
      </button>

      {/* Polite: the reader pressed a button and is waiting on it, but a
          microphone refusal should not interrupt whatever they are typing. */}
      <output className={cn('w-full text-xs', error === '' ? 'sr-only' : 'text-foreground-muted')}>
        {error === '' ? t(`status.${state}`) : error}
      </output>
    </>
  );
}

/** The shared envelope's message, when the answer carried one. */
function messageOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const message = (payload as { message?: unknown }).message;
  return typeof message === 'string' && message.length > 0 ? message : undefined;
}
