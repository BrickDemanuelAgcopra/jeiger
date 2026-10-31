# ADR-175 — Telnyx replaces Twilio for SMS, the voice OTP, inbound texts and the receptionist's calls

- **Status:** Accepted
- **Date:** 2026-10-26
- **Task:** TASK-111
- **Refs:** PRD `AUTH-1`, `AUTH-2`, `NOT-1`, `RST-2`, `AIP-1`, `INT-1`, `RSVP-7` · feature map §22, §23, §36 ·
  PDD §4 (`ai`), §8.9, §8.11, §12 · **supersedes in part** ADR-018 §4 (the voice fallback's vendor),
  ADR-131 §3 (the inbound webhook and its signature), ADR-133 §2 (the one telephony adapter) · ADR-120 (the
  integration catalogue), ADR-156 (calls on Jitsi) · PRD §12 q1221 (decided), q148, q869, q893, q905,
  q1204, q1252, q1262

## Context

Every document named Twilio as the SMS and voice vendor (q148, q869, `AIP-1`), and four adapters were
built on its SDK: `TwilioAdapter` (SMS + the voice OTP), `TwilioInboundController` (two-way texting),
`TwilioVoiceAdapter` (the AI receptionist and P101d's call-tracking numbers). `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN` and `TWILIO_MESSAGING_SERVICE_SID` were **required** by `messagingEnv`, so staging and
production sealed placeholders to boot, and production sent no SMS by the owner's decision (q1221,
2026-10-16).

The owner chose Telnyx for cost (2026-10-15). Through the prod operator (2026-10-26) the owner also decided
that the Twilio adapters are **removed rather than kept as a fallback** (Twilio never sent a message), and
that the `rtc.twilio` TURN question is **moot**: ADR-156 replaced the three TURN issuers with the
deployment's own Jitsi Meet, and no TURN code names Twilio.

Every Telnyx endpoint, header and payload below was read from Telnyx's own documentation, its webhook
event catalogue and the `telnyx` SDK's published source on 2026-10-25 — the list is in TASK-111's record.
None of it is from memory.

## Decision

### 1. Every Telnyx key is optional, and each capability says which keys it needs

`messagingEnv` loses `TWILIO_*` and gains seven optional keys. A capability whose keys are not all present
reports **unavailable**; nothing fails at boot. `api-core`, `api-worker` and `notification-worker` start
with neither vendor's keys set.

| Capability                           | Needs                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| SMS (`NotificationsService`, OTP)    | `TELNYX_API_KEY`, `TELNYX_MESSAGING_PROFILE_ID`                                                              |
| The voice OTP (`AUTH-2`)             | `TELNYX_API_KEY`, `TELNYX_VOICE_CONNECTION_ID`, `TELNYX_VOICE_FROM_NUMBER`, `TELNYX_ACCOUNT_SID` (TASK-111c) |
| Inbound texts (`RST-2`)              | `TELNYX_PUBLIC_KEY`                                                                                          |
| Receptionist and call-tracking calls | `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`, `TELNYX_OUTBOUND_VOICE_PROFILE_ID`, `TELNYX_VOICE_WEBHOOK_BASE_URL`   |

Production keeps its rule that SMS is the vendor and everywhere else the console sink
(`ConsoleSmsAdapter`): unchanged, so a test run still cannot text anybody.

### 2. SMS goes through a Messaging Profile's number pool

`POST https://api.telnyx.com/v2/messages` with `Authorization: Bearer <TELNYX_API_KEY>`, `to`, `text` and
`messaging_profile_id`, and **no `from`** — Telnyx's documented number-pool send, the equivalent of
Twilio's Messaging Service. A template's own sender (an alphanumeric id) is sent as `from` beside the
profile, which Telnyx requires for one. STOP/HELP is the profile's Advanced Opt-Out, a portal setting the
owner switches on; JEIGER does not re-implement it. The message id is `data.id`.

### 3. A webhook is Telnyx's when its Ed25519 signature verifies over the exact bytes

Telnyx signs messaging webhooks and TeXML callbacks the same way: `telnyx-signature-ed25519` (base64, 64
bytes) over `` `${telnyx-timestamp}|${raw body}` `` with the account's public key (base64, 32 bytes). One
function, `verifyTelnyxSignature`, does it with `node:crypto` and refuses a timestamp more than **300 s**
from now in either direction, which is the window Telnyx's own SDK (`TelnyxWebhook.verify`) enforces and its
documentation states ("reject webhooks where `telnyx-timestamp` is more than 5 minutes old"). The body is
`request.rawBody`, which `bootstrap.ts` already keeps for Stripe — never a re-serialised parse.

Two consequences that Twilio did not have:

- **The URL is not signed.** `TWILIO_SMS_INBOUND_URL` existed only because Twilio signs the URL it called.
  It is gone; inbound SMS is available exactly when `TELNYX_PUBLIC_KEY` is set (503 otherwise, the old
  one-way posture).
- **Replay inside the window** is answered by idempotency, as before: an inbound text lands once per
  `data.payload.id` (`guest_texts.provider_message_id` is unique), and a call event once per call.

`POST /api/v1/webhooks/sms/telnyx` replaces `/sms/twilio`. The messaging profile posts every event type
there; only `message.received` is dispatched, every other verified event is answered 200 and ignored. A
forged or stale delivery is 403. A handler that throws is a 500, so Telnyx retries and the idempotency key
makes the retry land once. Nothing is logged but the event and message ids.

### 4. The voice OTP is one connection-scoped TeXML call

`POST /v2/texml/calls/{TELNYX_VOICE_CONNECTION_ID}` with `From`, `To` and inline `Texml`: the code said
twice with a pause, every character XML-escaped (ADR-018 §4's rule, unchanged). The connection is a TeXML
application the owner creates in the portal with an outbound voice profile. The `notification_log`
provider label becomes `telnyx-voice`.

**Amended by TASK-111c (2026-10-29; prod operator's ruling, option (a)):** the voice OTP is placed through
the **account-scoped** `POST /v2/texml/Accounts/{TELNYX_ACCOUNT_SID}/Calls`, with `ApplicationSid` (the same
`TELNYX_VOICE_CONNECTION_ID`), `From`, `To`, inline `Texml` (the "With TeXML" body) and `Timeout` from
`notification.voice_otp_ring_seconds` (default 60, 5–120). Why: on prod the first carrier on the Telnyx route
to Globe Philippines answered 480 / Q.850 20 after ~26 s, and the connection-scoped call's 30 s default
cancelled the failover to the second carrier before it rang (Telnyx support, call `a2790502-…`); the
connection-scoped endpoint documents no timeout. `TELNYX_ACCOUNT_SID` is the account's UUID — an identifier,
not a credential, "sent as `AccountSid` in TeXML webhooks" — and is optional: unset, "call me instead" is
not offered, with no fallback to the connection-scoped call. The account-scoped answer is documented as
`{ from, to, status }` with no call id, so the voice OTP's `notification_log` row carries no provider id and
the call is found in the CDRs by time and number. Sources:
https://developers.telnyx.com/api-reference/texml-rest-commands/initiate-an-outbound-call.md and
https://developers.telnyx.com/api-reference/texml-rest-commands/create-a-connection-scoped-texml-call.md
(as published in https://github.com/team-telnyx/openapi, `spec3.json`).

### 5. The receptionist speaks TeXML, and each number is its own TeXML application

TeXML is Telnyx's TwiML-compatible markup and posts form-encoded callbacks with `CallSid`, `From`, `To`,
`SpeechResult`, `Digits`, `DialCallStatus`, `CallStatus`, `CallDuration`, `RecordingSid`,
`RecordingStatus` and `AccountSid` — the parameters `TwilioVoiceAdapter` already read, so `TelephonyEvent`
and the call machine do not change. The adapter renders `<Say voice language>`, `<Gather input action
timeout speechTimeout|numDigits language>` with nested `<Say>`, `<Dial action timeout answerOnBridge>` +
`<Number>`, `<Start><Recording recordingStatusCallback … track="both">`, `<Hangup/>` and `<Reject
reason="rejected"/>` — each verb and attribute on Telnyx's TeXML pages. The XML is built by hand with one
escaping function, since there is no SDK builder.

Telnyx does not document Twilio's `actionOnEmptyResult`, so every `<Gather>` is followed by a
`<Redirect method="POST">` to the same turn URL: whether or not Telnyx posts an empty gather, a silent
caller is still a `turn` with no speech, which is what the machine counts.

**A number gets its own webhook URLs by getting its own TeXML application.** On Telnyx the voice URL is a
property of the application a number is attached to, not of the number. The port's contract — a
receptionist number and a call-tracking number posting to different paths under one base — is kept by
creating one application per number (`POST /v2/texml_applications`, `voice_url`, `status_callback`, both
`post`, `outbound.outbound_voice_profile_id` so `<Dial>` reaches the PSTN), then ordering a number
`GET /v2/available_phone_numbers` returned (`POST /v2/number_orders` with `connection_id` = that
application). The stored `provider_ref` is `<phone number id>/<application id>`; a release deletes the
number (`DELETE /v2/phone_numbers/{id}`, found by `filter[phone_number]`) and then the application. A 404
on either is "already gone".

A recording is fetched and deleted through the TeXML REST API by the `AccountSid` and `RecordingSid` its
**signed** status callback named (`GET`/`DELETE /v2/texml/Accounts/{account}/Recordings/{sid}.json`, both
UUIDs, stored as one ref); the audio is the resource's `media_url`, fetched only over `https`. Never a URL a
callback carried.

**Voices.** `receptionist.voices` maps per provider. `en-US`: `Telnyx.Ultra.Clara` (Warm) and
`Telnyx.Ultra.Asher` (Calm), from Telnyx's Ultra voice table. `es-US`: `Polly.Lupe-Neural` and
`Polly.Pedro-Neural`, TeXML's documented Polly format, because Telnyx's documentation publishes no
Telnyx-native Spanish voice id (q1221 keeps that open).

### 6. The catalogue and the CHECKs

`INTEGRATION_PROVIDERS` swaps `sms.twilio` for `sms.telnyx` (`TELNYX_API_KEY`), and
`receptionist.telephony_providers` ships `['telnyx']`. A migration rewrites the two provider-key CHECKs
from the catalogue **plus** the retired `sms.twilio`, so a row an administrator saved stays valid and the
release before this one — which still writes `sms.twilio` — can be rolled back to (`helm rollback` runs no
migration). A stored `receptionist_numbers.provider = 'twilio'` answers 404 at its webhook, as any
unregistered adapter does; no environment has bought one.

### 7. Secrets

The chart's `secretKeys` for the three deployables name the seven `TELNYX_*` keys in place of `TWILIO_*`
(eight for api-core and api-worker since TASK-111c, which adds `TELNYX_ACCOUNT_SID`).
The bootstrap secrets mode no longer asks for any SMS credential: an environment runs without SMS, as it
runs without `SMTP_URL`. `seal-app-secrets.sh <env> --telnyx` merges the real values into the three
existing SealedSecrets, each read at a hidden prompt (`read -s`), shape-checked, written only to the 0700
work directory and sealed `--from-file` — the `--stripe` procedure. No flag moves with this change: phone
verification and Date Mode stay off until the owner's staging acceptance.

## Consequences

- `twilio` leaves `apps/api`'s dependencies; nothing else imported it.
- The CI receptionist spec signs its calls with an Ed25519 pair made up per run, the public half handed to
  `api-core` as `TELNYX_PUBLIC_KEY` — the made-up-credential pattern, with a key nobody keeps.
- The admin and business consoles name Telnyx and its keys.
- Staging acceptance waits for the owner's sealed Telnyx keys: a real OTP SMS, a voice OTP, an inbound
  reply threaded onto a Guest Manager text, and a receptionist call answered end to end.

## Alternatives rejected

- **Keep Twilio as a fallback.** It never sent a message, so a fallback would be untested code holding a
  second vendor's credentials and a second opt-out registry (the registry's header already refused a
  second SMS vendor for that reason). The owner decided against it.
- **Telnyx Call Control (JSON commands) for the receptionist.** It would replace the markup renderer with a
  command client and change how every turn is answered; TeXML keeps the call machine's request-response
  shape, which is what `TelephonyAdapter` was built around.
- **One shared TeXML application for every number.** Its single voice URL would have to work out from `To`
  whether a call is the receptionist's or a tracking number's — one module reading the other's tables.
- **The `telnyx` SDK.** It would be a large dependency for four REST calls and a 40-line signature check that
  `node:crypto` does natively; its verifier's algorithm was read and is reproduced, window included.
