/**
 * A call to a business's AI receptionist, webhook by webhook (P99a · `AIP-1`;
 * feature map §23; ADR-133 §1).
 *
 * The provider tells us four things — a call arrived, the caller said
 * something (or pressed a key, or said nothing), a transfer rang out, the call
 * ended — plus one more when a recording is ready. Each is answered with
 * provider-neutral `CallAction`s from the contracts' pure machine
 * (`receptionistOpening`, `receptionistStep`), rendered by the adapter that
 * called. This service is the impure half: it reads the settings, asks the
 * owner's `can()`, filters spam, runs the model and the skills, texts links,
 * stores the machine's position and tells the business.
 *
 * ## Nothing here may leave a caller in silence
 *
 * A call that cannot be served is **spoken to**: an unknown number, a
 * receptionist switched off, an add-on lapsed or the `ai_receptionist` flag
 * off all hear `notInService` and are hung up (the call is still recorded, as
 * `refused`, so the business can see what it missed). A model that is off,
 * unregistered, refused, slow or answers prose makes the machine ask for a
 * message. A skill that throws is "I can't do that by phone".
 *
 * ## Two webhooks for one call race on a version
 *
 * The model call happens **outside** any transaction (up to
 * `receptionist.turn_timeout_ms`, which no row lock should be held for); the
 * turn is written with `version = version + 1 WHERE version = <read>`, and a
 * turn that loses answers with whatever the winner stored. A redelivered
 * `incoming` finds its row by the unique provider call id and gets the same
 * answer again.
 *
 * ## What the model is shown
 *
 * The listing's own public words (`BUSINESS_QA.grounding` — no owner, no
 * address of a person), the few FAQ entries closest to what was said
 * (`selectFaq`), the lead questions, the links and skills this business has,
 * the call's recent turns and the utterance. Never the caller's number.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  mergeLeadAnswers,
  hostToday,
  parseReceptionistTurn,
  phraseFor,
  receptionistForward,
  receptionistOpening,
  receptionistOutcomeOf,
  receptionistSpamVerdict,
  receptionistStep,
  receptionistVoiceIdFor,
  selectFaq,
  type CallAction,
  type ReceptionistEvent,
  type ReceptionistFlowContext,
  type ReceptionistHistoryEntry,
  type ReceptionistLanguage,
  type ReceptionistOutcome,
  type ReceptionistSettingsWrite,
  type ReceptionistSkillResult,
  type ReceptionistStepResult,
  type ReceptionistTurn,
} from '@jeiger/contracts';

import {
  BUSINESS_OPEN_STATE,
  type BusinessOpenStatePort,
} from '../../business/hours/business-open-state.port.js';
import {
  BUSINESS_QA,
  type BusinessQaGrounding,
  type BusinessQaPort,
} from '../../business/qa/business-qa.port.js';
import type { ServiceProviderFacts } from '../../business/service-providers/service-providers.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { AI_ENGINE, type AiEnginePort } from '../ai.port.js';
import { ReceptionistAccess } from './receptionist-access.service.js';
import { ReceptionistSettingsService } from './receptionist-settings.service.js';
import {
  ReceptionistSkillRegistry,
  type ReceptionistSkill,
} from './receptionist-skill.registry.js';
import { RECEPTIONIST_QUEUE, RECEPTIONIST_SUMMARY_JOB, summaryKey } from './receptionist.jobs.js';
import { ReceptionistStore, type ReceptionistCallRow } from './receptionist.store.js';
import type {
  RenderedResponse,
  TelephonyAdapter,
  TelephonyEvent,
} from './telephony/telephony.port.js';

const HOUR_MS = 3_600_000;
const FALLBACK_LOCALE = 'en-US';

@Injectable()
export class ReceptionistCallService {
  private readonly logger = new Logger(ReceptionistCallService.name);

  constructor(
    private readonly store: ReceptionistStore,
    private readonly settings: ReceptionistSettingsService,
    private readonly access: ReceptionistAccess,
    private readonly skills: ReceptionistSkillRegistry,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
    private readonly queues: QueueService,
    private readonly events: EventBusPublisher,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Inject(BUSINESS_QA) private readonly businesses: BusinessQaPort,
    @Inject(BUSINESS_OPEN_STATE) private readonly openState: BusinessOpenStatePort,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /** One verified webhook, answered in the provider's own markup. */
  async handle(
    adapter: TelephonyAdapter,
    event: TelephonyEvent,
    callId: string | null,
    now = new Date(),
  ): Promise<RenderedResponse> {
    switch (event.type) {
      case 'incoming':
        return this.incoming(adapter, event, now);
      case 'turn':
      case 'dial':
        return this.turn(adapter, event, callId, now);
      case 'status':
        await this.ended(adapter, event, now);
        return adapter.render([], { callId: null, voiceFor: () => undefined });
      case 'recording':
        await this.recorded(adapter, event);
        return adapter.render([], { callId: null, voiceFor: () => undefined });
    }
  }

  /* ------------------------------------------------------------ incoming */

  private async incoming(
    adapter: TelephonyAdapter,
    event: Extract<TelephonyEvent, { type: 'incoming' }>,
    now: Date,
  ): Promise<RenderedResponse> {
    const phrases = await this.config.get('receptionist.phrases');
    const number = await this.store.liveNumberByE164(event.to);
    if (number === null || number.provider !== adapter.name) {
      // Nobody's number (released, or never ours): say so, keep nothing.
      return adapter.render(notInService(phrases, FALLBACK_LOCALE), {
        callId: null,
        voiceFor: () => undefined,
      });
    }

    const businessId = number.businessId;
    const [{ settings }, facts] = await Promise.all([
      this.settings.effective(businessId),
      this.access.facts(businessId),
    ]);
    const voiceFor = await this.voiceFor(settings, adapter.name);
    const sealed =
      event.from === null ? null : this.vault.seal('receptionist_calls.caller_phone', event.from);
    const open = async (
      step: { actions: readonly CallAction[]; state: ReceptionistStepResult['state'] | null },
      status: 'in_progress' | 'completed',
      outcome: ReceptionistOutcome | null,
    ): Promise<RenderedResponse> => {
      const { row } = await this.store.openCall({
        businessId,
        numberId: number.id,
        provider: adapter.name,
        providerCallId: event.callRef,
        callerPhoneEncrypted: sealed?.envelope ?? null,
        callerIndex: sealed?.index ?? null,
        status,
        outcome,
        language: step.state?.language ?? settings.locale,
        state: step.state,
        lastActions: step.actions,
        startedAt: now,
      });
      // A redelivered webhook gets the answer the first delivery stored.
      return adapter.render(row.lastActions, { callId: row.id, voiceFor });
    };

    if (!settings.enabled || !(await this.access.allows(facts))) {
      return open(
        { actions: notInService(phrases, settings.locale), state: null },
        'completed',
        'refused',
      );
    }

    // TASK-334: a plan that meters minutes and has none left does not answer
    // until the period turns. The dashboard says why (`GET …/receptionist/minutes`).
    if ((await this.access.minutes(facts)).over) {
      return open(
        { actions: notInService(phrases, settings.locale), state: null },
        'completed',
        'refused',
      );
    }

    const rules = await this.config.get('receptionist.spam');
    const verdict = receptionistSpamVerdict({
      withheld: sealed === null,
      blocked: sealed !== null && (await this.store.isBlocked(businessId, sealed.index)),
      callsInLastHour:
        sealed === null
          ? 0
          : await this.store.callsFromSince(
              businessId,
              sealed.index,
              new Date(now.getTime() - HOUR_MS),
            ),
      rules,
    });
    if (verdict !== null) {
      return open({ actions: [{ type: 'reject' }], state: null }, 'completed', 'spam');
    }

    const context = await this.flowContext(settings, facts, 0);
    const forward =
      settings.mode === 'after_hours' && (await this.openState.isOpenAt(businessId, now)) === true
        ? receptionistForward(context)
        : null;
    if (forward !== null) return open(forward, 'in_progress', 'forwarded');
    return open(receptionistOpening(context), 'in_progress', null);
  }

  /* ---------------------------------------------------------------- turns */

  private async turn(
    adapter: TelephonyAdapter,
    event: Extract<TelephonyEvent, { type: 'turn' | 'dial' }>,
    callId: string | null,
    now: Date,
  ): Promise<RenderedResponse> {
    const hangUp = adapter.render([{ type: 'hangup' }], {
      callId: null,
      voiceFor: () => undefined,
    });
    const row = callId === null ? null : await this.store.callById(callId);
    if (row === null || row.provider !== adapter.name || row.state === null) return hangUp;
    if (row.status === 'completed' || row.state.phase === 'ended') return hangUp;

    const [{ settings }, facts] = await Promise.all([
      this.settings.effective(row.businessId),
      this.access.facts(row.businessId),
    ]);
    const voiceFor = await this.voiceFor(settings, adapter.name);
    const elapsedSeconds = Math.max(
      0,
      Math.floor((now.getTime() - row.startedAt.getTime()) / 1000),
    );
    const context = await this.flowContext(settings, facts, elapsedSeconds);

    const machineEvent = await this.eventFor(row, event, settings, facts, now);
    const step = receptionistStep(row.state, machineEvent.event, context);
    const effects = step.effects;

    const callerNumber = this.callerNumberOf(row);
    let links = [...row.links];
    if (effects.link !== undefined) {
      const sent = await this.textLink(row, effects.link, {
        settings,
        facts,
        callerNumber,
        language: step.state.language,
        skillResult: machineEvent.skillResult,
      });
      if (sent) links = [...new Set([...links, effects.link])];
    }

    const record = {
      turns: step.state.turns,
      message: effects.message ?? row.message,
      lead: effects.lead === undefined ? row.lead : mergeLeadAnswers(row.lead, effects.lead),
      links,
      skills:
        effects.skill === undefined ? row.skills : [...new Set([...row.skills, effects.skill])],
      transferred: row.transferred || effects.transferred === true,
    };
    const stillForwarded =
      row.outcome === 'forwarded' &&
      effects.forwardUnanswered !== true &&
      row.state.phase === 'forwarding';
    const outcome: ReceptionistOutcome = stillForwarded
      ? 'forwarded'
      : receptionistOutcomeOf(record);

    const written = await this.store.advanceCall(row.id, row.version, {
      state: step.state,
      language: step.state.language,
      lastActions: step.actions,
      outcome,
      callerName: effects.callerName ?? row.callerName,
      message: record.message,
      lead: record.lead,
      links: record.links,
      skills: record.skills,
      transferred: record.transferred,
    });
    if (!written) {
      // Another delivery of this call's webhook won; answer as it did.
      const current = await this.store.callById(row.id);
      return adapter.render(current?.lastActions ?? [{ type: 'hangup' }], {
        callId: row.id,
        voiceFor,
      });
    }
    return adapter.render(step.actions, { callId: row.id, voiceFor });
  }

  /** What the webhook means to the machine, the model and skill already asked when it is speech. */
  private async eventFor(
    row: ReceptionistCallRow,
    event: Extract<TelephonyEvent, { type: 'turn' | 'dial' }>,
    settings: ReceptionistSettingsWrite,
    facts: ServiceProviderFacts | undefined,
    now: Date,
  ): Promise<{ event: ReceptionistEvent; skillResult: ReceptionistSkillResult | null }> {
    if (event.type === 'dial') {
      return { event: { type: 'dial', answered: event.answered }, skillResult: null };
    }
    if (event.digits !== null && row.state?.phase === 'language') {
      return { event: { type: 'digits', digits: event.digits }, skillResult: null };
    }
    const text = event.speech?.trim() ?? '';
    if (text.length === 0) return { event: { type: 'silence' }, skillResult: null };

    const state = row.state;
    if (state?.phase !== 'conversation') {
      return { event: { type: 'speech', text, turn: null }, skillResult: null };
    }
    const available = await this.skills.availableFor(row.businessId);
    const turn = await this.decide(
      row,
      settings,
      facts,
      state.language,
      state.history,
      text,
      available,
      now,
    );
    let skillResult: ReceptionistSkillResult | null = null;
    if (turn?.action === 'skill' && turn.skill !== undefined) {
      skillResult = available.some((skill) => skill.key === turn.skill?.key)
        ? await this.skills.run(turn.skill.key, turn.skill.input, {
            callId: row.id,
            businessId: row.businessId,
            language: state.language,
            callerNumber: this.callerNumberOf(row),
            now,
          })
        : null;
    }
    return { event: { type: 'speech', text, turn, skillResult }, skillResult };
  }

  /**
   * Ask the turn prompt about one utterance. Every failure is `null`, which
   * the machine turns into "please leave a message".
   */
  private async decide(
    row: ReceptionistCallRow,
    settings: ReceptionistSettingsWrite,
    facts: ServiceProviderFacts | undefined,
    language: string,
    history: readonly ReceptionistHistoryEntry[],
    utterance: string,
    skills: readonly ReceptionistSkill[],
    now: Date,
  ): Promise<ReceptionistTurn | null> {
    if (this.ai === null || facts === undefined) return null;
    try {
      if (!(await this.ai.isEnabled())) return null;
      const owner = await this.access.ownerContext(facts);
      if (owner === null) return null;
      const [promptKey, timeoutMs, topK, grounding] = await Promise.all([
        this.config.get('receptionist.turn_prompt_key'),
        this.config.get('receptionist.turn_timeout_ms'),
        this.config.get('receptionist.faq_top_k'),
        this.businesses.grounding(row.businessId),
      ]);
      const links = settings.appointmentUrl === null ? [] : ['appointment'];
      const run = this.ai.run(
        promptKey,
        {
          businessName: facts.name,
          agentName: settings.agentName,
          language,
          // P99b: a skill's date is "tomorrow" or a date, so the model needs today.
          today: facts.timezone === null ? '' : hostToday(facts.timezone, now),
          grounding: grounding === null ? '' : groundingText(grounding),
          faq: selectFaq(settings.faq, utterance, topK)
            .map((entry) => `Q: ${entry.question}\nA: ${entry.answer}`)
            .join('\n\n'),
          leadQuestions: settings.leadQuestions
            .map((question, i) => `${i + 1}. ${question}`)
            .join('\n'),
          links: links.join(', '),
          skills: skills.map((skill) => `${skill.key}: ${skill.description}`).join('\n'),
          history: history.map((entry) => `${entry.role}: ${entry.text}`).join('\n'),
          utterance,
        },
        owner,
        { timeoutMs },
      );
      // The engine abandons the vendor call at `timeoutMs`; the race is what
      // guarantees the *caller* is answered then even if an adapter does not
      // (the `QaRagService` idiom — a late refusal must not go unhandled).
      run.catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
      const result = await Promise.race([run, late]).finally(() => clearTimeout(timer));
      return result === null ? null : parseReceptionistTurn(result.text);
    } catch (error) {
      this.logger.warn(
        `call ${row.id}: no model turn (${error instanceof Error ? error.name : 'unknown'}); asking for a message`,
      );
      return null;
    }
  }

  /** Text the caller a link. `true` when it was queued. */
  private async textLink(
    row: ReceptionistCallRow,
    key: string,
    input: {
      readonly settings: ReceptionistSettingsWrite;
      readonly facts: ServiceProviderFacts | undefined;
      readonly callerNumber: string | null;
      readonly language: string;
      readonly skillResult: ReceptionistSkillResult | null;
    },
  ): Promise<boolean> {
    const url =
      key === 'appointment'
        ? input.settings.appointmentUrl
        : input.skillResult?.link?.key === key
          ? input.skillResult.link.url
          : null;
    if (url === null || input.callerNumber === null || input.facts === undefined) return false;
    const phrases = await this.config.get('receptionist.phrases');
    try {
      await this.notifications.trigger({
        templateKey: 'business.receptionist_link',
        recipients: [{ phone: input.callerNumber, locale: input.language }],
        variables: {
          businessName: input.facts.name,
          label: phraseFor(phrases, input.language, 'linkLabel'),
          url,
        },
        idempotencyKey: `receptionist-link:${row.id}:${key}`,
      });
      return true;
    } catch (error) {
      this.logger.error(
        `call ${row.id}: could not text the ${key} link: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /* ------------------------------------------------------------- the end */

  private async ended(
    adapter: TelephonyAdapter,
    event: Extract<TelephonyEvent, { type: 'status' }>,
    now: Date,
  ): Promise<void> {
    if (!event.ended) return;
    const row = await this.store.endCall(adapter.name, event.callRef, {
      at: now,
      durationSeconds: event.durationSeconds,
    });
    if (row === null) return;

    if (row.message !== null || row.lead.length > 0) {
      await this.tellBusiness(row);
      await this.announceMessage(row);
    }

    // A recorded call is summarised when its recording is ready; an unrecorded
    // one the AI worked is summarised from its turns now.
    const { settings } = await this.settings.effective(row.businessId);
    const worked = (row.state?.turns ?? 0) > 0;
    // TASK-334: only a call the receptionist worked spends minutes; a refused or
    // screened one does not. `endCall` answered a row, so this runs once per call.
    if (worked) {
      await this.access.spendMinutes(
        await this.access.facts(row.businessId),
        event.durationSeconds,
      );
    }
    if (worked && !settings.recording) await this.enqueueSummary(row.id);
  }

  private async recorded(
    adapter: TelephonyAdapter,
    event: Extract<TelephonyEvent, { type: 'recording' }>,
  ): Promise<void> {
    if (!event.completed) return;
    const row = await this.store.setRecording(adapter.name, event.callRef, event.recordingRef);
    if (row !== null) await this.enqueueSummary(row.id);
  }

  private async enqueueSummary(callId: string): Promise<void> {
    const job = { callId };
    await this.queues.add(RECEPTIONIST_QUEUE, RECEPTIONIST_SUMMARY_JOB, job, {
      idempotencyKey: summaryKey(job),
    });
  }

  /** The owner hears about a message or a lead, once per call. Never fails the webhook. */
  private async tellBusiness(row: ReceptionistCallRow): Promise<void> {
    const facts = await this.access.facts(row.businessId);
    if (facts?.ownerUserId == null) return;
    try {
      await this.notifications.trigger({
        templateKey: 'business.receptionist_message',
        recipients: [{ userId: facts.ownerUserId }],
        variables: {
          businessName: facts.name,
          businessId: row.businessId,
          callId: row.id,
          outcome: row.message === null ? 'answered your questions' : 'left a message',
          callerName: row.callerName ?? '',
        },
        idempotencyKey: `receptionist-message:${row.id}`,
      });
    } catch (error) {
      this.logger.error(
        `call ${row.id}: could not tell the business: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * P101b: `receptionist.message_taken`, once per call (`endCall` answers a
   * row only to the callback that ended it) — what an organization's lead
   * routing hears. Ids only. Never fails the webhook.
   */
  private async announceMessage(row: ReceptionistCallRow): Promise<void> {
    try {
      await this.events.publish({
        name: 'receptionist.message_taken',
        actor: { type: 'system' },
        subject: { type: 'receptionist_call', id: row.id },
        payload: {
          callId: row.id,
          businessId: row.businessId,
          outcome: row.message === null ? 'lead' : 'message',
        },
      });
    } catch (error) {
      this.logger.error(
        `call ${row.id}: could not announce the message: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /* ------------------------------------------------------------- helpers */

  private async flowContext(
    settings: ReceptionistSettingsWrite,
    facts: ServiceProviderFacts | undefined,
    elapsedSeconds: number,
  ): Promise<ReceptionistFlowContext> {
    const [catalogue, phrases, limits] = await Promise.all([
      this.config.get('receptionist.languages'),
      this.config.get('receptionist.phrases'),
      this.config.get('receptionist.call_limits'),
    ]);
    return {
      businessName: facts?.name ?? '',
      agentName: settings.agentName,
      languages: languagesOf(settings, catalogue),
      greetings: settings.greetings,
      phrases,
      recording: settings.recording,
      transferNumber: settings.transferNumber,
      linkKeys: settings.appointmentUrl === null ? [] : ['appointment'],
      limits,
      elapsedSeconds,
    };
  }

  private async voiceFor(
    settings: ReceptionistSettingsWrite,
    provider: string,
  ): Promise<(locale: string) => string | undefined> {
    const voices = await this.config.get('receptionist.voices');
    const voice = voices.find((candidate) => candidate.key === settings.voice);
    return (locale) => receptionistVoiceIdFor(voice, locale, provider);
  }

  private callerNumberOf(row: ReceptionistCallRow): string | null {
    return row.callerPhoneEncrypted === null
      ? null
      : this.vault.open('receptionist_calls.caller_phone', row.callerPhoneEncrypted);
  }
}

function notInService(
  phrases: Parameters<typeof phraseFor>[0],
  locale: string,
): readonly CallAction[] {
  return [
    { type: 'say', line: { text: phraseFor(phrases, locale, 'notInService'), locale } },
    { type: 'hangup' },
  ];
}

/** The business's languages, main first, labelled from the catalogue (the tag itself otherwise). */
function languagesOf(
  settings: ReceptionistSettingsWrite,
  catalogue: readonly ReceptionistLanguage[],
): ReceptionistLanguage[] {
  return [settings.locale, ...settings.languages].map((locale) => {
    const known = catalogue.find((entry) => entry.locale.toLowerCase() === locale.toLowerCase());
    return { locale, label: known?.label ?? locale };
  });
}

/** The listing's public words, one fact per line. */
export function groundingText(grounding: BusinessQaGrounding): string {
  return [
    `Name: ${grounding.name}`,
    grounding.description === null ? null : `About: ${grounding.description}`,
    grounding.address === null ? null : `Address: ${grounding.address}`,
    grounding.hours.length === 0 ? null : `Hours:\n${grounding.hours.join('\n')}`,
    grounding.priceLevel === null ? null : `Price level: ${'$'.repeat(grounding.priceLevel)}`,
    grounding.specialties.length === 0 ? null : `Specialties: ${grounding.specialties.join(', ')}`,
    grounding.highlights.length === 0 ? null : `Highlights: ${grounding.highlights.join(', ')}`,
    grounding.attributes.length === 0
      ? null
      : `Details:\n${grounding.attributes.map((pair) => `${pair.label}: ${pair.value}`).join('\n')}`,
    grounding.history === null ? null : `History: ${grounding.history}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}
