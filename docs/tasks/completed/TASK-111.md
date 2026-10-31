- [x] TASK-111 · 2026-10-26 · AUTH-1 · AUTH-2 · NOT-1 · RST-2 · AIP-1 · INT-1 · RSVP-7 · PRD §12 q1221 (decided), q148, q869, q893, q905, q1204, q1252, q1262 · ADR-175 (supersedes in part ADR-018 §4, ADR-131 §3, ADR-133 §2) · **Telnyx replaces Twilio for SMS, the voice OTP, inbound texts and the AI receptionist; the Twilio adapters and the `twilio` dependency are removed; every `TELNYX_*` is optional.** No flag moved. **Staging acceptance waits for the owner's sealed Telnyx keys** (below).

  ### Decisions applied (owner via the prod operator, 2026-10-26; PRD §12 q1221)
  - Twilio adapters **removed**, not kept as a fallback (Twilio never sent a message).
  - `rtc.twilio` TURN **moot and closed**: ADR-156 replaced the TURN issuers with Jitsi; no TURN code names Twilio (`git grep -i twilio -- apps/api/src/modules/social` is empty; `calls.rtc_provider` is `none | jitsi`).
  - Every `TELNYX_*` optional; api-core, api-worker and notification-worker boot with neither vendor's keys.

  ### What changed
  1. **Docs first:** ADR-175; feature map §22, §23, §36; PRD INT-1, the §11 SMS assumption, q148, q766, q869, q893, q905, q1204, q1221, q1252, q1262; PDD §2, §3, §4 (`ai`), §8.9, §8.11, §12, §21; "Superseded in part" lines on ADR-018/131/133; the ADR index; LOCAL_SETUP, GO-LIVE; `.claude/rules` (api-platform gains the optional-keys / raw-body-signature pattern; api-business-content-search; web-consoles).
  2. **Env** (`packages/config/src/env.schema.ts` `messagingEnv`): `TWILIO_*` gone; `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY` (base64 of 32 bytes), `TELNYX_MESSAGING_PROFILE_ID`, `TELNYX_VOICE_CONNECTION_ID`, `TELNYX_VOICE_FROM_NUMBER` (E.164), `TELNYX_OUTBOUND_VOICE_PROFILE_ID`, `TELNYX_VOICE_WEBHOOK_BASE_URL` (https, no trailing slash) — all `.optional()`. `.env.example` leaves them commented out.
  3. **Shared** `apps/api/src/common/telnyx/`: `verifyTelnyxSignature` (Ed25519 over `` `${telnyx-timestamp}|${raw body}` ``, ±300 s both ways, a 32-byte key and a 64-byte signature, `node:crypto`), `TelnyxApi` (v2 REST over `fetch`, Bearer; errors carry the status and Telnyx's code, never the request), and a TeXML builder with one escaping function.
  4. **SMS + voice OTP** `TelnyxAdapter` (`notification/providers/telnyx-sms.adapter.ts`): `POST /v2/messages` with `messaging_profile_id` and no `from` (number pool); a template's own sender goes as `from`. Voice OTP: `POST /v2/texml/calls/{TELNYX_VOICE_CONNECTION_ID}` with inline `Texml` (said twice, escaped). The log label is `telnyx-voice`. `SmsProviderRegistry`: the console outside production, Telnyx in it, and **unavailable** (`NoProviderConfiguredError`) in production without keys.
  5. **Inbound** `POST /api/v1/webhooks/sms/telnyx` (`TelnyxInboundController`, replaces `/sms/twilio`):
     - 503 without `TELNYX_PUBLIC_KEY`.
     - 403 for a forged, tampered, re-keyed, unsigned or stale delivery.
     - `message.received` goes to `InboundSmsRegistry` keyed by `data.payload.id`. Every other verified event is answered 200 and dropped.
     - `TWILIO_SMS_INBOUND_URL` is gone, because Telnyx does not sign the URL.
  6. **Receptionist + call tracking** `TelnyxVoiceAdapter` (TeXML):
     - Provisioning: one TeXML application per number (`POST /v2/texml_applications`: voice and status URLs, both POSTed, plus the outbound voice profile), then `POST /v2/number_orders` for a number `GET /v2/available_phone_numbers` returned. `providerRef` is `<application>/<E.164>`. An order that fails removes its application.
     - Release: `DELETE /v2/phone_numbers/{id}` (found by `filter[phone_number]`), then the application.
     - A `<Redirect>` follows every `<Gather>`, since Telnyx documents no `actionOnEmptyResult`.
     - Recordings: ref `<AccountSid>/<RecordingSid>` from the signed callback; fetched and deleted at `/v2/texml/Accounts/{account}/Recordings/{sid}.json`. The audio comes from `media_url`, over https only, and the API key is sent only to Telnyx's API host.
     - `TelephonyAdapter.verify` now takes the whole delivery (`url`, `params`, `headers`, `rawBody`).
  7. **Contracts:** `INTEGRATION_PROVIDERS` `sms.twilio` → `sms.telnyx`; `receptionist.telephony_providers` default `['telnyx']`; `receptionist.voices` en-US `Telnyx.Ultra.Clara` / `Telnyx.Ultra.Asher`, es-US `Polly.Lupe-Neural` / `Polly.Pedro-Neural` (TeXML's Polly format, because Telnyx publishes no native Spanish voice id).
  8. **Migration** `1789012710000-TelnyxProvider`:
     - Both provider-key CHECKs are rewritten from the catalogue **plus the retired `sms.twilio`**, so the release before, which still writes it, works after a `helm rollback`.
     - The seeded, never-edited global `receptionist.telephony_providers` and `receptionist.voices` rows move to the new defaults, and back on revert.
     - `down()` refuses while a row names `sms.telnyx`.
     - The CHECK snapshot is updated.
  9. **Consoles:** admin AI ▸ Receptionist/Host, Notifications ▸ SMS and Restaurants ▸ Guest Manager name Telnyx and its keys. Admin e2e updated (`provider-sms.telnyx`, the `telnyx` telephony row, `Telnyx.Ultra.Clara`), and the mobile phone screen's comment.
  10. **Infra:**
      - Chart `secretKeys`: api-core and api-worker get all seven; notification-worker gets `TELNYX_API_KEY` and `TELNYX_MESSAGING_PROFILE_ID`.
      - `seal-app-secrets.sh` asks for no SMS key at bootstrap and gains `--telnyx`, the `--stripe` procedure: held to the cluster, hidden `read -rsp` prompts, shape checks, both-or-neither voice pairs, `--from-file`, strict, merged on copies, committed files written last. Its test is extended.
      - SECRETS.md, `docker-compose.apps.yml`, `fleet-secrets.sh` (skips `TELNYX_*`) and `rehearse.sh`.
      - `ci.yml`: an Ed25519 pair made up per run, the private half in a 0600 file under `RUNNER_TEMP`, the public half as `TELNYX_PUBLIC_KEY`, plus a made-up API key and outbound voice profile and an `.invalid` base.
      - The `TWILIO_*` ciphertexts already in the committed SealedSecrets are now read by nothing. They stay, because every pre-TASK-111 release requires them to boot after a `helm rollback` (prod operator, #165 review, 2026-10-26). Removing them is TASK-111a.
  11. `twilio` 6.1.2 removed from `apps/api`. The lockfile loses only its own entries and its unique transitive ones. pnpm also flipped one unrelated jsdom variant; that line was put back, and `pnpm install --frozen-lockfile` passes.

  ### Telnyx documentation verified (2026-10-25; nothing from memory)
  - Messaging webhooks, the signature, `{timestamp}|{json_payload}`, "more than 5 minutes old", the `message.received` shape, the 2 s / retry policy: https://developers.telnyx.com/docs/messaging/messages/receiving-webhooks
  - Raw bytes, idempotency, "TeXML callbacks can be form-encoded": https://developers.telnyx.com/docs/development/api-fundamentals/webhooks/receiving-webhooks
  - The Node SDK verifier: https://developers.telnyx.com/docs/development/sdk/node/webhooks and the `telnyx@7.28.0` tarball's `src/lib/webhooks.ts` (`TelnyxWebhook.verify`: base64 32-byte key, 64-byte signature, `Math.abs(now - ts) > 300` refused).
  - The webhook event catalogue (TeXML callbacks are `application/x-www-form-urlencoded` with `telnyx-timestamp` / `telnyx-signature-ed25519`; `TexmlGatherWebhook`, `TexmlCallCompletedWebhook`, `TexmlRecordingCompletedWebhook` with UUID `RecordingSid` / `AccountSid`; `inboundMessage`): https://developers.telnyx.com/data/webhook-events.json
  - Send: https://developers.telnyx.com/docs/messaging/messages/send-message and https://developers.telnyx.com/api-reference/messages/send-a-message.md; number pool ("omit the `from` field and specify your `messaging_profile_id`"): https://developers.telnyx.com/docs/messaging/messages/number-pool.md; opt-out: https://developers.telnyx.com/docs/messaging/messages/advanced-opt-in-out.md
  - TeXML: https://developers.telnyx.com/docs/voice/programmable-voice/texml-fundamentals.md, …/texml-instruction-fetching.md (POST sends a form body with `CallSid`, `From`, `To`), …/texml-twiml-compatibility.md, and the verbs …/texml-verbs/{gather,say,dial,hangup,reject,redirect,start,recording,pause}.md
  - Calls: https://developers.telnyx.com/api-reference/texml-rest-commands/create-a-connection-scoped-texml-call.md (`From`, `To`, `Texml`; answers a flat `call_sid`)
  - Recordings: https://developers.telnyx.com/api-reference/texml-rest-commands/fetch-recording-resource.md and …/delete-recording-resource.md
  - Numbers: https://developers.telnyx.com/docs/numbers/phone-numbers/number-search.md, …/number-orders.md, https://developers.telnyx.com/api-reference/phone-number-orders/create-a-number-order.md. Also the SDK's `resources/phone-numbers.ts` (`DELETE /phone_numbers/{id}`; `filter[phone_number]` "requires at least three digits; non-numerical characters return nothing") and `resources/texml-applications.ts` (the create fields, `outbound.outbound_voice_profile_id`).
  - An outbound voice profile is required to dial out: https://support.telnyx.com/en/articles/4374050-configuring-call-control-texml-applications-voice-api
  - Voices: https://developers.telnyx.com/docs/voice/tts/providers/telnyx/ultra.md (`Telnyx.Ultra.Clara` en-US F, `Telnyx.Ultra.Asher` en M); TeXML `<Say>`'s Polly format; https://docs.aws.amazon.com/polly/latest/dg/available-voices.html (es-US Lupe and Pedro have the neural engine).

  ### Evidence
  - **Acceptance evidence: the PR's CI run on the VPS runners** (jeiger-ci / jeiger-ci-b; owner ruling 2026-10-25: no suites on the owner's PC). The run ids are on the PR and in the operator's verdict.
  - Local, lint, typecheck and format only: `pnpm typecheck` 13/13, `pnpm lint` 10/10, `pnpm format:check` clean.
  - Tests added or rewritten (they run in CI):
    - `telnyx-voice.adapter.test.ts`: render, signature, parse, provision and release, a failed order, recordings.
    - `providers.test.ts`: Telnyx SMS and voice; unavailable in production without keys.
    - `guest-operations-controller.test.ts`: forged, tampered, re-keyed, unsigned, stale in either direction, the window's edge, unconfigured, non-reply events.
    - `restaurant.integration.test.ts`: one signed event delivered twice threads **one** Guest Manager text; forged and stale deliveries refused.
    - `telnyx-provider.integration.test.ts`: the migration.
    - `composition-roots.test.ts`: each of api-core, api-worker and notification-worker compiles with no `TWILIO_*` / `TELNYX_*` and reports SMS, the voice OTP and (where it lives) the receptionist unavailable.
    - `env.schema.test.ts`: each of the three parses without either vendor's keys; the public-key shape.
    - `seal-app-secrets.test.ts`: `--telnyx`.
  - `--telnyx` run end to end in `python:3.12-slim` with stub kubectl/kubeseal and a pty, on copies of prod's three manifests:
    - All seven keys: api-core and api-worker +7 lines each, notification-worker +2. Every other line byte-identical, keys sorted, no plaintext in the files or the output.
    - A rerun with three keys rotates exactly those lines.
    - Refused with every file unchanged: half a voice pair, a malformed public key, a skipped required key, a committed file differing from the cluster (no prompt shown), a kubeseal failure, no terminal.
    - Its shape regexes checked in real bash against valid and invalid values.
  - The CI key pipeline (`openssl genpkey -algorithm ed25519` → `pkey -pubout -outform DER | tail -c 32 | base64 -w0`), checked with OpenSSL 3.2.4: 44 characters, 32 raw bytes, and node verifies a signature made with the PEM.

  ### Waits for the owner's sealed Telnyx keys (staging acceptance)
  - A real OTP SMS and a voice OTP delivered on staging.
  - An inbound reply threading onto a Guest Manager text, with the Messaging Profile's webhook pointed at `https://api.staging.jeiger.com/api/v1/webhooks/sms/telnyx`. This is also the first real proof that a Telnyx-signed delivery verifies here.
  - A receptionist call answered end to end. That buys a number (one TeXML application plus an order) and includes a silent turn and a transfer.
  - Not settled by the documentation alone, so checked in that acceptance:
    - that `TELNYX_VOICE_CONNECTION_ID` is the TeXML application id the connection-scoped call takes;
    - that `Telnyx.Ultra.*` voices play in `<Say>`;
    - that a number order activates promptly in the launch countries.
  - Out of scope here: per-country pricing and 10DLC / toll-free sender registration (the owner's, in progress; q1221's open half). es-US receptionist voices stay on Polly through TeXML (q1221).

  ### Prod acceptance (owner, 2026-10-27 → 2026-10-29; the prod operator's read-backs)

  **The owner's ruling, 2026-10-27: no staging for Telnyx.** There is one Messaging Profile, `jeiger-messaging` (number pool, Advanced Opt-Out), whose webhook is `https://api.jeiger.com/api/v1/webhooks/sms/telnyx`. The TeXML application `jeiger-voice-otp` (one US local number in 718, outbound voice profile `jeiger`) has its voice URL at `…/api/v1/webhooks/voice/telnyx/incoming`. So the sealing DRAFT became prod-only, and the "Waits for the owner's sealed Telnyx keys" list above was run on prod, as follows. No flag moved at any step.

  1. **Seal, then A1 + V1 (PR #180, merge `bd51004f`).**
     - The owner ran the acked DRAFT `ops/task-111-telnyx-sealing` @ `ec6fcd6b` (sha256 `264b2b5f…d6c018`) on jeiger-1, against prod on `v0.7.10` (helm rev 14).
     - Lines added: `+    TELNYX_…: Ag…` ×7/7/2. `TWILIO_*` untouched (TASK-111a).
     - A1, from a bundle clone of the merge sha: SealedSecret generations 3/3/4, Synced. Secrets list 7/7/2 `TELNYX_*` names, and the restarted pods carry them (names only, checked by `exec`).
     - V1: `*-config-errors|0` ×3, `inbound-unsigned|403`, `voice-unsigned|403`.
     - A1's first in-loop count read 0 for notification-worker because the controller had not unsealed yet (a race). The re-read gave 2.
  2. **V2a run 1, STOPPED (2026-10-28 22:15–22:32Z): Telnyx answered `401 (10009: Authentication failed)`.**
     - Every OTP SMS job was dead-lettered after 5 attempts (level 50 at 22:15:00Z and 22:29:50Z). The sealed `TELNYX_API_KEY` was a bad key.
     - The voice press reached no Telnyx call: the resend answered 400 about 13 minutes after start, after the 10-minute expiry (no reason was logged), then 429.
     - The operator ruled a reseal, not an R1 revert.
     - Two level-50 health-check lines in that window (21:17:07Z redis, 22:06:30Z postgres timeout) were not Telnyx's.
  3. **Reseal (PR #183, merge `60eceb8f`).**
     - The owner ran the acked DRAFT `ops/task-111-telnyx-sealing` @ `bbf824ea`, file `task-111-telnyx-reseal.blocks.txt`, sha256 `926b4c5a…544102`.
     - P0, on the owner's PC: the new key was read with `read -rs` and sent through `printf '%s'` on stdin. Output: `58` characters, `balance|200`.
     - **Step 4's first attempt was refused, and nothing was written.** Values had been typed at the voice prompts instead of Enter, and the last one failed the `TELNYX_VOICE_WEBHOOK_BASE_URL` shape check (`…; nothing was sealed.`). The second attempt sealed `TELNYX_API_KEY`, `TELNYX_MESSAGING_PROFILE_ID` and `TELNYX_PUBLIC_KEY` only; the four voice keys kept their ciphertext.
     - Step 5: 3/3/2 lines replaced. Every other line is byte-identical to main `b2c1c81a`.
  4. **A1 + V1 after the reseal (2026-10-29 ~03:09–03:13Z).**
     - Checkout `~/jeiger-reseal`, a clone of bundle `jeiger-reseal.bundle`: 60591269 bytes, sha256 `94b0f9f517c380de25df612437b956d98eabcf7075625b1703e43645e9586e98` (`origin/main` + `v0.7.10`; HEAD `60eceb8f`).
     - The three files' sha256 at `60eceb8f`, matched on the node:
       - api-core `9bbf3b71c46b79f57a6fb7e1ef8404a3e6f1af8560c3e2f520fa45cf1893e000`
       - api-worker `1bcf811151fa3939c3194eb7b548de86c4214d3526ab895e91c419de482e0fb5`
       - notification-worker `0026d3ab88567c110911e7529095bf6d63a0a56452c93b3e050abb081eb4fd81`
     - Generations 4/4/5, observed equal, Synced True. Keys 7/7/2.
     - Every api-core, api-worker and notification-worker pod started after the Secret changed (03:08:55–59Z), with 0 restarts.
     - V1: `0/0/0`, `403/403`.
     - The operator's read-back (~03:45Z): 3/2/2 pods, 0 restarts, no level-≥50 line that was not a health check, 0 health failures in 40 minutes. **Accepted.**
  5. **V2a run 2, PH phone start then voice, within 10 min (2026-10-29): BLOCKED ON THE TELNYX GLOBE ROUTE.**
     - The owner was in New York; the handset was in the Philippines, powered on, with signal.
     - `phone/start` at 11:45:22Z answered 200, and the SMS was handed to Telnyx with no 401.
     - Telnyx MDR `4031a187-7aa1-4c4e-a645-d0fbb3fa21f4`: from alpha sender `JEIGER` to PH …70 (MCC 515 / MNC 02, Globe). **Failed, `40008`** ("Undeliverable"; the PH alpha sender waits on the SMART + m360 LOAs the owner sent on 2026-10-28).
     - The status webhooks at 11:45:24Z and 11:45:26Z answered 200.
     - "Call me with the code instead": `phone/resend` (voice) at 11:48:17Z answered 200.
     - Telnyx CDR `a2790502-d38e-11f1-9a4d-02420a210170`: outbound 718 → PH …70, 11:48:19–11:48:45Z, 0 s, **Q.850 cause 20 (subscriber absent)**. The handset never rang.
     - **Ruling out the handset and carrier:** the dialled number is the handset's, and an ordinary US → PH call to it rings. So the failure is on Telnyx's route to Globe PH. The owner emailed Telnyx support citing both records.
     - No 401, no 5xx, no level ≥50. No code entered and no account created.
     - **The operator holds V2a until Telnyx answers. Then a fresh V2a runs, and this entry is amended.**
     - The app keeps no Telnyx delivery state: `TelnyxInboundController` answers every non-`message.received` event 200 and drops it. Delivery states are read in the portal: Debugging ▸ Detail Record Search (Messaging; the JSON tab's `errors`) and Debugging ▸ SIP Call Flow Tool (CDRs).
     - A resend replaces the code (`OtpService.resend` → `replaceCode`), so one challenge cannot prove both an SMS-verified and a voice-verified code.
  6. **V2b, the owner calls the 718 number (2026-10-29): PASS.**
     - Telnyx CDR `8f02625c-d3ac-11f1-9e09-aea86f7993e8`: inbound from US …06, 15:22:31–15:22:37Z, 5 s, Q.850 16.
     - api-core `15:22:32.183Z POST /api/v1/webhooks/voice/telnyx/incoming → 200`, level 30. Header names present: `telnyx-signature-ed25519`, `telnyx-timestamp`, `content-type`, `user-agent`.
     - The caller heard `receptionist.phrases`' `notInService` ("Sorry, this number is not taking calls right now. Goodbye."), because the 718 number belongs to no business, and the call was hung up.
     - **Telnyx signs TeXML voice callbacks with `telnyx-signature-ed25519`, and `verify()` passes on prod.** No per-number URL-secret fallback is needed.
  7. **V2c, one US SMS OTP (2026-10-29): the expected 10DLC block. STOPPED.**
     - The first attempt (15:28Z) never reached api-core; the cause was on the browser side. The owner reran it in a fresh private window.
     - `phone/start` at 15:39:33Z answered 200 ("issued an OTP challenge (register)").
     - Telnyx MDR `4031a188-5107-42e4-a57f-cb35f310f4b4`: from the 718 long code to US …06 (AT&T), sent 15:39:37Z. **Failed at 15:39:38Z: `errors: ["40010"]`, `10dlc_registered: false`.** 40010 is "Not 10DLC registered": "Sending number lacks 10DLC campaign registration" (https://developers.telnyx.com/docs/messaging/messages/error-codes).
     - The status webhook at 15:40:28Z answered 200.
     - No retry, and no 10DLC, number or sender change.
     - No 401, no 5xx, no level ≥50 (api-core ×3, api-worker ×2, notification-worker ×2, 14:30–15:41Z). No code entered and no account created.
     - **Owner ruling, 2026-10-29, verbatim:** "US SMS is DEFERRED until the Jeiger EIN application is complete and 10DLC has been applied for with Telnyx. Do not register, buy numbers, or change any sender or config." Recorded as PRD §12 q1340.
  8. **V2d, PH SMS via the alpha sender `JEIGER`:** pending Telnyx's confirmation of the SMART + m360 LOAs.
     - **Telnyx support, 2026-10-31 (via the prod operator): `JEIGER` is still pending.** Telnyx gave no per-carrier status (SMART, Globe, DITO) and no date.
     - This explains the `40008` on MDR `4031a187-7aa1-4c4e-a645-d0fbb3fa21f4` (run 2 above): the alpha sender was not active yet.
     - **Every PH SMS test is HELD.** No sender, messaging-profile or config change.
     - Once Telnyx confirms activation: one Globe number first, then the other carriers.

  Found during V2 and handled separately:
  - The web resend form sent no CAPTCHA while `otp_resend` is in `security.captcha_required_on`. Fixed in PR #186 (its test failed on main in run 40885228374).
  - The mobile gap and the web widget reset are TASK-111b.

  Original entry, as it was open:

  > TASK-111 · PDD §12 · AUTH-1 · NOT-1 · RST-2 · AIP-1 · PRD §12 q1221 · ADR-120 · **Switch the SMS/voice provider from Twilio to Telnyx (owner, 2026-10-15).** Why: cost. Comparison pages list Telnyx US outbound SMS at about $0.004/segment against Twilio's ~$0.0079–0.0083; carrier surcharges apply to both (q1221). **Before code:** read Telnyx's official docs and pricing for each launch country and record what was verified: Messaging Profiles (the Messaging Service equivalent), webhook signature verification, Call Control/TeXML for voice, TTS voices, sender registration (10DLC/toll-free). Never rely on memorised signatures. **Docs first** (CLAUDE.md order): feature map §36 (Integrations & API Administration), PRD (`AUTH-1`, `RST-2`, `AIP-1` text and q148/q869 mentions), PDD §12, an ADR superseding the Twilio parts of ADR-018/131/133. **Scope:** (1) `TelnyxSmsAdapter` behind `SmsProvider` (`sms-provider.registry.ts`), OTP + `business.guest_text`; (2) voice OTP fallback (`voice-otp.service.ts`); (3) inbound SMS: `POST /api/v1/webhooks/sms/telnyx` with Telnyx's signature check, replacing `twilio-inbound.controller.ts`; (4) AI receptionist `TelephonyAdapter` (`telephony/twilio-voice.adapter.ts` → a Telnyx adapter; `receptionist.voices` remapped off Polly) and the call-tracking webhooks (`webhooks/voice/:provider/tracking/:event`); (5) env: `TELNYX_*` in `packages/config/src/env.schema.ts`, and the `TWILIO_*` keys stop being **required** (api-core must boot without them); (6) contracts: `INTEGRATION_PROVIDERS`, `config-keys.ts` (`receptionist.telephony_providers`…), notification templates; admin/business consoles that name Twilio; (7) infra: chart `secretKeys`, `seal-app-secrets.sh` + its test, `SECRETS.md`, `docker-compose.apps.yml`, `.env.example`, `fleet-secrets.sh`, `ci.yml`; the made-up-credential e2e pattern (memory: test-only provider env) carried over. **Open (q1221):** whether the Twilio adapters stay as a fallback or are removed; whether `rtc.twilio` TURN (q1062 area) goes too. **Acceptance:** a Telnyx test-account OTP SMS and voice OTP delivered on staging; an inbound reply threads onto the Guest Manager text; a forged inbound webhook refused; receptionist call answered end-to-end on staging; api-core boots with no `TWILIO_*`; `pnpm lint typecheck test`, the notification/receptionist integration suites and the affected Playwright specs green. Blocks Phase-5 wave b on prod only in that wave b now waits for Telnyx keys instead of Twilio's (q1204). **Before code (prod operator's notes on #61):** (a) **`TELNYX_*` are optional, like every other provider key**: a provider without its secret resolves as unavailable, not as a boot failure. `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_MESSAGING_SERVICE_SID` are required today (`packages/config/src/env.schema.ts:270-272`); swapping them for required `TELNYX_*` keys would fail api-core's boot on prod until the keys were sealed. Acceptance adds: api-core boots with neither `TWILIO_*` nor `TELNYX_*` set, and SMS reports unavailable. (b) **Webhook acceptance covers replay and idempotency, not only forgery:** a correctly signed delivery whose timestamp is outside the tolerance window is refused, and the same event delivered twice threads one Guest Manager message; the header names and the tolerance come from Telnyx's docs, not from memory. (c) **Sequencing:** TASK-111's code does not ride `v0.6.0`; it lands after the first prod release unless it is merged and green before the tag, and nothing in it may change what `v0.6.0`'s prod needs. **Owner (2026-10-16, q1221):** `v0.6.0` launches with SMS unavailable; phone verification and Date Mode stay off until TASK-111 and the Telnyx keys; the owner starts Telnyx sender registration now.
