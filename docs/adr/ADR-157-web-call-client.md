# ADR-157 — The web's call client

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** TASK-104b (the web half of the call UI; the phone is TASK-104d)
- **Refs:** PRD `SOC-3` · feature map §19 "Call" · ADR-155 §3–§6, ADR-156 · Jitsi handbook,
  IFrame API and its events (read 2026-10-03) · jitsi-meet `config.js`,
  `react/features/base/config/configWhitelist.ts` (read 2026-10-03) · PRD §12 q1058, q1063, q1064,
  q1065–q1069 (new)

## Context

TASK-104a shipped the call API: start and accept answer a Jitsi session (domain, room, room token,
URL), every other act is a `POST`, and `/ws/chat` carries `call:incoming` and `call:updated`
outward. The web holds no access token in script (ADR-035), so it cannot open `/ws/chat`
itself, and the deployment's Jitsi Meet is a third origin the page must frame.

## Decision

### 1. One provider in the consumer layout, mounted only where calling is open

`CallProvider` wraps the consumer layout's `<main>` for a signed-in person to whom
`GET /calls/availability` answers `available` here. A ring reaches them on whatever page they are
on, and an in-app navigation does not drop a call, because Next.js does not re-mount a layout on
navigation. Where calling is closed — the shipped state — nothing runs: no stream, no script.
That also means a callee in a closed place is not rung (q1065).

### 2. Call events through the existing SSE relay, scoped

`GET /api/chat/stream?scope=calls` opens the chat namespace alone and forwards only
`call:incoming` and `call:updated` (`openRelay`'s `scope`). A ring is forwarded with the caller's
display name, read by the relay with the stream's token. That read is asynchronous, so call frames
go through one promise chain and keep their arrival order: a ring cancelled at once never reaches
the browser after its own `ended`.

### 3. A pure reducer decides every screen

`lib/calls-view.ts`'s `callReducer` holds what one tab knows. A tab follows a call only if it rang
there or was placed or answered there. `call:updated` reaches every socket of both people, so a
second tab loses its sheet when another device answers, and no tab opens a room it holds no token
for. The phases are `callPhaseOf` on the call the API answered. The two instants a tab knows (the
ring's end and the cap) only make it **ask**, through `GET /api/calls/:id`. That is a read, never
a press: the callee may have answered a moment before the ring ran out, and pressing end to find
out would hang up a live call.

A tab's own act reaches it twice. Accepting publishes `call:updated` (active) to every socket of both
people, this tab's included, and the stream can deliver it before the accept action returns. Read
naively, that is "another device answered", and the e2e saw the callee's sheet drop the call it was
answering. So pressing Accept marks the ring `answering`, and every update is held until the action
answers. After a start or an accept is dispatched, the provider replays the newest update the stream
has already delivered for that call, so an end that arrived first is not lost either.

The viewer-relative rules (refusal, outcome, phase, duration,
quality) live in `@jeiger/contracts`, so the phone applies the same ones.

### 4. The deployment's IFrame API, not a bare frame

`JitsiRoom` loads `https://<domain>/external_api.js` from the session's domain, once a call is
answered and once per domain. It builds `JitsiMeetExternalAPI` with the room, the token and
`configOverwrite`: P2P from the session, `startWithVideoMuted` for a voice call, no pre-join, no
invite functions. The API's events are what keep the call honest:

| Event                                                | What the web does with it                                  |
| ---------------------------------------------------- | ---------------------------------------------------------- |
| `videoConferenceJoined`                              | the setup time                                             |
| `p2pStatusChanged`                                   | whether the call stayed relayed                            |
| `readyToClose`                                       | a hang-up from Jitsi's own toolbar ends the call in JEIGER |
| `participantLeft`                                    | "has left the call"                                        |
| fatal `errorOccurred`, or the script failing to load | `end` with `failed`                                        |

Unmounting hangs up and disposes the frame. That is how both clients leave the room when the call
ends in JEIGER, the cap included (q1063).

### 5. The frame's grants come from the environment

`proxy.ts` reads `CALLS_JITSI_ORIGIN` (optional; `https://` + `calls.jitsi.domain`):

- **`frame-src`** names it.
- **`Permissions-Policy`** delegates `camera`, `microphone`, `autoplay` and `fullscreen` to it,
  and nothing else. There is no screen capture.
- **No `script-src` entry.** The script is inserted by a nonced bundle, which `'strict-dynamic'`
  admits.

A header cannot wait for a config read, hence the duplicate (q1069).

### 6. Quality is what a Jitsi client can know

`callQualityOf` posts `setupMs` (answer → joined) and `relayed` (never peer-to-peer) once a call
this tab joined ends. The IFrame API exposes no `getStats()` figures (q1067).

### 7. A correction to ADR-156 §3

Jitsi has no `startAudioOnly` key, so TASK-104a's `config.startAudioOnly` was ignored, and a voice
call opened from the session's URL would have started with the camera on. `jitsiRoomUrl` now
writes `config.startWithVideoMuted`, a key Jitsi's URL whitelist admits. Muting is still advice: a
person can turn the camera on inside Jitsi (q1066).

### 8. Every dialog's injected style now carries the nonce

The call e2e collected eight `style-src-elem` violations. They came from Radix's scroll lock
(`react-remove-scroll` → `react-style-singleton`), which appends a `<style>` element when any
dialog opens and nonces it only if it finds `__webpack_nonce__`. This was true of every dialog in
the web app; the CSP spec walks signed-out pages and never opened one.

The root layout's inline theme script now reads its **own** nonce (`document.currentScript.nonce`)
and leaves it on `window.__webpack_nonce__`. The literal stays frozen: nothing from the request is
written into it.

## Consequences

- Calling costs a signed-in page nothing until a provider and the flag exist. Once they do, it
  costs one more `EventSource` per tab: the chat namespace only, beside a thread's own stream.
- Closing the tab mid-call is asked about (`beforeunload`). If the person leaves anyway, the call
  runs until the other person hangs up or the cap ends it (q1068).
- The e2e proves the web's half against a stand-in deployment served by Playwright: which script,
  room, token and configuration it uses, and leaving the room on `call:updated`. Media between two
  browsers waits for a real deployment (q1062).

## References

- **Web code:**
  - `apps/web/src/components/calls/{call-provider,call-buttons,jitsi-room}.tsx`
  - `apps/web/src/lib/calls-view.ts`, `apps/web/src/lib/server/calls.ts`,
    `apps/web/src/actions/calls.actions.ts`
  - `apps/web/src/app/api/calls/[callId]/route.ts`, `apps/web/src/app/api/chat/stream/route.ts`,
    `apps/web/src/lib/server/chat-relay.ts`
  - `apps/web/src/app/(consumer)/messages/calls/page.tsx`
  - `apps/web/src/lib/security/{csp,headers}.ts`
  - `apps/web/src/components/theme-script.tsx` (§8)
- **Contracts:** `packages/contracts/src/calls.ts`, the "what a client draws" section.
- **Tests:**
  - `apps/web/test/unit/{calls-view,calls-actions,call-relay,call-screens,csp,theme-script}.test.ts(x)`
  - `apps/web/e2e/calls.spec.ts`
