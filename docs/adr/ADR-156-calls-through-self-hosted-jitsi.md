# ADR-156 — Calls through self-hosted Jitsi Meet

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** TASK-104a (revision, at the product owner's direction, before release)
- **Supersedes:** ADR-155 §1 (the TURN credential issuers), §2 (relay-only enforced by sanitising
  signals) and §5's signalling half (`call:join`/`call:signal`/`call:leave` and the Redis seats).
  ADR-155 §3, §4, §6 and §5's `call.updated` → socket relay stand.
- **Refs:** PRD `SOC-3` · feature map §19, §36 ("RTC") · lib-jitsi-meet `doc/tokens.md` (verified
  2026-10-03) · PRD §12 q1054, q1057, q1060 (revised), q1062–q1064 (new)

## Context

ADR-155 shipped one-to-one calls as peer-to-peer WebRTC through TURN credentials from three
vendors, with SDP and ICE relayed on `/ws/chat`. Before release, the product owner directed that
calls use **Jitsi Meet**, **self-hosted only**, **replacing** the TURN path, for **voice and video**.

## Decision

### 1. Jitsi carries the media; JEIGER keeps the call

The call record, the machine, who may ring whom, ringing / answering / hanging up over REST, the
limits, `busy`, the timers, reports, quality, the admin reads and erasure are unchanged. What changes
is what start and accept hand back: instead of ICE servers, a **Jitsi session** — the domain, the
room `jeiger-<call id>`, a room token and a ready URL. `calls.rtc_provider` is now `none | jitsi`
(shipped `none`); `calls.jitsi` holds `{ domain, appId, audience }` (domain and app id `null` until
deployed); the secret is `JITSI_APP_SECRET`; the integration catalogue's `rtc` family names
`rtc.jitsi` alone.

### 2. The room token

Prosody `authentication = "token"` with `app_id` / `app_secret`. `JitsiTokenService` signs HS256 with
`jose` (already a dependency): `iss` = app id, `aud` = `calls.jitsi.audience` (`jitsi`), `sub` = the
domain, `room` = this call's room only, `iat`, `nbf` (30 s of slack), `exp`, and `context.user.id`
— the account id and nothing else. The call id is minted **before** the row so the token is signed
before anything is written (P70's rule still holds: an unconfigured provider costs nothing). The
caller's token lasts to the end of the ring plus the cap; the callee's to the call's cap, so a
dropped connection can rejoin for the call's length and not after. Tokens come only from start and
accept, so a second device cannot join — its accept is `not_ringing`.

### 3. No address exchange now means P2P off

Jitsi turns a two-person meeting peer-to-peer by default, which would give each side the other's
addresses. With `calls.relay_only` (`true`) the session says `p2p: false` and its URL carries
`#config.p2p.enabled=false` (with `config.startWithVideoMuted=true` for a voice call — Jitsi has no audio-only key; corrected at TASK-104b — and no pre-join
screen). A URL fragment is advice a modified client can ignore, so the **deployment** must also turn
P2P off — see the runbook below (q1057).

### 4. No signalling vocabulary on `/ws/chat`

`call:join`, `call:signal`, `call:leave`, the seats and `sanitizeCallSignal` are removed. The socket
carries call control outward only (`call:incoming`, `call:updated`) through `CallSocketRelay`;
nothing a client emits about a call is handled.

## Deployment requirements (runbook)

A self-hosted Jitsi Meet (Prosody, Jicofo, the videobridge, the web) is **not** part of this change
(q1062). When one is deployed, calls need:

1. Prosody's main VirtualHost: `authentication = "token"`, `app_id` = `calls.jitsi.appId`,
   `app_secret` = `JITSI_APP_SECRET`, and `allow_empty_token = false`.
2. The web `config.js`: `p2p: { enabled: false }`, so a client that ignores the URL fragment still
   stays on the videobridge.
3. `calls.jitsi.domain` set to its hostname, `calls.rtc_provider = 'jitsi'`, `JITSI_APP_SECRET` in the
   API's secret, and the `calls` flag on for the chosen countries.

## Consequences

- Media runs on infrastructure JEIGER operates; the provider is a deployment, not a vendor.
- The server cannot end a meeting at the cap: Prosody checks a token only when a client connects, so
  `limit` ends the call in JEIGER and tells both clients, and the clients leave (q1063).
- The phone needs a way to open a Jitsi room; `@jitsi/react-native-sdk` 13.2.0 pins
  `react-native ~0.85` against the app's 0.86.3 (q1064, TASK-104b).

## References

`packages/contracts/src/calls.ts` (`RTC_PROVIDERS`, `CallJitsiSettingsSchema`, `JitsiSessionSchema`,
`jitsiRoomUrl`); `apps/api/src/modules/social/calls/jitsi-provider.ts`; tests
`test/modules/social/{jitsi-provider,calls,call-signalling}.test.ts`,
`test/integration/calls.integration.test.ts`.
