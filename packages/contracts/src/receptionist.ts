/**
 * The AI Receptionist / Host phone system — `AIP-1` (feature map §23; P99,
 * ADR-133).
 *
 * > "AI answers calls 24/7 / after hours, dedicated number, forwarding, custom
 * > greeting, agent name, voice, FAQ/RAG answers, project questions, lead
 * > qualification, message taking, transfer, spam filtering, recording,
 * > transcription, AI summary, SMS appointment/takeout link, call analytics,
 * > multiple languages"
 *
 * ## The call is a state machine, and the model is one input to it
 *
 * A phone call is a sequence of webhooks — the call arrived, the caller said
 * something, a transfer rang out, the call ended — and every answer is a list
 * of things for the telephony provider to do next: say this, listen, dial that
 * number, hang up. {@link receptionistStep} is that machine, pure, over a
 * provider-neutral {@link CallAction} vocabulary, so the same flow runs on
 * Telnyx today (Twilio until TASK-111, ADR-175) and on any other vendor later, and every
 * transition is a unit test with no network.
 *
 * The model never *drives* the call. It answers one caller utterance with a
 * strict {@link ReceptionistTurn} — what to say and which of a closed set of
 * actions it proposes — and the machine decides what that means: a transfer
 * with no transfer number becomes a message, a link the business has not set
 * becomes "I can't do that by phone", a model that timed out or answered prose
 * becomes "please leave a message". A caller is never left in silence because
 * a vendor was slow.
 *
 * ## Words the platform speaks are configuration
 *
 * The greeting is the business's; the model's replies are the model's; and
 * the dozen fixed sentences in between ("I didn't catch that", "connecting
 * you now") are `receptionist.phrases`, keyed by language, so a market is
 * added without a deploy. {@link phraseFor} resolves exact tag → language
 * subtag → `en`.
 */

import { z } from 'zod';

import { PhoneNumberSchema } from './identity.js';
import { LocaleSchema } from './notifications.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------ vocabulary */

/**
 * When the AI answers. `always`: every call. `after_hours`: while the listing
 * is open the call rings the transfer number first, and the AI answers only
 * when nobody picks up or the listing is closed.
 */
export const RECEPTIONIST_MODES = ['always', 'after_hours'] as const;
export const ReceptionistModeSchema = z.enum(RECEPTIONIST_MODES);
export type ReceptionistMode = z.infer<typeof ReceptionistModeSchema>;

export const RECEPTIONIST_CALL_STATUSES = ['in_progress', 'completed'] as const;
export type ReceptionistCallStatus = (typeof RECEPTIONIST_CALL_STATUSES)[number];

/**
 * What a call came to. One per call, decided by {@link receptionistOutcomeOf}
 * for a call the AI worked, and by the service for the three it never did
 * (`spam`, `refused`, `forwarded`).
 */
export const RECEPTIONIST_OUTCOMES = [
  'answered',
  'message',
  'lead',
  'transferred',
  'forwarded',
  'link_sent',
  'skill',
  'spam',
  'refused',
  'abandoned',
] as const;
export const ReceptionistOutcomeSchema = z.enum(RECEPTIONIST_OUTCOMES);
export type ReceptionistOutcome = z.infer<typeof ReceptionistOutcomeSchema>;

/** The actions a model may propose for one turn. Closed: anything else is a parse failure. */
export const RECEPTIONIST_TURN_ACTIONS = [
  'answer',
  'ask',
  'qualify_lead',
  'take_message',
  'transfer',
  'send_link',
  'skill',
  'goodbye',
] as const;
export type ReceptionistTurnAction = (typeof RECEPTIONIST_TURN_ACTIONS)[number];

/** The webhook events a provider calls back with. */
export const RECEPTIONIST_WEBHOOK_EVENTS = [
  'incoming',
  'turn',
  'dial',
  'status',
  'recording',
] as const;
export type ReceptionistWebhookEvent = (typeof RECEPTIONIST_WEBHOOK_EVENTS)[number];

/** A telephony adapter's key (`receptionist.telephony_providers`). */
export const TelephonyProviderKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u);

/** A link the receptionist may text a caller: `appointment`, or a skill's (P99b: an ordering mode — `takeout`, `delivery`, `catering`). */
export const ReceptionistLinkKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u);

/** A skill a module registered (P99b's `HOST_SKILLS`: `host.book_reservation`…). */
export const ReceptionistSkillKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/u)
  .max(80);

/** A voice in the `receptionist.voices` catalogue. */
export const ReceptionistVoiceKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u);

/** An absolute `https:` URL — the only kind a caller is ever texted. */
export const ReceptionistHttpsUrlSchema = z
  .url({ protocol: /^https$/u, hostname: z.regexes.domain })
  .max(1_000);

/* -------------------------------------------------------------- limits */

export const RECEPTIONIST_MAX_FAQ = 50;
export const RECEPTIONIST_MAX_LEAD_QUESTIONS = 10;
export const RECEPTIONIST_MAX_EXTRA_LANGUAGES = 4;
/** How much caller/agent history a turn carries to the model and the row keeps. */
export const RECEPTIONIST_HISTORY_MAX = 20;
export const RECEPTIONIST_UTTERANCE_MAX = 600;

/* ------------------------------------------------------------ settings */

export const ReceptionistFaqEntrySchema = z.strictObject({
  question: z.string().trim().min(1).max(200),
  answer: z.string().trim().min(1).max(800),
});
export type ReceptionistFaqEntry = z.infer<typeof ReceptionistFaqEntrySchema>;

export const ReceptionistGreetingSchema = z.strictObject({
  locale: LocaleSchema,
  text: z.string().trim().min(1).max(400),
});
export type ReceptionistGreeting = z.infer<typeof ReceptionistGreetingSchema>;

/**
 * What a business writes (`PUT /businesses/:id/receptionist/settings`).
 *
 * Checked here for shape and internal consistency; whether the locale, the
 * languages and the voice are ones this platform offers is
 * {@link receptionistSettingsProblem}, because that needs the catalogues.
 */
export const ReceptionistSettingsWriteSchema = z
  .strictObject({
    enabled: z.boolean(),
    mode: ReceptionistModeSchema,
    agentName: z.string().trim().min(1).max(40),
    voice: ReceptionistVoiceKeySchema,
    locale: LocaleSchema,
    languages: z.array(LocaleSchema).max(RECEPTIONIST_MAX_EXTRA_LANGUAGES),
    greetings: z.array(ReceptionistGreetingSchema).max(RECEPTIONIST_MAX_EXTRA_LANGUAGES + 1),
    faq: z.array(ReceptionistFaqEntrySchema).max(RECEPTIONIST_MAX_FAQ),
    leadQuestions: z.array(z.string().trim().min(1).max(200)).max(RECEPTIONIST_MAX_LEAD_QUESTIONS),
    transferNumber: PhoneNumberSchema.nullable(),
    recording: z.boolean(),
    appointmentUrl: ReceptionistHttpsUrlSchema.nullable(),
  })
  .superRefine((value, ctx) => {
    const all = [value.locale, ...value.languages];
    if (new Set(all.map((tag) => tag.toLowerCase())).size !== all.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['languages'],
        message: 'A language is listed twice, or repeats the main language.',
      });
    }
    const offered = new Set(all.map((tag) => tag.toLowerCase()));
    const greeted = new Set<string>();
    value.greetings.forEach((greeting, index) => {
      const tag = greeting.locale.toLowerCase();
      if (!offered.has(tag)) {
        ctx.addIssue({
          code: 'custom',
          path: ['greetings', index, 'locale'],
          message: 'A greeting is written in a language the receptionist does not speak.',
        });
      }
      if (greeted.has(tag)) {
        ctx.addIssue({
          code: 'custom',
          path: ['greetings', index, 'locale'],
          message: 'Two greetings are written for one language.',
        });
      }
      greeted.add(tag);
    });
    if (value.mode === 'after_hours' && value.transferNumber === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['transferNumber'],
        message: 'Answering after hours only needs a number to ring while you are open.',
      });
    }
  });
export type ReceptionistSettingsWrite = z.infer<typeof ReceptionistSettingsWriteSchema>;

/** What a business that never saved anything reads: off, English, no FAQ. */
export const DEFAULT_RECEPTIONIST_SETTINGS: ReceptionistSettingsWrite = {
  enabled: false,
  mode: 'always',
  agentName: 'Alex',
  voice: 'warm',
  locale: 'en-US',
  languages: [],
  greetings: [],
  faq: [],
  leadQuestions: [],
  transferNumber: null,
  recording: false,
  appointmentUrl: null,
};

export const ReceptionistNumberSchema = z.strictObject({
  id: IdSchema,
  number: PhoneNumberSchema,
  provider: TelephonyProviderKeySchema,
  provisionedAt: IsoDateTimeSchema,
});
export type ReceptionistNumber = z.infer<typeof ReceptionistNumberSchema>;

export const ReceptionistSettingsSchema = z.strictObject({
  businessId: IdSchema,
  settings: ReceptionistSettingsWriteSchema,
  /** The dedicated number callers dial (or the business forwards its line to). */
  number: ReceptionistNumberSchema.nullable(),
  updatedAt: IsoDateTimeSchema.nullable(),
});
export type ReceptionistSettings = z.infer<typeof ReceptionistSettingsSchema>;

/** `POST /businesses/:id/receptionist/number` — an optional area code to look in. */
export const ReceptionistNumberRequestSchema = z.strictObject({
  areaCode: z.int().min(1).max(99_999).optional(),
});
export type ReceptionistNumberRequest = z.infer<typeof ReceptionistNumberRequestSchema>;

/* ------------------------------------------------------------ catalogues */

/** One language the platform offers, named in itself (`receptionist.languages`). */
export const ReceptionistLanguageSchema = z.strictObject({
  locale: LocaleSchema,
  label: z.string().trim().min(1).max(40),
});
export type ReceptionistLanguage = z.infer<typeof ReceptionistLanguageSchema>;

/**
 * One voice (`receptionist.voices`): a label a business picks, and per locale
 * the provider's own voice id — a voice is language-specific, so a business
 * speaking two languages hears the same *kind* of voice in each.
 */
export const ReceptionistVoiceSchema = z.strictObject({
  key: ReceptionistVoiceKeySchema,
  label: z.string().trim().min(1).max(60),
  voices: z.record(LocaleSchema, z.record(TelephonyProviderKeySchema, z.string().min(1).max(80))),
});
export type ReceptionistVoice = z.infer<typeof ReceptionistVoiceSchema>;

/**
 * `GET /businesses/:id/receptionist/catalogue` (P99c): what the settings form
 * may offer, resolved **exactly as the write resolves it** — the languages and
 * voices `receptionistSettingsProblem` checks a save against, never the
 * provider's own voice ids — plus what a caller hears when the business writes
 * nothing (the default greeting, the recording disclosure) in each language,
 * and whether this deployment can sell a number at all.
 */
export const ReceptionistCatalogueSchema = z.strictObject({
  languages: z.array(ReceptionistLanguageSchema),
  voices: z.array(
    z.strictObject({
      key: ReceptionistVoiceKeySchema,
      label: z.string().trim().min(1).max(60),
      /** The languages this voice speaks — a voice must speak every one a business picks. */
      locales: z.array(LocaleSchema),
    }),
  ),
  /** Per offered language: the platform's greeting (with the saved agent name) and the disclosure. */
  spoken: z.array(
    z.strictObject({
      locale: LocaleSchema,
      greeting: z.string().max(400),
      recordingDisclosure: z.string().max(300),
    }),
  ),
  /** Whether a configured telephony provider can sell this business a number. */
  numbersAvailable: z.boolean(),
});
export type ReceptionistCatalogue = z.infer<typeof ReceptionistCatalogueSchema>;

/**
 * `GET /admin/ai/receptionist` (P99d · AI ▸ Receptionist/Host): what the
 * config rows cannot say about this deployment — whether each telephony
 * adapter is implemented and deployed — and two counts. **No business is
 * named**: an operator decides the platform's rules, and no admin read of a
 * business's calls exists (PRD §12 q879's position, q904).
 */
export const AdminReceptionistStatusSchema = z.strictObject({
  providers: z.array(
    z.strictObject({
      key: TelephonyProviderKeySchema,
      /** In `receptionist.telephony_providers`. */
      listed: z.boolean(),
      /** An adapter in this build implements it. */
      implemented: z.boolean(),
      /** The account credentials are present (never whether they are valid). */
      credentials: z.boolean(),
      /** The public webhook base is deployed, so the provider can reach JEIGER. */
      webhookBase: z.boolean(),
      /** Where a call to one of its numbers is posted; `null` without a base. */
      incomingUrl: z.url().nullable(),
      /** Numbers still answering through it, listed or not. */
      liveNumbers: z.int().min(0),
    }),
  ),
  /** The adapter a new number would be bought from; `null` when none can sell one. */
  preferred: TelephonyProviderKeySchema.nullable(),
  /** Businesses whose receptionist is switched on (their add-on is asked per call). */
  switchedOn: z.int().min(0),
});
export type AdminReceptionistStatus = z.infer<typeof AdminReceptionistStatusSchema>;

/** The fixed sentences the platform speaks (`receptionist.phrases`), per language. */
export const RECEPTIONIST_PHRASE_KEYS = [
  'greeting',
  'howCanIHelp',
  'languageOption',
  'recordingDisclosure',
  'notInService',
  'didNotHear',
  'fallback',
  'transferring',
  'cannotTransfer',
  'noAnswer',
  'cannotDoThat',
  'messageTaken',
  'linkLabel',
  'wrapUp',
  'goodbye',
] as const;
export type ReceptionistPhraseKey = (typeof RECEPTIONIST_PHRASE_KEYS)[number];

export const ReceptionistPhraseSetSchema = z.strictObject(
  Object.fromEntries(
    RECEPTIONIST_PHRASE_KEYS.map((key) => [key, z.string().trim().min(1).max(300)]),
  ) as Record<ReceptionistPhraseKey, z.ZodString>,
);
export type ReceptionistPhraseSet = z.infer<typeof ReceptionistPhraseSetSchema>;

export const ReceptionistPhrasesSchema = z
  .record(LocaleSchema, ReceptionistPhraseSetSchema)
  .refine((book) => Object.keys(book).includes('en'), {
    message: 'The phrase book must carry `en`, which every other language falls back to.',
  });
export type ReceptionistPhrases = z.infer<typeof ReceptionistPhrasesSchema>;

export const DEFAULT_RECEPTIONIST_PHRASES: ReceptionistPhrases = {
  en: {
    greeting: 'Thanks for calling {{businessName}}. This is {{agentName}}. How can I help you?',
    howCanIHelp: 'How can I help you?',
    languageOption: 'For {{language}}, press {{digit}}.',
    recordingDisclosure: 'This call may be recorded and transcribed.',
    notInService: 'Sorry, this number is not taking calls right now. Goodbye.',
    didNotHear: 'Sorry, I didn’t catch that. How can I help?',
    fallback:
      'I’m sorry, I can’t answer that right now. Please say your name, your number and a short message, and someone will get back to you.',
    transferring: 'Connecting you now. Please hold.',
    cannotTransfer:
      'I can’t put you through right now. Please say your name and a short message, and someone will call you back.',
    noAnswer:
      'Nobody is free to take your call. Please say your name and a short message, and someone will call you back.',
    cannotDoThat: 'I’m sorry, I can’t do that by phone. Is there anything else I can help with?',
    messageTaken: 'Thank you. I’ve passed your message on.',
    linkLabel: 'Here is the link you asked for:',
    wrapUp: 'Thanks for calling. Someone will follow up if needed.',
    goodbye: 'Thanks for calling. Goodbye.',
  },
  es: {
    greeting:
      'Gracias por llamar a {{businessName}}. Le atiende {{agentName}}. ¿En qué puedo ayudarle?',
    howCanIHelp: '¿En qué puedo ayudarle?',
    languageOption: 'Para {{language}}, oprima {{digit}}.',
    recordingDisclosure: 'Esta llamada puede ser grabada y transcrita.',
    notInService: 'Lo sentimos, este número no está recibiendo llamadas ahora. Adiós.',
    didNotHear: 'Perdón, no le entendí. ¿En qué puedo ayudarle?',
    fallback:
      'Lo siento, no puedo responder eso ahora. Diga su nombre, su número y un mensaje breve, y alguien le devolverá la llamada.',
    transferring: 'Le comunico ahora. Por favor espere.',
    cannotTransfer:
      'No puedo comunicarle ahora. Diga su nombre y un mensaje breve, y alguien le devolverá la llamada.',
    noAnswer:
      'No hay nadie disponible. Diga su nombre y un mensaje breve, y alguien le devolverá la llamada.',
    cannotDoThat: 'Lo siento, no puedo hacer eso por teléfono. ¿Le ayudo con algo más?',
    messageTaken: 'Gracias. Ya pasé su mensaje.',
    linkLabel: 'Aquí tiene el enlace que pidió:',
    wrapUp: 'Gracias por llamar. Alguien le dará seguimiento si hace falta.',
    goodbye: 'Gracias por llamar. Adiós.',
  },
};

/** `receptionist.call_limits`: how long a call may run and how patient it is. */
export const ReceptionistCallLimitsSchema = z.strictObject({
  maxTurns: z.int().min(1).max(40),
  maxSilences: z.int().min(1).max(5),
  maxCallMinutes: z.int().min(1).max(60),
  gatherTimeoutSeconds: z.int().min(2).max(15),
  transferTimeoutSeconds: z.int().min(5).max(60),
});
export type ReceptionistCallLimits = z.infer<typeof ReceptionistCallLimitsSchema>;

export const DEFAULT_RECEPTIONIST_CALL_LIMITS: ReceptionistCallLimits = {
  maxTurns: 12,
  maxSilences: 2,
  maxCallMinutes: 10,
  gatherTimeoutSeconds: 6,
  transferTimeoutSeconds: 20,
};

/** `receptionist.spam`: when a caller is refused before anything is spoken. */
export const ReceptionistSpamRulesSchema = z.strictObject({
  maxCallsPerNumberPerHour: z.int().min(1).max(100),
  refuseWithheldNumbers: z.boolean(),
});
export type ReceptionistSpamRules = z.infer<typeof ReceptionistSpamRulesSchema>;

export const DEFAULT_RECEPTIONIST_SPAM_RULES: ReceptionistSpamRules = {
  maxCallsPerNumberPerHour: 5,
  refuseWithheldNumbers: false,
};

/** `receptionist.retention`: how long a recording and the words of a call are kept. */
export const ReceptionistRetentionSchema = z
  .strictObject({
    recordingDays: z.int().min(1).max(365),
    transcriptDays: z.int().min(1).max(730),
  })
  .refine((value) => value.recordingDays <= value.transcriptDays, {
    message: 'A recording may not outlive its transcript.',
  });
export type ReceptionistRetention = z.infer<typeof ReceptionistRetentionSchema>;

export const DEFAULT_RECEPTIONIST_RETENTION: ReceptionistRetention = {
  recordingDays: 30,
  transcriptDays: 90,
};

/** Resolve a phrase: exact tag, then its language subtag, then `en`. */
export function phraseFor(
  book: ReceptionistPhrases,
  locale: string,
  key: ReceptionistPhraseKey,
  variables: Readonly<Record<string, string>> = {},
): string {
  return phraseFromBook(book, locale, key, variables);
}

/**
 * {@link phraseFor} over any phrase book keyed by locale — P99b's Host phrases
 * (`receptionist.host_phrases`) resolve exactly as the receptionist's own do.
 */
export function phraseFromBook<K extends string>(
  book: Readonly<Record<string, Readonly<Record<K, string>>>>,
  locale: string,
  key: K,
  variables: Readonly<Record<string, string>> = {},
): string {
  const set = book[phraseBookTagOf(book, locale)] ?? book.en;
  const template = set?.[key] ?? '';
  return template.replace(/\{\{(\w+)\}\}/gu, (_match, name: string) => variables[name] ?? '');
}

/**
 * Which of a phrase book's languages a call in `locale` is spoken from: the
 * exact tag, then its language subtag, then `en` (P99d — the admin console
 * shows an operator which offered language falls back to English, and it must
 * be the resolution {@link phraseFromBook} performs, not a restatement of it).
 */
export function phraseBookTagOf(book: Readonly<Record<string, unknown>>, locale: string): string {
  const lower = locale.toLowerCase();
  const exact = Object.keys(book).find((tag) => tag.toLowerCase() === lower);
  const language = lower.split('-')[0];
  const subtag = Object.keys(book).find((tag) => tag.toLowerCase() === language);
  return exact ?? subtag ?? 'en';
}

/**
 * The provider's own voice id for one catalogued voice in one language, or
 * `undefined` — the provider then speaks in its default voice. Exact tag only
 * (case-insensitive): a voice is language-specific, so `es-US` never borrows an
 * `es-MX` voice. Shared by the call (P99a) and the admin console (P99d).
 */
export function receptionistVoiceIdFor(
  voice: ReceptionistVoice | undefined,
  locale: string,
  provider: string,
): string | undefined {
  if (voice === undefined) return undefined;
  const tag = Object.keys(voice.voices).find((key) => key.toLowerCase() === locale.toLowerCase());
  return tag === undefined ? undefined : voice.voices[tag]?.[provider];
}

/**
 * The catalogue a settings form is drawn from (P99c): the configured languages
 * and voices as the write reads them, each voice's languages rather than its
 * provider ids, and the platform's own sentences in every offered language.
 */
export function receptionistCatalogueOf(input: {
  readonly languages: readonly ReceptionistLanguage[];
  readonly voices: readonly ReceptionistVoice[];
  readonly phrases: ReceptionistPhrases;
  readonly businessName: string;
  readonly agentName: string;
  readonly numbersAvailable: boolean;
}): ReceptionistCatalogue {
  return {
    languages: input.languages.map((language) => ({ ...language })),
    voices: input.voices.map((voice) => ({
      key: voice.key,
      label: voice.label,
      locales: Object.keys(voice.voices),
    })),
    spoken: input.languages.map((language) => ({
      locale: language.locale,
      greeting: phraseFor(input.phrases, language.locale, 'greeting', {
        businessName: input.businessName,
        agentName: input.agentName,
      }).slice(0, 400),
      recordingDisclosure: phraseFor(input.phrases, language.locale, 'recordingDisclosure').slice(
        0,
        300,
      ),
    })),
    numbersAvailable: input.numbersAvailable,
  };
}

/**
 * The first reason a well-formed settings write is still not one this platform
 * can serve, or `null`. The catalogues are configuration, so the service asks
 * with the rows it read.
 */
export function receptionistSettingsProblem(
  settings: ReceptionistSettingsWrite,
  catalogue: {
    readonly languages: readonly ReceptionistLanguage[];
    readonly voices: readonly ReceptionistVoice[];
  },
): { readonly field: string; readonly message: string } | null {
  const offered = new Set(catalogue.languages.map((language) => language.locale.toLowerCase()));
  const spoken = [settings.locale, ...settings.languages];
  for (const [index, tag] of spoken.entries()) {
    if (!offered.has(tag.toLowerCase())) {
      return {
        field: index === 0 ? 'locale' : `languages.${index - 1}`,
        message: `The receptionist does not speak ${tag} here.`,
      };
    }
  }
  const voice = catalogue.voices.find((candidate) => candidate.key === settings.voice);
  if (voice === undefined) return { field: 'voice', message: 'No such voice.' };
  const voiced = new Set(Object.keys(voice.voices).map((tag) => tag.toLowerCase()));
  const unvoiced = spoken.find((tag) => !voiced.has(tag.toLowerCase()));
  if (unvoiced !== undefined) {
    return { field: 'voice', message: `That voice does not speak ${unvoiced}.` };
  }
  return null;
}

/* ---------------------------------------------------------- the model */

export const ReceptionistLeadAnswerSchema = z.strictObject({
  question: z.string().trim().min(1).max(200),
  answer: z.string().trim().min(1).max(500),
});
export type ReceptionistLeadAnswer = z.infer<typeof ReceptionistLeadAnswerSchema>;

const SkillInputValueSchema = z.union([z.string().max(200), z.number(), z.boolean()]);

/**
 * What the turn prompt must answer (`receptionist.turn_prompt_key`).
 *
 * `reply` is spoken to the caller as it is. The rest is a *proposal*:
 * `message`/`callerName` with `take_message`, `lead` with `qualify_lead`,
 * `link` with `send_link`, `skill` with `skill`. A field that does not belong
 * to the action is ignored by the machine rather than refused, because a model
 * that also noted the caller's name is not wrong.
 */
export const ReceptionistTurnSchema = z.strictObject({
  reply: z.string().trim().min(1).max(RECEPTIONIST_UTTERANCE_MAX),
  action: z.enum(RECEPTIONIST_TURN_ACTIONS),
  message: z.string().trim().min(1).max(1_000).optional(),
  callerName: z.string().trim().min(1).max(120).optional(),
  lead: z.array(ReceptionistLeadAnswerSchema).max(RECEPTIONIST_MAX_LEAD_QUESTIONS).optional(),
  link: ReceptionistLinkKeySchema.optional(),
  skill: z
    .strictObject({
      key: ReceptionistSkillKeySchema,
      input: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/u), SkillInputValueSchema),
    })
    .optional(),
});
export type ReceptionistTurn = z.infer<typeof ReceptionistTurnSchema>;

/**
 * Read a model's completion as a {@link ReceptionistTurn}, or `null`.
 *
 * The first `{…}` block is taken (a fenced answer still parses, the
 * `parseRagAnswer` idiom) and parsed strictly; prose, a missing `reply` or an
 * action outside the closed set is `null`, which the machine turns into
 * "please leave a message".
 */
export function parseReceptionistTurn(text: string): ReceptionistTurn | null {
  const open = text.indexOf('{');
  const close = text.lastIndexOf('}');
  if (open < 0 || close < open) return null;
  let json: unknown;
  try {
    json = JSON.parse(text.slice(open, close + 1));
  } catch {
    return null;
  }
  const parsed = ReceptionistTurnSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/**
 * The FAQ entries a turn is grounded in: the `k` whose words overlap the
 * caller's most, ties in the business's own order.
 *
 * Lexical rather than vector retrieval, for the reason P83a's RAG gave: a
 * business's FAQ is at most fifty short paragraphs, and "which of these share
 * words with what was said" is the whole of the problem — the model reads the
 * shortlist and decides what answers it.
 */
export function selectFaq(
  faq: readonly ReceptionistFaqEntry[],
  utterance: string,
  k: number,
): ReceptionistFaqEntry[] {
  const heard = wordsOf(utterance);
  return faq
    .map((entry, index) => {
      const words = wordsOf(`${entry.question} ${entry.answer}`);
      let score = 0;
      for (const word of heard) if (words.has(word)) score += 1;
      return { entry, index, score };
    })
    .toSorted((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, Math.max(0, k))
    .map(({ entry }) => entry);
}

function wordsOf(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 3),
  );
}

/* --------------------------------------------------------- spam, retention */

/**
 * Whether a caller is refused before a word is spoken: `blocked` (the business
 * blocked the number), `withheld` (no caller id and the platform refuses
 * those), `rate` (more than the hourly allowance from one number), or `null`.
 */
export function receptionistSpamVerdict(input: {
  readonly withheld: boolean;
  readonly blocked: boolean;
  readonly callsInLastHour: number;
  readonly rules: ReceptionistSpamRules;
}): 'blocked' | 'withheld' | 'rate' | null {
  if (input.withheld) return input.rules.refuseWithheldNumbers ? 'withheld' : null;
  if (input.blocked) return 'blocked';
  if (input.callsInLastHour >= input.rules.maxCallsPerNumberPerHour) return 'rate';
  return null;
}

/** The instants before which a recording is deleted and a call's words are erased. */
export function receptionistRetentionCutoffs(
  now: Date,
  rules: ReceptionistRetention,
): { readonly recordingsBefore: Date; readonly transcriptsBefore: Date } {
  const day = 86_400_000;
  return {
    recordingsBefore: new Date(now.getTime() - rules.recordingDays * day),
    transcriptsBefore: new Date(now.getTime() - rules.transcriptDays * day),
  };
}

/* --------------------------------------------------------- call actions */

/** One thing said, in one language — the language chooses the voice. */
export interface SpokenLine {
  readonly text: string;
  readonly locale: string;
}

/**
 * What a telephony provider is told to do next, provider-neutral. An adapter
 * renders a list of these (Telnyx: TeXML); the webhook it is told to call back
 * is named by `next`, never by a URL, so the machine knows nothing of hosts.
 */
export type CallAction =
  | { readonly type: 'say'; readonly line: SpokenLine }
  | {
      readonly type: 'gather';
      readonly input: 'speech' | 'dtmf';
      readonly locale: string;
      readonly prompt: readonly SpokenLine[];
      readonly timeoutSeconds: number;
      readonly numDigits?: number;
    }
  | { readonly type: 'dial'; readonly number: string; readonly timeoutSeconds: number }
  | { readonly type: 'record' }
  | { readonly type: 'hangup' }
  | { readonly type: 'reject' };

/* ------------------------------------------------------------ the machine */

export const RECEPTIONIST_PHASES = [
  'forwarding',
  'language',
  'conversation',
  'message',
  'transferring',
  'ended',
] as const;
export type ReceptionistPhase = (typeof RECEPTIONIST_PHASES)[number];

export const ReceptionistHistoryEntrySchema = z.strictObject({
  role: z.enum(['caller', 'agent']),
  text: z.string().max(RECEPTIONIST_UTTERANCE_MAX),
});
export type ReceptionistHistoryEntry = z.infer<typeof ReceptionistHistoryEntrySchema>;

/** Where a call is. Stored on the call row between webhooks. */
export const ReceptionistCallStateSchema = z.strictObject({
  phase: z.enum(RECEPTIONIST_PHASES),
  language: LocaleSchema,
  turns: z.int().min(0),
  silences: z.int().min(0),
  menuRepeats: z.int().min(0),
  history: z.array(ReceptionistHistoryEntrySchema).max(RECEPTIONIST_HISTORY_MAX),
});
export type ReceptionistCallState = z.infer<typeof ReceptionistCallStateSchema>;

/** What a skill answered for one turn (P99b's Host skills). */
export interface ReceptionistSkillResult {
  /** Spoken to the caller as it is, in the call's language. */
  readonly spoken: string;
  /** A link to text the caller, already resolved to a URL by the skill's owner. */
  readonly link?: { readonly key: string; readonly url: string } | undefined;
}

export type ReceptionistEvent =
  | { readonly type: 'digits'; readonly digits: string }
  | {
      readonly type: 'speech';
      readonly text: string;
      /** The model's parsed turn, or `null` when it failed, was slow or answered prose. */
      readonly turn: ReceptionistTurn | null;
      /** The skill's answer when `turn.action` is `skill`; `null` when none could run it. */
      readonly skillResult?: ReceptionistSkillResult | null;
    }
  | { readonly type: 'silence' }
  | { readonly type: 'dial'; readonly answered: boolean };

/** What the machine knows about the business and the platform for this call. */
export interface ReceptionistFlowContext {
  readonly businessName: string;
  readonly agentName: string;
  /** Primary first; each named in itself. */
  readonly languages: readonly ReceptionistLanguage[];
  readonly greetings: readonly ReceptionistGreeting[];
  readonly phrases: ReceptionistPhrases;
  readonly recording: boolean;
  readonly transferNumber: string | null;
  /** Link keys this call can text: `appointment` when set, and the skills' (P99b). */
  readonly linkKeys: readonly string[];
  readonly limits: ReceptionistCallLimits;
  /** Seconds since the call was answered, for `maxCallMinutes`. */
  readonly elapsedSeconds: number;
}

/** What one step decided beyond the actions, for the service to record. */
export interface ReceptionistEffects {
  readonly message?: string;
  readonly callerName?: string;
  readonly lead?: readonly ReceptionistLeadAnswer[];
  /** A link key to text the caller now. */
  readonly link?: string;
  readonly skill?: string;
  readonly transferred?: boolean;
  /** The after-hours forward rang out and the AI took the call. */
  readonly forwardUnanswered?: boolean;
}

export interface ReceptionistStepResult {
  readonly actions: readonly CallAction[];
  readonly state: ReceptionistCallState;
  readonly effects: ReceptionistEffects;
}

/** A call that starts by ringing the business (`after_hours` while open). */
export function receptionistForward(
  context: ReceptionistFlowContext,
): ReceptionistStepResult | null {
  if (context.transferNumber === null) return null;
  return {
    actions: [
      {
        type: 'dial',
        number: context.transferNumber,
        timeoutSeconds: context.limits.transferTimeoutSeconds,
      },
    ],
    state: initialState(context, 'forwarding'),
    effects: {},
  };
}

/**
 * The AI picks up: start recording (when on), greet in the main language with
 * the recording disclosure, then either offer the other languages by keypad or
 * listen.
 */
export function receptionistOpening(context: ReceptionistFlowContext): ReceptionistStepResult {
  const primary = primaryLocale(context);
  const greeting: SpokenLine[] = [{ text: greetingFor(context, primary), locale: primary }];
  if (context.recording) {
    greeting.push({
      text: phraseFor(context.phrases, primary, 'recordingDisclosure'),
      locale: primary,
    });
  }
  const actions: CallAction[] = context.recording ? [{ type: 'record' }] : [];
  if (context.languages.length > 1) {
    actions.push(languageMenu(context, greeting));
    return { actions, state: initialState(context, 'language'), effects: {} };
  }
  actions.push(listen(context, primary, greeting));
  return { actions, state: initialState(context, 'conversation'), effects: {} };
}

/** One webhook's worth of the call. Pure: every transition is a unit test. */
export function receptionistStep(
  state: ReceptionistCallState,
  event: ReceptionistEvent,
  context: ReceptionistFlowContext,
): ReceptionistStepResult {
  switch (state.phase) {
    case 'forwarding':
      if (event.type === 'dial' && !event.answered) {
        const opening = receptionistOpening(context);
        return { ...opening, effects: { forwardUnanswered: true } };
      }
      return end(state);
    case 'language':
      return chooseLanguage(state, event, context);
    case 'conversation':
      return converse(state, event, context);
    case 'message':
      return takeMessage(state, event, context);
    case 'transferring':
      if (event.type === 'dial' && event.answered) {
        return { ...end(state), effects: { transferred: true } };
      }
      if (event.type === 'dial') {
        return {
          actions: [listen(context, state.language, [line(context, state, 'noAnswer')])],
          state: { ...state, phase: 'message' },
          effects: {},
        };
      }
      return end(state);
    case 'ended':
      return end(state);
  }
}

function chooseLanguage(
  state: ReceptionistCallState,
  event: ReceptionistEvent,
  context: ReceptionistFlowContext,
): ReceptionistStepResult {
  const index = event.type === 'digits' ? Number.parseInt(event.digits, 10) - 1 : Number.NaN;
  const chosen = Number.isInteger(index) ? context.languages[index] : undefined;
  if (chosen === undefined && state.menuRepeats < 1) {
    return {
      actions: [languageMenu(context, [])],
      state: { ...state, menuRepeats: state.menuRepeats + 1 },
      effects: {},
    };
  }
  const language = chosen?.locale ?? primaryLocale(context);
  const next: ReceptionistCallState = { ...state, phase: 'conversation', language };
  return {
    actions: [listen(context, language, [line(context, next, 'howCanIHelp')])],
    state: next,
    effects: {},
  };
}

function converse(
  state: ReceptionistCallState,
  event: ReceptionistEvent,
  context: ReceptionistFlowContext,
): ReceptionistStepResult {
  if (event.type === 'silence') {
    const silences = state.silences + 1;
    if (silences >= context.limits.maxSilences) {
      return hangUpWith(state, [line(context, state, 'goodbye')], {});
    }
    return {
      actions: [listen(context, state.language, [line(context, state, 'didNotHear')])],
      state: { ...state, silences },
      effects: {},
    };
  }
  if (event.type !== 'speech') return end(state);

  const heard: ReceptionistCallState = {
    ...state,
    silences: 0,
    turns: state.turns + 1,
    history: remember(state.history, 'caller', event.text),
  };
  const turn = event.turn;
  if (turn === null) {
    return {
      actions: [listen(context, heard.language, [line(context, heard, 'fallback')])],
      state: { ...heard, phase: 'message' },
      effects: {},
    };
  }

  const reply: SpokenLine = { text: turn.reply, locale: heard.language };
  switch (turn.action) {
    case 'answer':
    case 'ask':
      return carryOn(heard, reply, context, {});
    case 'qualify_lead':
      return carryOn(heard, reply, context, turn.lead === undefined ? {} : { lead: turn.lead });
    case 'take_message': {
      const named = turn.callerName === undefined ? {} : { callerName: turn.callerName };
      if (turn.message !== undefined) {
        return hangUpWith(said(heard, reply), [reply, line(context, heard, 'messageTaken')], {
          message: turn.message,
          ...named,
        });
      }
      return {
        actions: [listen(context, heard.language, [reply])],
        state: { ...said(heard, reply), phase: 'message' },
        effects: named,
      };
    }
    case 'transfer':
      if (context.transferNumber === null) {
        return {
          actions: [listen(context, heard.language, [line(context, heard, 'cannotTransfer')])],
          state: { ...heard, phase: 'message' },
          effects: {},
        };
      }
      return {
        actions: [
          { type: 'say', line: line(context, heard, 'transferring') },
          {
            type: 'dial',
            number: context.transferNumber,
            timeoutSeconds: context.limits.transferTimeoutSeconds,
          },
        ],
        state: { ...heard, phase: 'transferring' },
        effects: {},
      };
    case 'send_link':
      if (turn.link !== undefined && context.linkKeys.includes(turn.link)) {
        return carryOn(heard, reply, context, { link: turn.link });
      }
      return carryOn(heard, line(context, heard, 'cannotDoThat'), context, {});
    case 'skill': {
      const result = event.skillResult;
      if (turn.skill === undefined || result === undefined || result === null) {
        return carryOn(heard, line(context, heard, 'cannotDoThat'), context, {});
      }
      const spoken: SpokenLine = { text: result.spoken, locale: heard.language };
      return carryOn(heard, spoken, context, {
        skill: turn.skill.key,
        ...(result.link === undefined ? {} : { link: result.link.key }),
      });
    }
    case 'goodbye':
      return hangUpWith(said(heard, reply), [reply], {});
  }
}

function takeMessage(
  state: ReceptionistCallState,
  event: ReceptionistEvent,
  context: ReceptionistFlowContext,
): ReceptionistStepResult {
  if (event.type === 'speech' && event.text.trim().length > 0) {
    const heard = { ...state, history: remember(state.history, 'caller', event.text) };
    return hangUpWith(heard, [line(context, state, 'messageTaken')], {
      message: event.text.trim().slice(0, 1_000),
    });
  }
  return hangUpWith(state, [line(context, state, 'goodbye')], {});
}

/** Say the reply and listen again — unless the call has run its turns or its minutes. */
function carryOn(
  state: ReceptionistCallState,
  reply: SpokenLine,
  context: ReceptionistFlowContext,
  effects: ReceptionistEffects,
): ReceptionistStepResult {
  const next = said(state, reply);
  if (
    state.turns >= context.limits.maxTurns ||
    context.elapsedSeconds >= context.limits.maxCallMinutes * 60
  ) {
    return hangUpWith(next, [reply, line(context, state, 'wrapUp')], effects);
  }
  return { actions: [listen(context, state.language, [reply])], state: next, effects };
}

function hangUpWith(
  state: ReceptionistCallState,
  lines: readonly SpokenLine[],
  effects: ReceptionistEffects,
): ReceptionistStepResult {
  return {
    actions: [
      ...lines.map((spoken) => ({ type: 'say' as const, line: spoken })),
      { type: 'hangup' },
    ],
    state: { ...state, phase: 'ended' },
    effects,
  };
}

function end(state: ReceptionistCallState): ReceptionistStepResult {
  return { actions: [{ type: 'hangup' }], state: { ...state, phase: 'ended' }, effects: {} };
}

function listen(
  context: ReceptionistFlowContext,
  locale: string,
  prompt: readonly SpokenLine[],
): CallAction {
  return {
    type: 'gather',
    input: 'speech',
    locale,
    prompt,
    timeoutSeconds: context.limits.gatherTimeoutSeconds,
  };
}

function languageMenu(context: ReceptionistFlowContext, before: readonly SpokenLine[]): CallAction {
  const options = context.languages.slice(0, 9).map((language, index) => ({
    text: phraseFor(context.phrases, language.locale, 'languageOption', {
      language: language.label,
      digit: String(index + 1),
    }),
    locale: language.locale,
  }));
  return {
    type: 'gather',
    input: 'dtmf',
    locale: primaryLocale(context),
    prompt: [...before, ...options],
    timeoutSeconds: context.limits.gatherTimeoutSeconds,
    numDigits: 1,
  };
}

function line(
  context: ReceptionistFlowContext,
  state: ReceptionistCallState,
  key: ReceptionistPhraseKey,
): SpokenLine {
  return { text: phraseFor(context.phrases, state.language, key), locale: state.language };
}

function greetingFor(context: ReceptionistFlowContext, locale: string): string {
  const own = context.greetings.find(
    (greeting) => greeting.locale.toLowerCase() === locale.toLowerCase(),
  );
  return (
    own?.text ??
    phraseFor(context.phrases, locale, 'greeting', {
      businessName: context.businessName,
      agentName: context.agentName,
    })
  );
}

function primaryLocale(context: ReceptionistFlowContext): string {
  return context.languages[0]?.locale ?? 'en-US';
}

function initialState(
  context: ReceptionistFlowContext,
  phase: ReceptionistPhase,
): ReceptionistCallState {
  return {
    phase,
    language: primaryLocale(context),
    turns: 0,
    silences: 0,
    menuRepeats: 0,
    history: [],
  };
}

function said(state: ReceptionistCallState, reply: SpokenLine): ReceptionistCallState {
  return { ...state, history: remember(state.history, 'agent', reply.text) };
}

function remember(
  history: readonly ReceptionistHistoryEntry[],
  role: ReceptionistHistoryEntry['role'],
  text: string,
): ReceptionistHistoryEntry[] {
  return [...history, { role, text: text.slice(0, RECEPTIONIST_UTTERANCE_MAX) }].slice(
    -RECEPTIONIST_HISTORY_MAX,
  );
}

/* ------------------------------------------------------------ outcomes */

/** What a worked call accumulated, as the row records it. */
export interface ReceptionistCallRecord {
  readonly turns: number;
  readonly message: string | null;
  readonly lead: readonly ReceptionistLeadAnswer[];
  readonly links: readonly string[];
  readonly skills: readonly string[];
  readonly transferred: boolean;
}

/**
 * The one outcome a call the AI worked is listed under — the most useful thing
 * that happened: a person reached, a message left, a lead qualified, a link
 * sent, a skill used, a question answered; nothing at all is `abandoned`.
 */
export function receptionistOutcomeOf(record: ReceptionistCallRecord): ReceptionistOutcome {
  if (record.transferred) return 'transferred';
  if (record.message !== null) return 'message';
  if (record.lead.length > 0) return 'lead';
  if (record.links.length > 0) return 'link_sent';
  if (record.skills.length > 0) return 'skill';
  if (record.turns > 0) return 'answered';
  return 'abandoned';
}

/** Merge lead answers, a later answer to the same question replacing the earlier. */
export function mergeLeadAnswers(
  earlier: readonly ReceptionistLeadAnswer[],
  later: readonly ReceptionistLeadAnswer[],
): ReceptionistLeadAnswer[] {
  const byQuestion = new Map(earlier.map((answer) => [answer.question.toLowerCase(), answer]));
  for (const answer of later) byQuestion.set(answer.question.toLowerCase(), answer);
  return [...byQuestion.values()].slice(0, RECEPTIONIST_MAX_LEAD_QUESTIONS);
}

/* --------------------------------------------------------------- views */

export const ReceptionistCallSummarySchema = z.strictObject({
  id: IdSchema,
  startedAt: IsoDateTimeSchema,
  endedAt: IsoDateTimeSchema.nullable(),
  durationSeconds: z.int().min(0).nullable(),
  status: z.enum(RECEPTIONIST_CALL_STATUSES),
  outcome: ReceptionistOutcomeSchema.nullable(),
  /** The caller's number, for a call back; `null` when withheld or past retention. */
  callerNumber: z.string().max(40).nullable(),
  callerName: z.string().max(120).nullable(),
  language: LocaleSchema,
  hasMessage: z.boolean(),
  blocked: z.boolean(),
});
export type ReceptionistCallSummary = z.infer<typeof ReceptionistCallSummarySchema>;

export const ReceptionistCallDetailSchema = ReceptionistCallSummarySchema.extend({
  message: z.string().nullable(),
  lead: z.array(ReceptionistLeadAnswerSchema),
  links: z.array(z.string()),
  skills: z.array(z.string()),
  /** The live conversation as the receptionist heard and answered it. */
  turns: z.array(ReceptionistHistoryEntrySchema),
  transcript: z.string().nullable(),
  summary: z.string().nullable(),
  recording: z.enum(['none', 'kept', 'deleted']),
  /** The words were erased by `receptionist.retention`. */
  redacted: z.boolean(),
});
export type ReceptionistCallDetail = z.infer<typeof ReceptionistCallDetailSchema>;

export const ReceptionistCallListQuerySchema = z.strictObject({
  outcome: ReceptionistOutcomeSchema.optional(),
  before: IsoDateTimeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ReceptionistCallListQuery = z.infer<typeof ReceptionistCallListQuerySchema>;

export const ReceptionistCallListSchema = z.strictObject({
  calls: z.array(ReceptionistCallSummarySchema),
  /** The `before` of the next page, or `null` at the end. */
  next: IsoDateTimeSchema.nullable(),
});
export type ReceptionistCallList = z.infer<typeof ReceptionistCallListSchema>;

export const ReceptionistAnalyticsQuerySchema = z.strictObject({
  days: z.coerce.number().int().min(1).max(90).optional(),
});

/** `GET …/receptionist/analytics`: the last `days` of calls, by outcome. */
export const ReceptionistAnalyticsSchema = z.strictObject({
  days: z.int().min(1),
  calls: z.int().min(0),
  minutes: z.int().min(0),
  byOutcome: z.record(ReceptionistOutcomeSchema, z.int().min(0)),
});
export type ReceptionistAnalytics = z.infer<typeof ReceptionistAnalyticsSchema>;

/* ------------------------------------------------------ minutes (TASK-334) */

/**
 * A business's receptionist minutes for the current period (`AIP-1`, `PLAN-2`).
 *
 * `metered` is false when the owner's plan has no `receptionist.minutes` cell:
 * the receptionist then answers without a count, as it did before the quota
 * existed. `over` is the one fact that stops calls being answered.
 */
export const ReceptionistMinutesSchema = z
  .object({
    metered: z.boolean(),
    limit: z.int().min(0).nullable(),
    remaining: z.int().min(0).nullable(),
    resetsAt: IsoDateTimeSchema.nullable(),
    over: z.boolean(),
  })
  .strict();
export type ReceptionistMinutes = z.infer<typeof ReceptionistMinutesSchema>;

export const UNMETERED_RECEPTIONIST_MINUTES: ReceptionistMinutes = {
  metered: false,
  limit: null,
  remaining: null,
  resetsAt: null,
  over: false,
};

/** The most minutes one call can spend, whatever a provider reports. */
export const RECEPTIONIST_CALL_MINUTES_MAX = 240;

/** Minutes a call of this length spends: every started minute, none for no time at all. */
export function receptionistMinutesOf(durationSeconds: number | null | undefined): number {
  if (durationSeconds === null || durationSeconds === undefined) return 0;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return Math.min(Math.ceil(durationSeconds / 60), RECEPTIONIST_CALL_MINUTES_MAX);
}
