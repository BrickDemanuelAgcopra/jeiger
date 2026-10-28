# ADR-133 — The AI Receptionist / Host: a call is a pure state machine, the model proposes, a provider renders

- **Status:** Accepted
- **Superseded in part by:** [ADR-175](ADR-175-telnyx-sms-and-voice.md) — §2's adapter only:
  Telnyx TeXML replaces `TwilioVoiceAdapter` (TASK-111). The registry, the port and the webhook route stand.
- **Date:** 2026-09-29
- **Task:** P99a · TASK-099a
- **Refs:** PRD `AIP-1`, `AI-1`, `TAX-4`, `PLAN-1`, `AUTH-6`, `ANA-1` · feature map §23, §29, §33, §34, §40 ·
  PDD §4 (`ai`), §8.11, §21 · ADR-034 (the AI engine), ADR-089 (reservations; "finishing is never gated"),
  ADR-091 (grounded answers), ADR-131 (`InboundSmsRegistry`, the configured signed URL) · PRD §12
  q890–q895 (and q541, q543, q868)

## Context

Feature map §23 has two rows. The first: "AI answers calls 24/7 / after hours, dedicated number, forwarding,
custom greeting, agent name, voice, FAQ/RAG answers, project questions, lead qualification, message taking,
transfer, spam filtering, recording, transcription, AI summary, SMS appointment/takeout link, call analytics,
multiple languages", with a Super Admin column of "Subscription eligibility, telephony provider, voice
catalog, RAG/LLM config, retention/security, analytics". The second is Host mode — reservations, the
waitlist, the current wait, dietary questions — integrated with the Guest Manager. PRD `AIP-1` calls it a
paid add-on; `PLAN-1` lists an "AI Receptionist/Host" plan; the catalogue already had the `receptionist`
feature key (business, gated by `permission.reservation.manage`) and nothing else — no module, no table, no
provider, no flag. The acceptance is "call-flow tests with mocked telephony/LLM; retention job test".

TASK-099 is split like TASK-097 and TASK-098: **099a** the API core (this ADR), **099b** Host mode (the
restaurant's skills), **099c** the dashboard console, **099d** the Super Admin AI ▸ Receptionist/Host.

## Decision

### 1. The call is a pure machine over provider-neutral actions

A phone call arrives as webhooks — incoming, a caller turn (speech, keys or silence), a transfer result, the
end, a recording. `@jeiger/contracts` holds `receptionistOpening`, `receptionistForward` and
`receptionistStep`: pure functions from the call's stored state and one event to a list of `CallAction`s
(`say`, `gather` speech|dtmf, `dial`, `record`, `hangup`, `reject`), the next state and the effects to record
(a message, lead answers, a link to text, a skill used, a transfer). Every transition is a unit test with no
network, and a second vendor renders the same actions.

**The model proposes; the machine decides.** One turn asks the turn prompt about one utterance and parses a
strict `ReceptionistTurn` — `reply` plus one of a closed set of actions. A transfer with no transfer number
becomes a message; a link the business has not set, or a skill it does not have, becomes "I can't do that by
phone"; a model that is off, unregistered, refused, slower than `receptionist.turn_timeout_ms` or answering
prose asks the caller for a message. **A caller is never left in silence.** The fixed sentences between the
business's greeting and the model's replies are `receptionist.phrases` per language (exact tag → subtag →
`en`), so a market is added without a deploy.

### 2. Telephony is a registry; Twilio is the one adapter

`TelephonyRegistry` = registered adapters ∩ `receptionist.telephony_providers` (the `OrderingRegistry`
shape). An adapter provisions and releases a number, verifies a webhook, reads it into a `TelephonyEvent`,
renders actions, and fetches and deletes a recording. `TwilioVoiceAdapter` uses the installed SDK:
`VoiceResponse` (which escapes every string, so a model's reply can say anything and add nothing to the
flow), `validateRequest` over a URL rebuilt from `TWILIO_VOICE_WEBHOOK_BASE_URL` plus the request's own
query string (the P97b rule — the request's host is not what was signed), `availablePhoneNumbers(country)
.local.list` + `incomingPhoneNumbers.create`, `<Start><Recording>`, and the REST API for a recording by its
`RE…` id — never a URL a webhook carried. A number keeps answering through the adapter that sold it even
after the provider list changes.

`POST /webhooks/voice/:provider/:event` is `@Public()`, waived `signed-callback`, 404/503/403/400 before any
row is read, and logs ids only.

### 3. The add-on is asked of the owner, at every act — including every call

`receptionist` is sold to the business and exercised by its front of house, who hold no plan (q868). So
`ReceptionistAccess` asks the **owner's** `can('receptionist')` with the listing's categories (`TAX-4`) and
country, and `can()` step 1 is a new flag, `ai_receptionist` (off, `gates: ['receptionist']`). It is asked
on saving settings that switch it on, on buying a number, and **on every incoming call**: a lapsed add-on or
a flag switched off makes the next call hear "not taking calls" (recorded as `refused`), rather than the
next deploy. The two dashboard routes that use what the add-on sells carry `@Requires('receptionist')`;
switching off, releasing the number, reading the call log and blocking a caller are never gated
(ADR-089 §2).

### 4. Host mode and anything else a call can _do_ is a skill registry

The receptionist lives in `modules/ai`; a restaurant's book lives in `modules/restaurant`.
`ReceptionistSkillRegistry` (provided by the `@Global()` `AiModule`, dependency-free) takes skills a module
registers in its `onModuleInit`: a key, a line the model reads, `availableFor(business)`, and `run(input,
call)`, which must validate the model's input as untrusted and answer in the call's language. P99a ships the
registry with no skill; P99b's Host skills are its first contributors. The receptionist never reads the
owner's tables.

### 5. What is kept, sealed, and for how long

The caller's number and the transfer number are sealed through `CONTACT_VAULT` (two new fields); the spam
check counts by blind index and the block list stores only the index. The live conversation (`state`'s
history), the message, lead answers, transcript and summary are plaintext, like guest texts, and bounded by
`receptionist.retention`: after `recordingDays` (30) the recording is deleted **at the provider** — the only
copy; JEIGER never stores audio — and after `transcriptDays` (90) the words and the number are erased and the
row stays as a count (`redacted_at`). A `receptionist` BullMQ queue in `api-worker` runs the nightly sweep and
the per-call summary (transcription through `AI_ENGINE.transcribe` gated `receptionist` on the owner, then
`receptionist.summary_prompt_key`; an AI refusal is final, a fetch failure is retried). Both prompts ship
**unregistered**, so a fresh deployment sends no caller's words anywhere.

### 6. Where it lives

PDD §4 gives no module a phone line. It lives at `modules/ai/receptionist` as its own Nest module —
`ai` owns "speech" and `AI-1` administers the receptionist (§40 AI ▸ Receptionist/Host) — and reaches the
engine only through `AI_ENGINE`, as every other caller does (q890).

## Consequences

- A call is answered, refused or rejected on the first webhook in every configuration, and every path is a
  unit test through the real `AiService` with a fake telephony adapter.
- A business's number is bought only with the add-on and a country, once (a unique index; a lost race gives
  the second number back at once), with an `Idempotency-Key`.
- An account's erasure cannot reach a call it made — a caller is a number, never an account (P81/P97b's
  position) — which is why retention erases everybody's words on a clock; staff attribution is forgotten.
- Host mode, the console and the admin screens are 099b–d; until 099b a Host-shaped request is "I can't do
  that by phone" and becomes a message.
- Open: q890 placement, q891 prompts and model contract, q892 limits, q893 languages/voices, q894 spam and
  withheld numbers, q895 retention and plaintext words.

## References

`packages/contracts/src/receptionist.ts`; `apps/api/src/modules/ai/receptionist/**`;
`apps/api/src/migrations/1789009200000-CreateReceptionist.ts`,
`1789009210000-ReceptionistNotificationCopy.ts`; `apps/api/test/modules/ai/receptionist/*.test.ts`;
`apps/api/test/integration/receptionist.integration.test.ts`.
