# ADR-155 — Voice and video calls: relay-only peer-to-peer, signalling on `/ws/chat`

- **Status:** Accepted — **partly superseded by [ADR-156](ADR-156-calls-through-self-hosted-jitsi.md)** (§1, §2 and §5's signalling: calls now run on self-hosted Jitsi Meet)
- **Date:** 2026-10-03
- **Task:** TASK-104a (API core of TASK-104, split three ways; 104b clients, 104c console)
- **Refs:** PRD `SOC-3` · PDD §4 (`social`: "calls signaling"), §14 (`/ws/chat`), §5.1 · feature map §19
  ("Voice & video calls (no number exchange), country availability, limits, abuse reporting, quality
  monitoring"), §36 ("RTC") · ADR-031 (social graph and messaging), ADR-079 (chat extras' provider
  posture), ADR-113 (the forum's flag-only gate) · PRD §12 q1054–q1061, q766, q680

## Context

`SOC-3` is one line: voice and video calls without number exchange, geo-gated. Feature map §19 adds
country availability, limits, abuse reporting, quality monitoring, and an RTC provider, eligibility,
geo flags and analytics for the Super Admin. The `calls` flag had existed since P08 with no gate;
`call` was already a Trust & Safety case entity; `rtc` was an integration family with no vendor (q766).
Nothing said what topology a call has, who may ring whom, or what "no number exchange" means for a
WebRTC session, which by default tells each side every network address the other can see.

## Decision

### 1. One-to-one, peer to peer, through a TURN relay; three credential issuers

A call belongs to a two-person conversation. Media flows directly between the two devices through a
TURN relay; JEIGER relays only signalling and never touches media. The provider's job is therefore
short-lived TURN credentials, behind `IceServerService` and three adapters chosen by
`calls.rtc_provider` (shipped `none`, which refuses every call 503 `rtc_unavailable`):

- **`turn`** — any TURN server speaking the TURN REST shared-secret scheme (coturn
  `use-auth-secret`): `<expiry>:<HMAC of the account id>` signed with HMAC-SHA1, no network call;
  `TURN_SHARED_SECRET`, addresses in `calls.turn.urls`. The account id never reaches the TURN log.
- **`cloudflare`** — Cloudflare Realtime TURN `generate-ice-servers` (Bearer, `{ttl}` → 201
  `{iceServers}`), port-53 alternates dropped as Cloudflare advises.
- **`twilio`** — Network Traversal `Tokens.json` (Basic, form `Ttl` ≤ 86 400 → `ice_servers`),
  reusing the SMS account.

Every vendor answer is parsed non-strictly and every address re-checked (`turn:`/`turns:`/`stun:`
only). Credentials are minted **before** a row exists, so a refused provider costs nothing. Group
calls would need an SFU vendor and are not built (q1054). The three are `INTEGRATION_PROVIDERS`
entries, which widens two CHECKs by migration (`RtcIntegrationProviders`) (q1060).

### 2. "No number exchange" means no address exchange either

`calls.relay_only` ships `true`. Start and accept answer `iceTransportPolicy: 'relay'`, and the
server enforces it: `sanitizeCallSignal` drops every trickled candidate that is not `typ relay` and,
in an SDP, keeps only relay `a=candidate` lines and blanks `c=`/`a=rtcp` addresses to the unspecified
address (an ICE agent never connects to them, RFC 8839 §4.2.1). A modified client still learns only
the relay's address (q1057).

### 3. Who may call whom, and the flag as geography

No feature key: §29 sells no calls tier, so `calls` keeps `gates: []` and `CallService` asks it for
the **request's** country at start and the **callee's** at accept; a request with no country is
refused (deny by default). Routes are waived `universal` in the requires sweep (q1061). Starting also
requires a callable kind (`calls.conversation_kinds`: `direct`, `match`) with exactly two people, no
restriction on the caller's messaging, no block, the match owner's `maySend` (a call is a louder
message), video allowed here, and — `calls.require_reply` — that the callee has written in the thread
(q1055). Hanging up, declining, reporting and measuring are never gated.

### 4. The machine, one live call per person, and timers settled twice

`ringing → active → ended` with an end reason (`hung_up`, `declined`, `missed`, `cancelled`, `busy`,
`limit`, `failed`, `reported`), as a pure contracts table (`callTransition`) the service and the
tests share. Both people's advisory locks (sorted) are held across "is either busy?" and the insert;
a busy caller is refused 409, a busy callee gets a row born `ended`/`busy`. The ring timeout and the
duration cap are delayed jobs on a new `calls` queue (api-worker) **and** are settled by whoever
touches the row first after the instant (`lapsedAct`), under the row lock; a refusal decided after a
settlement is raised outside the transaction so the settlement commits. Limits: `calls.limits`
(region; 45 s, 60 min, no daily ceiling, video on) (q1056).

### 5. Signalling on `/ws/chat`, and one path from a move to a socket

Three client events — `call:join`, `call:signal`, `call:leave` — carry signalling only; state
changes stay `POST`s (the gateway's no-write-path rule). `call:join` re-asks the party and status
(the callee only once answered) and claims a **seat** per party in Redis (`SET NX` + TTL, so it holds
across replicas); a second device is refused, a seat whose socket is gone is taken over.
`call:signal` is relayed only from a seated socket, only while `active`, in `CallSignalSchema`'s
size, sanitised, capped at 500 per socket per call, never stored or logged. Every transition
publishes `call.updated` after commit; `CallSocketRelay` (registered only where `/ws/chat` runs)
re-reads the call and emits `call:incoming` or `call:updated`, so a move made by the worker reaches
sockets the same way as one made by a request, and a late redelivery never rings a phone (q1058).

### 6. Reports and quality

`POST /calls/:id/report` files a `call` case through `TRUST_REPORTS` and ends a live call `reported`;
a report after the end files without moving it. `POST /calls/:id/quality` keeps one bounded
`getStats()` summary per party per answered call. `/admin/calls/{rules,stats}` read the rules, the
provider's deployment state and counts and percentiles **with no person on any row** (the Social
node's surveillance rule); `/admin/calls/:id` gives a moderator one call's facts under
`permission.case.read` (q1059). Erasure ends a person's live call, forgets their side and deletes
their measurements.

## Consequences

- Calls work only once an administrator chooses a provider, deploys its secret and turns `calls` on
  for some countries — three deliberate acts, all off on a fresh deployment.
- Every call is relayed, which costs relay bandwidth; that is the price of not leaking addresses.
- A phone in the background is not rung until TASK-104b adds push ringing (q1058).
- `calls` joins `QUEUE_NAMES` and the worker's KEDA queue list.

## References

`packages/contracts/src/calls.ts`; `apps/api/src/modules/social/calls/*`;
`apps/api/src/migrations/1789010480000-CreateCalls.ts`, `1789010490000-RtcIntegrationProviders.ts`;
tests `test/modules/social/{calls,call-signalling,rtc-provider,calls-relay-admin}.test.ts`,
`test/integration/calls.integration.test.ts`, `packages/contracts/test/calls.test.ts`.
