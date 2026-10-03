/**
 * How the phone opens a call's Jitsi room (`SOC-3`; TASK-104d, PRD §12 q1064).
 *
 * ## A WebView hosting the deployment's IFrame API — the web's frame, again
 *
 * Three ways in were on the table (q1064): `@jitsi/react-native-sdk` (13.2.0
 * pins React Native ~0.85 and gesture-handler 3; this app is on 0.86.3 and
 * 2.32 under Expo SDK 57's matrix, which `check-sdk-pins` enforces — and it
 * needs AsyncStorage, which this app forbids), the system browser (which takes
 * the person out of JEIGER with a bearer token in a URL another app can read,
 * and tells the app nothing about the call), or `react-native-webview`, which
 * SDK 57 bundles (13.16.1).
 *
 * The WebView loads **a page this module writes**, not the room's URL: a small
 * document whose base URL is `https://<domain>/` (so the deployment's
 * `external_api.js` is same-origin, and the camera and microphone the frame
 * asks for are asked by the deployment's own origin) and which builds
 * `JitsiMeetExternalAPI` exactly as the web's `JitsiRoom` does —
 * `jitsiConfigOverwrite` from the contracts, so both clients ask Jitsi for the
 * same things. Its events (`videoConferenceJoined`, `p2pStatusChanged`,
 * `participantLeft`, `readyToClose`, a fatal `errorOccurred`, the script
 * failing to load) come back over `window.ReactNativeWebView.postMessage` as
 * {@link RoomMessage}s, so the phone keeps every fact the web keeps: the
 * setup time, whether the meeting stayed relayed, a hang-up from Jitsi's own
 * toolbar, the other person leaving. Opening `session.url` instead would have
 * joined the same room and told the app none of that.
 *
 * ## Everything the page holds is data
 *
 * The session's fields are written into the script as one JSON literal with
 * `<`, `>`, `&` and the two JavaScript line separators escaped, so nothing in
 * a token or a room name can close the `<script>` or start another. The page
 * reads nothing back from the app after it is built.
 */

import { jitsiConfigOverwrite, type JitsiSession } from '@jeiger/contracts';
import { z } from 'zod';

/** What the room page tells the app. `joined` is timed by the app when it arrives. */
export type RoomMessage =
  | { readonly type: 'joined' }
  | { readonly type: 'peer_to_peer'; readonly on: boolean }
  | { readonly type: 'counterpart_left' }
  /** The person hung up from Jitsi's own toolbar. */
  | { readonly type: 'left' }
  /** The script did not load, the API would not build, or Jitsi said the error is fatal. */
  | { readonly type: 'failed' };

const RoomMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('joined') }).strict(),
  z.object({ type: z.literal('peer_to_peer'), on: z.boolean() }).strict(),
  z.object({ type: z.literal('counterpart_left') }).strict(),
  z.object({ type: z.literal('left') }).strict(),
  z.object({ type: z.literal('failed') }).strict(),
]);

/** A message from the room page, or `null` for anything else (the page is the deployment's origin). */
export function parseRoomMessage(data: string): RoomMessage | null {
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return null;
  }
  const parsed = RoomMessageSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/** The origin the room page lives at: the base URL and the one host it may load. */
export function roomOrigin(session: Pick<JitsiSession, 'domain'>): string {
  return `https://${session.domain}`;
}

/**
 * Whether the WebView may load `url`. Only the deployment's own origin over
 * HTTPS (and the blank page a WebView starts on): a link inside Jitsi's
 * toolbar to anywhere else is not followed inside a view that holds a room
 * token, and is not handed to another app either.
 */
export function roomMayLoad(url: string, session: Pick<JitsiSession, 'domain'>): boolean {
  if (url === 'about:blank') return true;
  const origin = roomOrigin(session);
  return url === origin || url.startsWith(`${origin}/`);
}

/** JSON safe inside `<script>`: nothing in a value can end the element or the statement. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll(
    /[<>&\u2028\u2029]/gu,
    (character) => `\\u${character.codePointAt(0)?.toString(16).padStart(4, '0') ?? ''}`,
  );
}

/**
 * The document the WebView loads with `baseUrl: roomOrigin(session)`.
 *
 * `background` is the theme's colour behind the frame while it loads (the
 * app's tokens, passed in — this module draws nothing of its own).
 */
export function jitsiRoomHtml(
  session: JitsiSession,
  options: { readonly lang: string; readonly background: string },
): string {
  const settings = scriptJson({
    script: `${roomOrigin(session)}/external_api.js`,
    domain: session.domain,
    options: {
      roomName: session.roomName,
      jwt: session.jwt,
      width: '100%',
      height: '100%',
      lang: options.lang,
      configOverwrite: jitsiConfigOverwrite(session),
    },
  });
  const background = scriptJson(options.background);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<style>html, body, #room { margin: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
<div id="room"></div>
<script>
(function () {
  var settings = ${settings};
  document.body.style.background = ${background};
  function post(message) {
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  }
  var script = document.createElement('script');
  script.src = settings.script;
  script.async = true;
  script.onerror = function () { post({ type: 'failed' }); };
  script.onload = function () {
    if (typeof window.JitsiMeetExternalAPI !== 'function') { post({ type: 'failed' }); return; }
    var api;
    try {
      settings.options.parentNode = document.getElementById('room');
      api = new window.JitsiMeetExternalAPI(settings.domain, settings.options);
    } catch (error) {
      post({ type: 'failed' });
      return;
    }
    window.jeigerRoom = api;
    api.addListener('videoConferenceJoined', function () { post({ type: 'joined' }); });
    api.addListener('p2pStatusChanged', function (event) {
      post({ type: 'peer_to_peer', on: !!(event && event.isP2p === true) });
    });
    api.addListener('participantLeft', function () { post({ type: 'counterpart_left' }); });
    api.addListener('readyToClose', function () { post({ type: 'left' }); });
    api.addListener('errorOccurred', function (event) {
      if (event && event.isFatal === true) post({ type: 'failed' });
    });
  };
  document.head.appendChild(script);
})();
</script>
</body>
</html>`;
}

/** Leave the room before the view goes: what the web's unmount does (`executeCommand('hangup')`). */
export const HANG_UP_SCRIPT =
  "try { if (window.jeigerRoom) { window.jeigerRoom.executeCommand('hangup'); } } catch (e) {} true;";
