- [x] TASK-111c · 2026-10-29 · AUTH-2 · AUTH-1 · PRD §12 q1221 · ADR-175 §4 (amended) · **The voice OTP rings for `notification.voice_otp_ring_seconds` (default 60) through Telnyx's account-scoped TeXML Calls endpoint.** No flag moved. **Prod acceptance waits for `TELNYX_ACCOUNT_SID` to be sealed and a release containing this to be deployed** (below).

  ### Why (prod operator's ruling, option (a), 2026-10-29)
  - V2a of TASK-111: the voice OTP to a Globe Philippines handset (CDR `a2790502-d38e-11f1-9a4d-02420a210170`) ended with Q.850 cause 20 and never rang.
  - Telnyx support's trace: the first international carrier on the Globe path answered `480 Temporarily Not Available` / cause 20 after ~26 s. The automatic failover to the second carrier was then cancelled at the ~30 s dial timeout. Caller ID and the route list were fine.
  - Their advice: raise the ring timeout to 60 s.
  - The connection-scoped `POST /v2/texml/calls/{connection_id}` documents only `From`, `To`, `Texml`, `Url` and `Method`, with no timeout. The account-scoped `POST /v2/texml/Accounts/{account_sid}/Calls` has `Timeout`: integer, min 5, max 120, default 30.

  ### Telnyx documentation verified (2026-10-29; nothing from memory)
  - https://developers.telnyx.com/api-reference/texml-rest-commands/initiate-an-outbound-call.md and https://developers.telnyx.com/api-reference/texml-rest-commands/create-a-connection-scoped-texml-call.md, read in the OpenAPI they are published from (https://raw.githubusercontent.com/team-telnyx/openapi/master/openapi/spec3.json).
  - **`account_sid`:** "The UUID of the Telnyx account that owns the resource … It must match the account that owns the API key used to authenticate the request, otherwise the endpoint returns `404`. The same value is sent as `AccountSid` in TeXML webhooks."
    - No documented API returns it from what JEIGER seals: `UserBalance` and `TexmlApplication` carry no account field.
    - It is an identifier, not a credential.
  - **`ApplicationSid` is required:** "the numeric ID of one of your TeXML Applications". That is `TELNYX_VOICE_CONNECTION_ID`, already sealed.
  - **The request body** is a `oneOf`: "With URL", **"With TeXML"** (needs `Texml`, forbids `Url`), and "Application Default". Inline `Texml` is accepted unchanged.
  - **`From` / `To`** mean the same on both endpoints. `StatusCallback` exists only on the account-scoped one; it is not used.
  - **The response (`InitiateCallResult`)** is documented as `{ from, to, status }`, with no call id. The owner accepted this on 2026-10-29 ("Ok go ahead", with the new `TELNYX_ACCOUNT_SID`); it goes to the prod operator with this PR. The voice OTP's `notification_log` row carries no provider id, and the call is found in the CDRs by time and number. A `call_sid`, if Telnyx sends one anyway, is still kept.

  ### What changed
  1. **`TelnyxAdapter.call`** (`notification/providers/telnyx-sms.adapter.ts`): `POST /v2/texml/Accounts/{TELNYX_ACCOUNT_SID}/Calls` with `ApplicationSid`, `From`, `To`, `Texml` and `Timeout`.
     - `canCall()` also needs `TELNYX_ACCOUNT_SID`.
     - Without it, `call()` throws the existing "not set … unavailable" error. There is no fallback to the connection-scoped call.
  2. **`VoiceOtpService`** reads `notification.voice_otp_ring_seconds` from `ConfigStore` on every call and passes it as `OutboundVoice.ringSeconds`.
  3. **Contracts:** `notification.voice_otp_ring_seconds`, `z.int().min(5).max(120)`, default 60, scope `global`; PDD §21 row.
     - **No migration.** `ConfigStore` falls back to the catalogued default when no row exists, and `db:seed`'s `insertConfigDefaults` adds the row (`ON CONFLICT DO NOTHING`), as for every other key.
     - The release before never reads the key, so a `helm rollback` is unaffected.
  4. **Env:** `TELNYX_ACCOUNT_SID`, optional, shaped as a UUID (`packages/config/src/env.schema.ts`); `.env.example`.
  5. **Infra:**
     - The chart's `secretKeys` for api-core and api-worker gain `TELNYX_ACCOUNT_SID` (8/8/2).
     - `seal-app-secrets.sh --telnyx` asks for it after the caller id. Its shape is the env schema's UUID.
     - A voice pair given without it in the same run is refused, with nothing sealed. The account given alone completes a pair already sealed.
     - `SECRETS.md` updated.
  6. **Docs:** ADR-175's table, §4 (amended) and §7.

  ### Evidence
  - **Acceptance evidence: the PR's CI run on the VPS runners.** No suites run on the owner's PC. Local checks: lint, typecheck and format only.
  - Tests (they run in CI):
    - `providers.test.ts`: the account-scoped URL, `ApplicationSid`, inline `Texml` with no `Url`, `Timeout` 60 and an override, no call with the account unset (and no request made), and the registry with all four voice keys.
    - `voice-otp.test.ts`: the ring time is read from `notification.voice_otp_ring_seconds` per call and passed through, with 60 by default in the fake.
    - `config-keys.test.ts`: the default of 60; 5, 60 and 120 accepted; 4, 121, 0, −1, 60.5, `'60'` and `null` refused.
    - `seal-app-secrets.test.ts`: the new key is in the voice list and the chart's api-core/api-worker `secretKeys`, it has a shape, and a pair without it is refused.

  ### Waits for (in order; each step on the prod operator's word)
  1. This PR merges.
  2. **A DRAFT reseal block** is acked by the prod operator: the acked #183 flow plus the one new prompt.
  3. The owner seals `TELNYX_ACCOUNT_SID` into api-core and api-worker, then the sealed-manifest PR, the apply and the restart.
  4. A release containing this PR reaches prod.
  5. **V2a voice re-test** from a fresh `phone/start` (no replay), with the CDR showing the ring time.
     - Steps 3 and 4 may land in either order. The voice OTP is offered only once all four keys are present, so if the release lands first, "Call me with the code instead" stays hidden until the account is sealed.
  6. PH SMS stays held until Telnyx confirms the `JEIGER` alpha sender (alpha_sender_id@telnyx.com).
