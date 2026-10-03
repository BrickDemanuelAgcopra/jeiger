'use client';

/**
 * The call's Jitsi Meet room, embedded through the deployment's IFrame API
 * (`SOC-3`; ADR-156; TASK-104b).
 *
 * ## Why the IFrame API and not a bare `<iframe src={session.url}>`
 *
 * Both open the same room with the same token. The API adds what JEIGER needs
 * to keep the call honest: `videoConferenceJoined` (the setup time a quality
 * report carries), `p2pStatusChanged` (whether the meeting stayed on the
 * videobridge, which `calls.relay_only` promises), `readyToClose` (the person
 * hung up from Jitsi's own toolbar, so the call must end in JEIGER too),
 * `participantLeft` and `errorOccurred`. Every name and payload is the
 * handbook's (jitsi.github.io/handbook, IFrame API and its events, read
 * 2026-10-03); the API ships no TypeScript, so the few members used are
 * declared here and nothing else is touched.
 *
 * ## Loaded from the deployment, on demand
 *
 * `https://<domain>/external_api.js` is the deployment's own script, so it
 * always matches the Prosody and Jicofo it talks to. It is fetched only once a
 * call is answered — never on a page that merely could call — and once per
 * domain per page. The CSP admits it through `'strict-dynamic'` (a nonced
 * bundle inserts it); `frame-src` and `Permissions-Policy` must name the
 * deployment's origin (`CALLS_JITSI_ORIGIN`, `lib/security/csp.ts`), or the
 * frame is refused or joins with neither camera nor microphone.
 *
 * ## The configuration the session asked for, repeated
 *
 * `p2p.enabled` from the session (false while relay-only holds) and the
 * camera off for a voice call — the same keys `jitsiRoomUrl` puts in a URL —
 * plus no pre-join screen (the call was answered in JEIGER), no invite
 * functions (a call is between two people) and no deep-link hand-off to the
 * Jitsi app on a phone's browser — `jitsiConfigOverwrite`, which the phone's
 * room builds the same frame with (TASK-104d). Like the URL's fragment this is
 * advice to the client; the deployment's `config.js` is what enforces P2P off
 * (ADR-156 §3).
 *
 * ## Leaving is unmounting
 *
 * When the call ends in JEIGER — either party, the ring, the cap, a report —
 * `CallProvider` stops rendering this, and the cleanup hangs up and disposes
 * the frame. That is how both clients leave the room at the cap (q1063).
 */

import { useEffect, useRef } from 'react';
import { jitsiConfigOverwrite, type JitsiSession } from '@jeiger/contracts';

/** The members of `JitsiMeetExternalAPI` this file uses. */
interface JitsiExternalApi {
  addListener(event: string, listener: (payload: unknown) => void): void;
  executeCommand(command: string, ...args: unknown[]): void;
  dispose(): void;
}

type JitsiConstructor = new (domain: string, options: Record<string, unknown>) => JitsiExternalApi;

declare global {
  interface Window {
    JitsiMeetExternalAPI?: JitsiConstructor;
  }
}

const loading = new Map<string, Promise<JitsiConstructor>>();

/** Load the deployment's `external_api.js` once per domain; a failure may be retried. */
export function loadJitsiApi(domain: string): Promise<JitsiConstructor> {
  const existing = loading.get(domain);
  if (existing !== undefined) return existing;

  const promise = new Promise<JitsiConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://${domain}/external_api.js`;
    script.async = true;
    script.addEventListener('load', () => {
      const api = window.JitsiMeetExternalAPI;
      if (api === undefined) reject(new Error('The call service did not load.'));
      else resolve(api);
    });
    script.addEventListener('error', () => {
      reject(new Error('The call service could not be reached.'));
    });
    document.head.append(script);
  });
  promise.catch(() => {
    loading.delete(domain);
  });
  loading.set(domain, promise);
  return promise;
}

export interface JitsiRoomProps {
  readonly session: JitsiSession;
  /** The person's language for Jitsi's own controls. */
  readonly lang: string;
  /** Accessible name of the frame. */
  readonly title: string;
  readonly onJoined: (atMs: number) => void;
  readonly onPeerToPeer: (on: boolean) => void;
  readonly onCounterpartLeft: () => void;
  /** The person hung up from Jitsi's own toolbar. */
  readonly onLeft: () => void;
  /** The room could not be loaded or joined, or dropped for good. */
  readonly onFailed: () => void;
}

const isFatal = (payload: unknown): boolean =>
  typeof payload === 'object' &&
  payload !== null &&
  'isFatal' in payload &&
  (payload as { isFatal: unknown }).isFatal === true;

export function JitsiRoom({
  session,
  lang,
  title,
  ...handlers
}: JitsiRoomProps): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null);
  // Read through a ref, so a parent's inline callbacks (or a new title) cannot
  // re-join the room: only the session's own fields do.
  const latest = useRef({ ...handlers, title, lang });
  useEffect(() => {
    latest.current = { ...handlers, title, lang };
  });

  const { domain, roomName, jwt, p2p, startAudioOnly } = session;

  useEffect(() => {
    const parent = container.current;
    if (parent === null) return;
    let api: JitsiExternalApi | null = null;
    let disposed = false;

    const join = async (): Promise<void> => {
      let JitsiMeetExternalAPI: JitsiConstructor;
      try {
        JitsiMeetExternalAPI = await loadJitsiApi(domain);
      } catch {
        if (!disposed) latest.current.onFailed();
        return;
      }
      if (disposed) return;
      {
        api = new JitsiMeetExternalAPI(domain, {
          roomName,
          jwt,
          parentNode: parent,
          width: '100%',
          height: '100%',
          lang: latest.current.lang,
          configOverwrite: jitsiConfigOverwrite({ p2p, startAudioOnly }),
        });
        const frame = parent.querySelector('iframe');
        frame?.setAttribute('title', latest.current.title);

        api.addListener('videoConferenceJoined', () => {
          latest.current.onJoined(Date.now());
        });
        api.addListener('p2pStatusChanged', (payload) => {
          const on =
            typeof payload === 'object' &&
            payload !== null &&
            (payload as { isP2p?: unknown }).isP2p === true;
          latest.current.onPeerToPeer(on);
        });
        api.addListener('participantLeft', () => {
          latest.current.onCounterpartLeft();
        });
        api.addListener('readyToClose', () => {
          latest.current.onLeft();
        });
        api.addListener('errorOccurred', (payload) => {
          if (isFatal(payload)) latest.current.onFailed();
        });
      }
    };
    void join();

    return () => {
      disposed = true;
      if (api !== null) {
        try {
          api.executeCommand('hangup');
        } catch {
          // The frame is already gone; disposing is all that is left.
        }
        api.dispose();
      }
    };
  }, [domain, roomName, jwt, p2p, startAudioOnly]);

  return <div ref={container} className="size-full min-h-80" data-testid="jitsi-room" />;
}
