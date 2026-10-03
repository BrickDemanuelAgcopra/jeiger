# ADR-159 — The phone's call client

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** TASK-104d (the phone half of the call UI; the web is ADR-157)
- **Refs:** PRD `SOC-3` · feature map §19 "Call" · ADR-155, ADR-156, ADR-157 · jitsi-meet
  `config.js` and `react/features/base/config/configWhitelist.ts` (read 2026-10-03) ·
  `react-native-webview` 13.16.1's installed types and `RNCWebChromeClient.onPermissionRequest` ·
  PRD §12 q1058, q1064, q1065 (now answered for the phone), q1072–q1075 (new)

## Context

TASK-104a shipped the call API, and TASK-104b the web client (ADR-157). The phone needs the same
five things: Call and Video in a thread, a ring on any screen, the call screen with the room, the
quality report, and the history. It also has to choose how it opens a Jitsi room, which q1064 left
open. Three ways were named:

- **`@jitsi/react-native-sdk` 13.2.0.** It pins React Native ~0.85 and gesture-handler 3. This app
  runs 0.86.3 and 2.32 under Expo SDK 57's matrix, which `check-sdk-pins` enforces. It also needs
  AsyncStorage, which `check-native-rules` forbids.
- **The system browser.** That takes the person out of the app, puts a bearer token in a URL another
  app reads, and tells JEIGER nothing about the call.
- **`react-native-webview` 13.16.1**, which SDK 57 bundles.

## Decision

### 1. A WebView hosting the deployment's IFrame API, the web's frame again

The WebView loads a page `lib/jitsi-room.ts` writes, with `baseUrl: https://<domain>/`. The page
loads that deployment's `external_api.js` (same-origin) and builds `JitsiMeetExternalAPI` exactly
as the web's `JitsiRoom` does. `jitsiConfigOverwrite`, new in contracts, is shared by both clients.
The IFrame API's events come back over `window.ReactNativeWebView.postMessage` as five parsed
messages:

- `joined`
- `peer_to_peer`
- `counterpart_left`
- `left`
- `failed`

So the phone keeps every fact the web keeps: setup time, whether the call stayed relayed, a hang-up
from Jitsi's own toolbar, and the other person leaving. Loading `session.url` directly would have
joined the same room and reported none of them.

- **Session values are inert data.** Each one is written into the script as JSON, with `<`, `>`, `&`
  and U+2028/U+2029 escaped. Nothing in a token can close the `<script>`.
- **One origin.** `roomMayLoad` refuses every navigation off the deployment's HTTPS origin.
- **Grants.** Android answers the frame's camera and microphone request against the app's own
  `CAMERA` and `RECORD_AUDIO`. iOS uses `grantIfSameHostElsePrompt`: the page and the frame share a
  host, so only the system sheets ask.
- **Leaving is unmounting.** The view asks the page to hang up, then goes. That is how the phone
  leaves at the cap (q1063).

### 2. `deeplinking.disabled`, on both clients

On a mobile browser, and a WebView is one, Jitsi Meet's web client replaces the meeting with "join in
the Jitsi app". That would hand a room token to another app. `deeplinking.disabled` is the current
key; `disableDeepLinking` is its deprecated spelling (`config.js`), and both are whitelisted.
`jitsiConfigOverwrite` sets it, so the web's frame sends it too. That fixes a phone browser opening
the web app.

### 3. The reducer moved to contracts; the web re-exports it

`callReducer`, its state and events, `qualityToSend` and `askAtMs` are the rules ADR-157 §3
describes. A second copy could decide differently: which ring to drop when another device answers,
or when to stop waiting and ask. So they moved to `packages/contracts/src/call-view.ts`, and
`apps/web/src/lib/calls-view.ts` re-exports them under the same names with no call site changed.
Two rules joined them:

- **`callableCounterpartOf`** decides whom a thread's Call rings. The web's thread page now calls
  it in place of its inline check.
- **`ringingFor`** finds the ring a client connected too late to hear (§5).

### 4. One provider in the root layout, mounted only where calling is open

`CallGate` wraps the navigator. It mounts `CallProvider` for a signed-in person to whom
`GET /calls/availability` answers `available`. When calling is closed, it asks again each time the
app returns to the foreground: "here" moves with a phone.

- **Kept while open.** An open answer stays until sign-out, because removing the provider would
  drop a live call, and the API asks the flag again at accept.
- **Sign-out unmounts it.** That closes its socket, so the next account never hears the last one's
  rings.
- **Its own socket.** The provider opens `/ws/chat` alone (`connectCalls`). It joins no
  conversation room: `call:*` goes to the person's own room.
- **Ordered frames.** `call:incoming` carries no caller name, so the phone reads it. Every frame goes
  through one promise chain, the web relay's rule, so a cancel never overtakes its ring.

### 5. The ring a phone connected too late for

A ring is emitted once, and a phone is opened mid-ring far more often than a tab. Each time the socket
comes up, the provider reads the newest five calls in the person's own history and draws the one
`ringingFor` names: still ringing, for this person, and before `ringExpiresAt`. This closes q1065's
mid-ring gap on the phone. The web can adopt the same rule (q1075).

### 6. The overlays are native modals

- **Incoming sheet.** A centred `Sheet` with no `onClose`: neither the scrim nor Android's back button
  declines. It vibrates while it rings (`VIBRATE`).
- **Call screen.** A full-screen `Modal` whose back button closes only an ended call.
- **Report form.** As on the web: the note is required while the `call` catalogue is empty.

### 7. Permission strings name calls

The microphone and camera strings each cover every use (TASK-087f's rule), so both now mention voice
and video calls first.

## Consequences

- **Cost when closed.** Calling costs a signed-in phone one availability read per foregrounding and
  nothing else until a provider and the flag exist. Once they do, it costs one more socket.
- **No push ring yet.** A backgrounded or killed app hears no ring: there is no VoIP push and no
  CallKit/ConnectionService. The history is the missed-call record, and the ring only vibrates
  (q1073).
- **Unproven Jitsi browser support.** Whether Jitsi Meet's web client accepts an Android WebView or
  WKWebView as a supported browser is unproven without a deployment (q1072).
- **A backgrounded call keeps running.** The phone does not end it; it runs until a hang-up or the cap
  (q1074, the web's q1068).
- **What the device proves** (`e2e/calls.test.ts`, 5/5 on `jeiger_detox`, an embedded-bundle APK
  rebuilt for the new native module, api-core holding a made-up `JITSI_APP_SECRET`):
  - The ring reaches the device, and Decline is stored as `declined`.
  - Accept opens the call screen, the WebView mounts and runs the room page, and the page's `failed`
    (the stand-in `meet.jeiger.invalid` resolves nowhere) crosses the bridge and ends the call
    `failed`. No other path can write that row.
  - Placing a call from the thread and cancelling it reach the table as `cancelled`.
  - The history lists all three calls from the phone's side.
  - Media is not proven (q1062).
- **A defect only the device showed.** The first run declined nothing: the incoming sheet's buttons had
  been wrapped in a row of `flex: 1` cells inside `Sheet`'s own right-aligned footer row. On Android
  they collapsed to icon width and overlapped, so a tap on Decline answered the call. Jest renders no
  layout, and all its tests passed. The buttons now go into the footer directly, as every other sheet
  does.

## References

- **Phone code:**
  - `apps/mobile/src/components/calls/{CallGate,CallProvider,CallScreens,JitsiRoomView,CallButtons}.tsx`
  - `apps/mobile/src/lib/{jitsi-room,call-copy,call-history}.ts`, `apps/mobile/src/lib/api/calls.ts`,
    `apps/mobile/src/lib/chat-socket.ts` (`connectCalls`)
  - `apps/mobile/app/messages/calls.tsx`, `apps/mobile/app/messages/[conversationId].tsx`,
    `apps/mobile/app/(tabs)/messages.tsx`, `apps/mobile/app/_layout.tsx`, `apps/mobile/app.config.ts`
- **Contracts:** `packages/contracts/src/call-view.ts`; `jitsiConfigOverwrite` in `calls.ts`.
- **Tests:**
  - `apps/mobile/test/p104d-calls{,-api}.test.ts(x)`
  - `packages/contracts/test/call-view.test.ts`
  - `apps/mobile/e2e/calls.test.ts`
