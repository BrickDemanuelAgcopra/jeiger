# `ai/receptionist` — the AI Receptionist / Host

**PRD:** `AIP-1` (P2, paid add-on) · **Implemented by:** P99a · TASK-099a (API core) — Host skills
TASK-099b, dashboard TASK-099c, Super Admin TASK-099d · **Source of truth:** feature map §23, PDD §8.11,
ADR-133 · **Open questions:** PRD §12 q890–q895

A business gets a dedicated number (or forwards its line to one); the AI answers it, 24/7 or only after
hours, in the business's languages and voice: FAQ/RAG answers grounded in the listing, lead questions,
messages, transfers, texted links, recording, transcription and an AI summary, with spam filtering and a
retention clock.

## How a call runs

```
provider ──POST /webhooks/voice/:provider/:event──▶ ReceptionistWebhookController
            (verify signature, parse → TelephonyEvent)
                                      │
                                      ▼
                          ReceptionistCallService.handle
   incoming: number → settings + owner's can('receptionist') → spam → forward? → opening
   turn:     model (receptionist.turn_prompt_key, as the owner, raced) → skill? → receptionistStep
   dial:     receptionistStep
   status:   end the row once → tell the owner of a message/lead → summary job (unrecorded)
   recording:store the RE… id → summary job
                                      │
                                      ▼
                     adapter.render(CallAction[]) → TwiML back to the provider
```

The machine (`receptionistOpening`, `receptionistForward`, `receptionistStep`) is pure and lives in
`@jeiger/contracts/receptionist.ts`; this folder is the impure half.

## Files

| File                                 | What                                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `receptionist.module.ts`             | The module (api-core and api-worker)                                                            |
| `receptionist-jobs.module.ts`        | The `receptionist` queue's worker and the retention scheduler (api-worker only)                 |
| `receptionist.controller.ts`         | `/businesses/:id/receptionist` — settings, catalogue (P99c), number, call log, block, analytics |
| `receptionist-webhook.controller.ts` | `/webhooks/voice/:provider/:event`                                                              |
| `admin-receptionist.controller.ts`   | `/admin/ai/receptionist` (P99d) — provider readiness and two counts, no business named          |
| `receptionist-call.service.ts`       | The call flow, webhook by webhook                                                               |
| `receptionist-settings.service.ts`   | Settings, the dedicated number                                                                  |
| `receptionist-call-log.service.ts`   | The log, one call, block/unblock, figures                                                       |
| `receptionist-records.service.ts`    | Transcription + summary, the retention sweep                                                    |
| `receptionist-access.service.ts`     | The owner's `can('receptionist')`                                                               |
| `receptionist-skill.registry.ts`     | What other modules let a call do (provided by `AiModule`)                                       |
| `telephony/telephony.port.ts`        | `TelephonyAdapter`, `TelephonyRegistry`                                                         |
| `telephony/twilio-voice.adapter.ts`  | Twilio Programmable Voice                                                                       |
| `receptionist.store.ts`              | SQL over the four tables                                                                        |

## Rules this folder keeps

- **The model proposes, the machine decides**, and every failure is spoken — never silence.
- **The owner's plan** is asked at every call, every settings write that switches it on, every number bought.
- **A caller's number is sealed**; blocking stores only its blind index; the model never sees it.
- **Recordings stay at the provider** and are deleted there by the retention sweep; audio is never stored.
- **Both prompts ship unregistered.**
- A skill's owner validates the model's input and answers in the caller's language.
- **Host mode (P99b, ADR-134)** is the first skill owner: `modules/restaurant/host/host-skills.ts` registers
  seven `host.*` skills. The turn prompt's `{{today}}` (the listing's local date and English weekday) is there
  so a model can turn "tomorrow" into a skill's `date`.
