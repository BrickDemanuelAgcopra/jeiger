/**
 * P99a · `AIP-1` — the receptionist's pure half: the call-flow machine (every
 * transition), the turn parser, FAQ selection, the spam verdict, retention
 * cut-offs, outcomes and the settings rules.
 */

import { describe, expect, it } from 'vitest';

import {
  AdminReceptionistStatusSchema,
  DEFAULT_RECEPTIONIST_CALL_LIMITS,
  DEFAULT_RECEPTIONIST_PHRASES,
  DEFAULT_RECEPTIONIST_SETTINGS,
  mergeLeadAnswers,
  parseReceptionistTurn,
  phraseBookTagOf,
  phraseFor,
  ReceptionistCatalogueSchema,
  receptionistCatalogueOf,
  receptionistForward,
  receptionistOpening,
  receptionistOutcomeOf,
  receptionistRetentionCutoffs,
  receptionistSettingsProblem,
  receptionistSpamVerdict,
  receptionistStep,
  receptionistVoiceIdFor,
  ReceptionistPhrasesSchema,
  ReceptionistRetentionSchema,
  ReceptionistSettingsWriteSchema,
  selectFaq,
  type CallAction,
  type ReceptionistCallState,
  type ReceptionistFlowContext,
  type ReceptionistTurn,
} from '../src/index.js';

const EN = { locale: 'en-US', label: 'English' };
const ES = { locale: 'es-US', label: 'Español' };

function context(overrides: Partial<ReceptionistFlowContext> = {}): ReceptionistFlowContext {
  return {
    businessName: 'Luigi’s',
    agentName: 'Alex',
    languages: [EN],
    greetings: [],
    phrases: DEFAULT_RECEPTIONIST_PHRASES,
    recording: false,
    transferNumber: '+14155550100',
    linkKeys: ['appointment'],
    limits: DEFAULT_RECEPTIONIST_CALL_LIMITS,
    elapsedSeconds: 30,
    ...overrides,
  };
}

function state(overrides: Partial<ReceptionistCallState> = {}): ReceptionistCallState {
  return {
    phase: 'conversation',
    language: 'en-US',
    turns: 0,
    silences: 0,
    menuRepeats: 0,
    history: [],
    ...overrides,
  };
}

const turn = (overrides: Partial<ReceptionistTurn>): ReceptionistTurn => ({
  reply: 'Sure.',
  action: 'answer',
  ...overrides,
});

/** Whether the settings with this patch parse. */
const bad = (patch: object) =>
  ReceptionistSettingsWriteSchema.safeParse({ ...DEFAULT_RECEPTIONIST_SETTINGS, ...patch }).success;

const types = (actions: readonly CallAction[]) => actions.map((action) => action.type);
const spoken = (actions: readonly CallAction[]) =>
  actions.flatMap((action) =>
    action.type === 'say'
      ? [action.line.text]
      : action.type === 'gather'
        ? action.prompt.map((line) => line.text)
        : [],
  );

describe('the opening', () => {
  it('greets with the platform phrase and listens for speech', () => {
    const opening = receptionistOpening(context());
    expect(types(opening.actions)).toEqual(['gather']);
    expect(spoken(opening.actions)).toEqual([
      'Thanks for calling Luigi’s. This is Alex. How can I help you?',
    ]);
    expect(opening.state.phase).toBe('conversation');
    expect(opening.actions[0]).toMatchObject({
      input: 'speech',
      locale: 'en-US',
      timeoutSeconds: 6,
    });
  });

  it('uses the business’s own greeting, starts recording and discloses it', () => {
    const opening = receptionistOpening(
      context({ recording: true, greetings: [{ locale: 'en-us', text: 'Luigi’s, ciao!' }] }),
    );
    expect(types(opening.actions)).toEqual(['record', 'gather']);
    expect(spoken(opening.actions)).toEqual([
      'Luigi’s, ciao!',
      'This call may be recorded and transcribed.',
    ]);
  });

  it('offers the other languages by keypad, each in itself', () => {
    const opening = receptionistOpening(context({ languages: [EN, ES] }));
    expect(opening.state.phase).toBe('language');
    expect(opening.actions[0]).toMatchObject({ type: 'gather', input: 'dtmf', numDigits: 1 });
    expect(spoken(opening.actions).slice(1)).toEqual([
      'For English, press 1.',
      'Para Español, oprima 2.',
    ]);
  });

  it('forwards to the business first when asked, and not without a number', () => {
    const forward = receptionistForward(context());
    expect(forward?.actions).toEqual([
      { type: 'dial', number: '+14155550100', timeoutSeconds: 20 },
    ]);
    expect(forward?.state.phase).toBe('forwarding');
    expect(receptionistForward(context({ transferNumber: null }))).toBeNull();
  });
});

describe('forwarding', () => {
  it('an answered forward ends the call', () => {
    const next = receptionistStep(
      state({ phase: 'forwarding' }),
      { type: 'dial', answered: true },
      context(),
    );
    expect(types(next.actions)).toEqual(['hangup']);
    expect(next.state.phase).toBe('ended');
  });

  it('an unanswered forward hands the call to the AI, recording only from here', () => {
    const next = receptionistStep(
      state({ phase: 'forwarding' }),
      { type: 'dial', answered: false },
      context({ recording: true }),
    );
    expect(types(next.actions)).toEqual(['record', 'gather']);
    expect(next.effects).toEqual({ forwardUnanswered: true });
    expect(next.state.phase).toBe('conversation');
  });
});

describe('the language menu', () => {
  const ctx = context({ languages: [EN, ES] });

  it('a digit chooses the language and asks in it', () => {
    const next = receptionistStep(
      state({ phase: 'language' }),
      { type: 'digits', digits: '2' },
      ctx,
    );
    expect(next.state).toMatchObject({ phase: 'conversation', language: 'es-US' });
    expect(spoken(next.actions)).toEqual(['¿En qué puedo ayudarle?']);
    expect(next.actions[0]).toMatchObject({ locale: 'es-US', input: 'speech' });
  });

  it('a wrong digit repeats the menu once, then falls back to the main language', () => {
    const once = receptionistStep(
      state({ phase: 'language' }),
      { type: 'digits', digits: '7' },
      ctx,
    );
    expect(once.state).toMatchObject({ phase: 'language', menuRepeats: 1 });
    const twice = receptionistStep(once.state, { type: 'silence' }, ctx);
    expect(twice.state).toMatchObject({ phase: 'conversation', language: 'en-US' });
  });
});

describe('the conversation', () => {
  it('answers and listens again, remembering both sides', () => {
    const next = receptionistStep(
      state(),
      { type: 'speech', text: 'Are you open Sunday?', turn: turn({ reply: 'Yes, noon to nine.' }) },
      context(),
    );
    expect(types(next.actions)).toEqual(['gather']);
    expect(spoken(next.actions)).toEqual(['Yes, noon to nine.']);
    expect(next.state.turns).toBe(1);
    expect(next.state.history).toEqual([
      { role: 'caller', text: 'Are you open Sunday?' },
      { role: 'agent', text: 'Yes, noon to nine.' },
    ]);
  });

  it('a failed model asks for a message rather than leaving silence', () => {
    const next = receptionistStep(
      state(),
      { type: 'speech', text: 'Hello?', turn: null },
      context(),
    );
    expect(next.state.phase).toBe('message');
    expect(spoken(next.actions)[0]).toMatch(/leave|say your name/iu);
  });

  it('qualifies a lead and carries the answers out', () => {
    const lead = [{ question: 'What size is the job?', answer: 'Two rooms' }];
    const next = receptionistStep(
      state(),
      {
        type: 'speech',
        text: 'Two rooms',
        turn: turn({ action: 'qualify_lead', reply: 'When?', lead }),
      },
      context(),
    );
    expect(next.effects).toEqual({ lead });
    expect(next.state.phase).toBe('conversation');
  });

  it('takes a message the model already heard, then hangs up', () => {
    const next = receptionistStep(
      state(),
      {
        type: 'speech',
        text: 'Tell Maria I’ll be late',
        turn: turn({
          action: 'take_message',
          reply: 'I’ll let her know.',
          message: 'Running late',
          callerName: 'Sam',
        }),
      },
      context(),
    );
    expect(types(next.actions)).toEqual(['say', 'say', 'hangup']);
    expect(next.effects).toEqual({ message: 'Running late', callerName: 'Sam' });
    expect(next.state.phase).toBe('ended');
  });

  it('asks for the message when the model has not heard one yet', () => {
    const next = receptionistStep(
      state(),
      {
        type: 'speech',
        text: 'Can I leave a message?',
        turn: turn({ action: 'take_message', reply: 'Go ahead.' }),
      },
      context(),
    );
    expect(next.state.phase).toBe('message');
    const taken = receptionistStep(
      next.state,
      { type: 'speech', text: 'Call Sam back', turn: null },
      context(),
    );
    expect(taken.effects).toEqual({ message: 'Call Sam back' });
    expect(types(taken.actions)).toEqual(['say', 'hangup']);
  });

  it('transfers to the business number, and takes a message when it rings out', () => {
    const next = receptionistStep(
      state(),
      { type: 'speech', text: 'A person please', turn: turn({ action: 'transfer' }) },
      context(),
    );
    expect(types(next.actions)).toEqual(['say', 'dial']);
    expect(next.state.phase).toBe('transferring');
    const answered = receptionistStep(next.state, { type: 'dial', answered: true }, context());
    expect(answered.effects).toEqual({ transferred: true });
    expect(answered.state.phase).toBe('ended');
    const missed = receptionistStep(next.state, { type: 'dial', answered: false }, context());
    expect(missed.state.phase).toBe('message');
    expect(spoken(missed.actions)[0]).toMatch(/Nobody is free/u);
  });

  it('never dials without a transfer number', () => {
    const next = receptionistStep(
      state(),
      { type: 'speech', text: 'A person please', turn: turn({ action: 'transfer' }) },
      context({ transferNumber: null }),
    );
    expect(types(next.actions)).toEqual(['gather']);
    expect(next.state.phase).toBe('message');
  });

  it('texts only a link the business has', () => {
    const sent = receptionistStep(
      state(),
      {
        type: 'speech',
        text: 'Book me',
        turn: turn({ action: 'send_link', link: 'appointment', reply: 'Texted.' }),
      },
      context(),
    );
    expect(sent.effects).toEqual({ link: 'appointment' });
    const refused = receptionistStep(
      state(),
      { type: 'speech', text: 'Order', turn: turn({ action: 'send_link', link: 'takeout' }) },
      context(),
    );
    expect(refused.effects).toEqual({});
    expect(spoken(refused.actions)[0]).toMatch(/can’t do that by phone/u);
  });

  it('speaks a skill’s answer, and says so when no skill could run', () => {
    const skill = { key: 'host.current_wait', input: {} };
    const ran = receptionistStep(
      state(),
      {
        type: 'speech',
        text: 'How long is the wait?',
        turn: turn({ action: 'skill', skill }),
        skillResult: {
          spoken: 'About twenty minutes.',
          link: { key: 'waitlist', url: 'https://x.test' },
        },
      },
      context(),
    );
    expect(spoken(ran.actions)).toEqual(['About twenty minutes.']);
    expect(ran.effects).toEqual({ skill: 'host.current_wait', link: 'waitlist' });
    const none = receptionistStep(
      state(),
      {
        type: 'speech',
        text: 'How long?',
        turn: turn({ action: 'skill', skill }),
        skillResult: null,
      },
      context(),
    );
    expect(none.effects).toEqual({});
  });

  it('says goodbye and hangs up', () => {
    const next = receptionistStep(
      state(),
      { type: 'speech', text: 'That’s all', turn: turn({ action: 'goodbye', reply: 'Bye!' }) },
      context(),
    );
    expect(types(next.actions)).toEqual(['say', 'hangup']);
  });

  it('wraps up at the turn limit and at the minute limit', () => {
    const limits = { ...DEFAULT_RECEPTIONIST_CALL_LIMITS, maxTurns: 2 };
    const atTurns = receptionistStep(
      state({ turns: 1 }),
      { type: 'speech', text: 'And?', turn: turn({}) },
      context({ limits }),
    );
    expect(types(atTurns.actions)).toEqual(['say', 'say', 'hangup']);
    const atMinutes = receptionistStep(
      state(),
      { type: 'speech', text: 'And?', turn: turn({}) },
      context({ elapsedSeconds: 600 }),
    );
    expect(atMinutes.state.phase).toBe('ended');
  });

  it('asks again after a silence and hangs up after too many', () => {
    const once = receptionistStep(state(), { type: 'silence' }, context());
    expect(once.state.silences).toBe(1);
    expect(spoken(once.actions)).toEqual(['Sorry, I didn’t catch that. How can I help?']);
    const twice = receptionistStep(once.state, { type: 'silence' }, context());
    expect(types(twice.actions)).toEqual(['say', 'hangup']);
  });

  it('keeps only the latest history', () => {
    let current = state();
    for (let i = 0; i < 15; i += 1) {
      current = receptionistStep(
        current,
        { type: 'speech', text: `q${i}`, turn: turn({ reply: `a${i}` }) },
        context({ limits: { ...DEFAULT_RECEPTIONIST_CALL_LIMITS, maxTurns: 40 } }),
      ).state;
    }
    expect(current.history).toHaveLength(20);
    expect(current.history.at(-1)).toEqual({ role: 'agent', text: 'a14' });
  });

  it('an ended call only hangs up', () => {
    const next = receptionistStep(state({ phase: 'ended' }), { type: 'silence' }, context());
    expect(next.actions).toEqual([{ type: 'hangup' }]);
  });

  it('a silent message phase says goodbye', () => {
    const next = receptionistStep(state({ phase: 'message' }), { type: 'silence' }, context());
    expect(types(next.actions)).toEqual(['say', 'hangup']);
    expect(next.effects).toEqual({});
  });
});

describe('parseReceptionistTurn', () => {
  it('reads a fenced answer strictly', () => {
    expect(parseReceptionistTurn('```json\n{"reply":"Hi","action":"answer"}\n```')).toEqual({
      reply: 'Hi',
      action: 'answer',
    });
  });

  it('refuses prose, unknown actions and unknown fields', () => {
    expect(parseReceptionistTurn('Sure, we open at nine.')).toBeNull();
    expect(parseReceptionistTurn('{"reply":"Hi","action":"refund"}')).toBeNull();
    expect(parseReceptionistTurn('{"reply":"Hi","action":"answer","dial":"+1"}')).toBeNull();
    expect(parseReceptionistTurn('{"reply":"","action":"answer"}')).toBeNull();
  });
});

describe('selectFaq', () => {
  const faq = [
    { question: 'Do you deliver?', answer: 'Within five miles.' },
    { question: 'Parking?', answer: 'Street parking only.' },
    { question: 'Gluten free options?', answer: 'Yes, pasta and pizza.' },
  ];

  it('ranks by shared words, ties in the business’s order', () => {
    expect(selectFaq(faq, 'is there parking nearby', 2).map((entry) => entry.question)).toEqual([
      'Parking?',
      'Do you deliver?',
    ]);
    expect(selectFaq(faq, 'GLUTEN-free pizza?', 1)[0]?.question).toBe('Gluten free options?');
    expect(selectFaq(faq, 'x', 0)).toEqual([]);
  });
});

describe('spam, retention and outcomes', () => {
  const rules = { maxCallsPerNumberPerHour: 3, refuseWithheldNumbers: true };

  it('decides spam in a fixed order', () => {
    expect(
      receptionistSpamVerdict({ withheld: true, blocked: false, callsInLastHour: 0, rules }),
    ).toBe('withheld');
    expect(
      receptionistSpamVerdict({
        withheld: true,
        blocked: false,
        callsInLastHour: 0,
        rules: { ...rules, refuseWithheldNumbers: false },
      }),
    ).toBeNull();
    expect(
      receptionistSpamVerdict({ withheld: false, blocked: true, callsInLastHour: 0, rules }),
    ).toBe('blocked');
    expect(
      receptionistSpamVerdict({ withheld: false, blocked: false, callsInLastHour: 3, rules }),
    ).toBe('rate');
    expect(
      receptionistSpamVerdict({ withheld: false, blocked: false, callsInLastHour: 2, rules }),
    ).toBeNull();
  });

  it('cuts recordings before transcripts', () => {
    const now = new Date('2026-09-29T00:00:00Z');
    const cut = receptionistRetentionCutoffs(now, { recordingDays: 30, transcriptDays: 90 });
    expect(cut.recordingsBefore.toISOString()).toBe('2026-08-30T00:00:00.000Z');
    expect(cut.transcriptsBefore.toISOString()).toBe('2026-07-01T00:00:00.000Z');
    expect(
      ReceptionistRetentionSchema.safeParse({ recordingDays: 91, transcriptDays: 90 }).success,
    ).toBe(false);
  });

  it('lists a call under the most useful thing that happened', () => {
    const base = { turns: 2, message: null, lead: [], links: [], skills: [], transferred: false };
    expect(receptionistOutcomeOf({ ...base, transferred: true, message: 'x' })).toBe('transferred');
    expect(receptionistOutcomeOf({ ...base, message: 'x', links: ['a'] })).toBe('message');
    expect(receptionistOutcomeOf({ ...base, lead: [{ question: 'q', answer: 'a' }] })).toBe('lead');
    expect(receptionistOutcomeOf({ ...base, links: ['appointment'] })).toBe('link_sent');
    expect(receptionistOutcomeOf({ ...base, skills: ['host.current_wait'] })).toBe('skill');
    expect(receptionistOutcomeOf(base)).toBe('answered');
    expect(receptionistOutcomeOf({ ...base, turns: 0 })).toBe('abandoned');
  });

  it('merges lead answers, the later replacing the earlier', () => {
    expect(
      mergeLeadAnswers(
        [
          { question: 'Budget?', answer: '1k' },
          { question: 'When?', answer: 'May' },
        ],
        [{ question: 'budget?', answer: '2k' }],
      ),
    ).toEqual([
      { question: 'budget?', answer: '2k' },
      { question: 'When?', answer: 'May' },
    ]);
  });
});

describe('settings and catalogues', () => {
  const catalogue = {
    languages: [EN, ES],
    voices: [
      { key: 'warm', label: 'Warm', voices: { 'en-US': { telnyx: 'Polly.Joanna-Neural' } } },
    ],
  };

  it('the defaults parse and pass the catalogue', () => {
    expect(ReceptionistSettingsWriteSchema.parse(DEFAULT_RECEPTIONIST_SETTINGS)).toEqual(
      DEFAULT_RECEPTIONIST_SETTINGS,
    );
    expect(receptionistSettingsProblem(DEFAULT_RECEPTIONIST_SETTINGS, catalogue)).toBeNull();
    expect(ReceptionistPhrasesSchema.safeParse(DEFAULT_RECEPTIONIST_PHRASES).success).toBe(true);
  });

  it('refuses a repeated language, a stray greeting and after-hours with no number', () => {
    expect(bad({ languages: ['en-US'] })).toBe(false);
    expect(bad({ greetings: [{ locale: 'fr-FR', text: 'Bonjour' }] })).toBe(false);
    expect(bad({ mode: 'after_hours' })).toBe(false);
    expect(bad({ mode: 'after_hours', transferNumber: '+14155550100' })).toBe(true);
    expect(bad({ appointmentUrl: 'http://example.com/book' })).toBe(false);
  });

  it('names a language or voice the platform cannot serve', () => {
    const settings = { ...DEFAULT_RECEPTIONIST_SETTINGS, languages: ['es-US'] };
    expect(receptionistSettingsProblem(settings, catalogue)).toEqual({
      field: 'voice',
      message: 'That voice does not speak es-US.',
    });
    expect(
      receptionistSettingsProblem({ ...DEFAULT_RECEPTIONIST_SETTINGS, locale: 'de-DE' }, catalogue),
    ).toMatchObject({ field: 'locale' });
    expect(
      receptionistSettingsProblem({ ...DEFAULT_RECEPTIONIST_SETTINGS, voice: 'robot' }, catalogue),
    ).toMatchObject({ field: 'voice', message: 'No such voice.' });
  });

  it('resolves phrases by tag, then subtag, then English', () => {
    expect(phraseFor(DEFAULT_RECEPTIONIST_PHRASES, 'es-MX', 'goodbye')).toBe(
      'Gracias por llamar. Adiós.',
    );
    expect(phraseFor(DEFAULT_RECEPTIONIST_PHRASES, 'de-DE', 'goodbye')).toBe(
      'Thanks for calling. Goodbye.',
    );
    expect(
      phraseFor(DEFAULT_RECEPTIONIST_PHRASES, 'en', 'languageOption', {
        language: 'English',
        digit: '1',
      }),
    ).toBe('For English, press 1.');
  });
});

describe('receptionistCatalogueOf (P99c)', () => {
  const catalogue = receptionistCatalogueOf({
    languages: [
      { locale: 'en-US', label: 'English' },
      { locale: 'fr-CA', label: 'Français' },
    ],
    voices: [
      {
        key: 'warm',
        label: 'Warm',
        voices: {
          'en-US': { telnyx: 'Polly.Joanna-Neural' },
          'fr-CA': { telnyx: 'Polly.Gabrielle' },
        },
      },
    ],
    phrases: DEFAULT_RECEPTIONIST_PHRASES,
    businessName: 'Luigi’s',
    agentName: 'Gia',
    numbersAvailable: false,
  });

  it('is its own wire schema, naming each voice by its languages and never its provider ids', () => {
    expect(ReceptionistCatalogueSchema.parse(catalogue)).toEqual(catalogue);
    expect(catalogue.voices).toEqual([{ key: 'warm', label: 'Warm', locales: ['en-US', 'fr-CA'] }]);
    expect(JSON.stringify(catalogue)).not.toContain('Polly');
  });

  it('says what a caller hears in each language, falling back as the call does', () => {
    expect(catalogue.spoken[0]?.greeting).toBe(
      'Thanks for calling Luigi’s. This is Gia. How can I help you?',
    );
    // No French copy ships: the call falls back to English, so the form says so too.
    expect(catalogue.spoken[1]).toEqual({
      locale: 'fr-CA',
      greeting: phraseFor(DEFAULT_RECEPTIONIST_PHRASES, 'fr-CA', 'greeting', {
        businessName: 'Luigi’s',
        agentName: 'Gia',
      }),
      recordingDisclosure: 'This call may be recorded and transcribed.',
    });
    expect(catalogue.numbersAvailable).toBe(false);
  });
});

describe('what the admin console reads (P99d)', () => {
  it('names the phrase-book language a call is spoken from: exact, then subtag, then en', () => {
    const book = { en: {}, es: {}, 'fr-CA': {} };
    expect(phraseBookTagOf(book, 'es-US')).toBe('es');
    expect(phraseBookTagOf(book, 'FR-ca')).toBe('fr-CA');
    expect(phraseBookTagOf(book, 'de-DE')).toBe('en');
    // The tag it names is the one phraseFor speaks from — never a restatement.
    for (const locale of ['en-US', 'es-US', 'es-MX', 'de-DE']) {
      const tag = phraseBookTagOf(DEFAULT_RECEPTIONIST_PHRASES, locale);
      expect(phraseFor(DEFAULT_RECEPTIONIST_PHRASES, locale, 'goodbye')).toBe(
        DEFAULT_RECEPTIONIST_PHRASES[tag]?.goodbye,
      );
    }
  });

  it('finds a voice id by exact tag only, per provider', () => {
    const voice = {
      key: 'warm',
      label: 'Warm',
      voices: { 'en-US': { telnyx: 'Polly.Joanna-Neural' }, 'es-US': { other: 'x' } },
    };
    expect(receptionistVoiceIdFor(voice, 'EN-us', 'telnyx')).toBe('Polly.Joanna-Neural');
    // A voice is language-specific: es-MX never borrows es-US.
    expect(receptionistVoiceIdFor(voice, 'es-MX', 'other')).toBeUndefined();
    // Listed for the language but not for this provider: the provider's default voice.
    expect(receptionistVoiceIdFor(voice, 'es-US', 'telnyx')).toBeUndefined();
    expect(receptionistVoiceIdFor(undefined, 'en-US', 'telnyx')).toBeUndefined();
  });

  it('is a strict wire schema that carries no business', () => {
    const status = {
      providers: [
        {
          key: 'telnyx',
          listed: true,
          implemented: true,
          credentials: true,
          webhookBase: false,
          incomingUrl: null,
          liveNumbers: 0,
        },
      ],
      preferred: null,
      switchedOn: 0,
    };
    expect(AdminReceptionistStatusSchema.parse(status)).toEqual(status);
    expect(AdminReceptionistStatusSchema.safeParse({ ...status, businesses: ['b1'] }).success).toBe(
      false,
    );
  });
});
