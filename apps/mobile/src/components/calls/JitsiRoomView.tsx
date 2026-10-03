/**
 * The call's Jitsi room on the phone (`SOC-3`; TASK-104d, PRD §12 q1064):
 * a WebView hosting the deployment's own IFrame API. Why this way, and what
 * the page says back, is `lib/jitsi-room.ts`.
 *
 * ## The grants a room needs, and no more
 *
 * - **Camera and microphone.** Android: the WebView's permission request is
 *   answered by `react-native-webview` against the app's own runtime
 *   permissions (`CAMERA`, `RECORD_AUDIO` — already in `app.config.ts`), asking
 *   the person through the system sheet the first time. iOS 15+:
 *   `grantIfSameHostElsePrompt` — the page and the frame are both the
 *   deployment's host, so the WebView does not ask a second time on top of
 *   the system's own camera and microphone sheets (whose strings name calls).
 * - **Inline, unmuted media**: a call's audio starts without a tap on a
 *   `<video>`, and video plays in the frame rather than full screen.
 * - **One origin.** `roomMayLoad` refuses every navigation off the
 *   deployment's origin: a view holding a room token follows no link out.
 *
 * ## Leaving is unmounting
 *
 * When the call ends in JEIGER — either party, the ring, the cap, a report —
 * the provider stops rendering this. The cleanup asks the page to hang up
 * (best effort: the view is going), and destroying the WebView closes the
 * conference connection with it. That is how the phone leaves the room at the
 * cap (q1063).
 */

import { useEffect, useMemo, useRef } from 'react';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { JitsiSession } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import {
  HANG_UP_SCRIPT,
  jitsiRoomHtml,
  parseRoomMessage,
  roomMayLoad,
  roomOrigin,
} from '@/lib/jitsi-room';

export interface JitsiRoomViewProps {
  readonly session: JitsiSession;
  readonly onJoined: (atMs: number) => void;
  readonly onPeerToPeer: (on: boolean) => void;
  readonly onCounterpartLeft: () => void;
  /** The person hung up from Jitsi's own toolbar. */
  readonly onLeft: () => void;
  /** The room could not be loaded or joined, or dropped for good. */
  readonly onFailed: () => void;
}

/** The device's language for Jitsi's own controls (`en` when it cannot be told). */
function deviceLanguage(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0] ?? 'en';
  } catch {
    return 'en';
  }
}

export function JitsiRoomView({ session, ...handlers }: JitsiRoomViewProps) {
  const theme = useTheme();
  const view = useRef<WebView>(null);
  // Read through a ref, so a parent's inline callbacks cannot rebuild the page:
  // only the session's own fields do.
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  const { domain, roomName, jwt, p2p, startAudioOnly, url } = session;
  const background = theme.colors.surfaceSunken;
  const html = useMemo(
    () =>
      jitsiRoomHtml(
        { domain, roomName, jwt, p2p, startAudioOnly, url },
        { lang: deviceLanguage(), background },
      ),
    [domain, roomName, jwt, p2p, startAudioOnly, url, background],
  );

  useEffect(() => {
    const current = view.current;
    return () => {
      current?.injectJavaScript(HANG_UP_SCRIPT);
    };
  }, []);

  const onMessage = (event: WebViewMessageEvent): void => {
    const message = parseRoomMessage(event.nativeEvent.data);
    if (message === null) return;
    switch (message.type) {
      case 'joined': {
        latest.current.onJoined(Date.now());
        break;
      }
      case 'peer_to_peer': {
        latest.current.onPeerToPeer(message.on);
        break;
      }
      case 'counterpart_left': {
        latest.current.onCounterpartLeft();
        break;
      }
      case 'left': {
        latest.current.onLeft();
        break;
      }
      case 'failed': {
        latest.current.onFailed();
        break;
      }
    }
  };

  return (
    <WebView
      ref={view}
      testID="jitsi-room"
      source={{ html, baseUrl: `${roomOrigin({ domain })}/` }}
      originWhitelist={[roomOrigin({ domain }), 'about:blank']}
      onShouldStartLoadWithRequest={(request) => roomMayLoad(request.url, { domain })}
      onMessage={onMessage}
      onError={() => latest.current.onFailed()}
      javaScriptEnabled
      domStorageEnabled
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
      setSupportMultipleWindows={false}
      allowsBackForwardNavigationGestures={false}
      style={{ flex: 1, backgroundColor: background }}
    />
  );
}
