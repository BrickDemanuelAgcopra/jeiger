/**
 * AI ▸ Receptionist/Host (P99d · `AIP-1`, `AI-1`): what the page resolves from
 * the `receptionist.*` rows, held to the contracts the call itself runs on.
 */

import {
  CONFIG_KEYS,
  DEFAULT_HOST_PHRASES,
  DEFAULT_RECEPTIONIST_PHRASES,
  DEFAULT_RECEPTIONIST_SETTINGS,
  ReceptionistLanguageSchema,
  phraseFor,
  receptionistSettingsProblem,
  type AnalyticsDashboardResponse,
  type ReceptionistLanguage,
  type ReceptionistVoice,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AI_CONSOLES } from '@/lib/ai-consoles';
import {
  catalogueRowsOf,
  globalValueOf,
  isOwnLanguage,
  phraseCoverage,
  receptionistFiguresOf,
  unvoicedLanguages,
  voiceCoverage,
} from '@/lib/receptionist-console';

const LANGUAGES: ReceptionistLanguage[] = [
  { locale: 'en-US', label: 'English' },
  { locale: 'es-US', label: 'Español' },
  { locale: 'fr-CA', label: 'Français' },
  { locale: 'de-DE', label: 'Deutsch' },
];

const VOICES: ReceptionistVoice[] = [
  {
    key: 'warm',
    label: 'Warm',
    voices: {
      'en-US': { telnyx: 'Polly.Joanna-Neural' },
      'ES-us': { telnyx: 'Polly.Lupe-Neural' },
      'fr-CA': {},
    },
  },
  { key: 'calm', label: 'Calm', voices: { 'en-US': { telnyx: 'Polly.Matthew-Neural' } } },
];

describe('the receptionist rows this section owns', () => {
  it('claims every `receptionist.*` row the catalogue carries, and nothing else', () => {
    const catalogued = CONFIG_KEYS.map((entry) => entry.key).filter((key) =>
      key.startsWith('receptionist.'),
    );
    expect([...AI_CONSOLES['receptionist-host'].keys].toSorted()).toEqual(catalogued.toSorted());
    expect(AI_CONSOLES['receptionist-host'].flags).toEqual(['ai_receptionist']);
    expect(AI_CONSOLES['receptionist-host'].grants).toEqual(['receptionist']);
  });
});

describe('globalValueOf', () => {
  const setting = (value?: unknown) => ({
    key: 'receptionist.languages',
    default: [{ locale: 'en-US', label: 'English' }],
    rows: value === undefined ? [] : [{ scope: 'global', value }],
  });
  const schema = z.array(ReceptionistLanguageSchema);

  it('reads the global row, else the default', () => {
    expect(globalValueOf([setting()], 'receptionist.languages', schema)).toEqual([
      { locale: 'en-US', label: 'English' },
    ]);
    expect(
      globalValueOf(
        [setting([{ locale: 'es-US', label: 'Español' }])],
        'receptionist.languages',
        schema,
      ),
    ).toEqual([{ locale: 'es-US', label: 'Español' }]);
  });

  it('answers undefined for a missing key or a value its schema refuses — never an empty list', () => {
    expect(globalValueOf([], 'receptionist.languages', schema)).toBeUndefined();
    expect(globalValueOf([setting('nope')], 'receptionist.languages', schema)).toBeUndefined();
  });

  it('reads the shipped defaults for every catalogue row the page draws', () => {
    const settings = CONFIG_KEYS.filter((entry) => entry.key.startsWith('receptionist.')).map(
      (entry) => ({ key: entry.key, default: entry.default, rows: [] }),
    );
    const rows = catalogueRowsOf(settings);
    expect(rows.providers).toEqual(['telnyx']);
    expect(rows.languages?.map((language) => language.locale)).toEqual(['en-US', 'es-US']);
    expect(rows.voices?.map((voice) => voice.key)).toEqual(['warm', 'calm']);
    expect(rows.phrases).toEqual(DEFAULT_RECEPTIONIST_PHRASES);
    expect(rows.hostPhrases).toEqual(DEFAULT_HOST_PHRASES);
  });
});

describe('voiceCoverage', () => {
  const rows = voiceCoverage(LANGUAGES, VOICES, ['telnyx', 'other']);

  it('draws each voice in each offered language with each provider id, case-insensitively', () => {
    const warm = rows[0];
    expect(warm?.cells.map((cell) => [cell.locale, cell.speaks])).toEqual([
      ['en-US', true],
      ['es-US', true],
      ['fr-CA', true],
      ['de-DE', false],
    ]);
    expect(warm?.cells[1]?.ids).toEqual({ telnyx: 'Polly.Lupe-Neural', other: undefined });
    // Listed for the language but for no provider: the provider's default voice.
    expect(warm?.cells[2]?.ids).toEqual({ telnyx: undefined, other: undefined });
  });

  it('marks a voice as speaking a language exactly when a save choosing both is accepted', () => {
    for (const row of rows) {
      for (const cell of row.cells) {
        const problem = receptionistSettingsProblem(
          { ...DEFAULT_RECEPTIONIST_SETTINGS, locale: cell.locale, languages: [], voice: row.key },
          { languages: LANGUAGES, voices: VOICES },
        );
        expect(problem === null, `${row.key} × ${cell.locale}`).toBe(cell.speaks);
      }
    }
  });

  it('names the offered languages no voice speaks — which no business can choose', () => {
    expect(unvoicedLanguages(rows, LANGUAGES)).toEqual(['de-DE']);
    expect(
      unvoicedLanguages(voiceCoverage(LANGUAGES.slice(0, 2), VOICES, []), LANGUAGES.slice(0, 2)),
    ).toEqual([]);
  });
});

describe('phraseCoverage', () => {
  it('says which book each language is spoken from, as phraseFor resolves it', () => {
    const rows = phraseCoverage(LANGUAGES, DEFAULT_RECEPTIONIST_PHRASES, DEFAULT_HOST_PHRASES);
    expect(rows.map((row) => [row.locale, row.spokenFrom, row.hostFrom])).toEqual([
      ['en-US', 'en', 'en'],
      ['es-US', 'es', 'es'],
      ['fr-CA', 'en', 'en'],
      ['de-DE', 'en', 'en'],
    ]);
    for (const row of rows) {
      expect(phraseFor(DEFAULT_RECEPTIONIST_PHRASES, row.locale, 'goodbye')).toBe(
        DEFAULT_RECEPTIONIST_PHRASES[row.spokenFrom]?.goodbye,
      );
    }
  });

  it('tells its own language from the English fallback', () => {
    expect(isOwnLanguage('es-US', 'es')).toBe(true);
    expect(isOwnLanguage('en-US', 'en')).toBe(true);
    expect(isOwnLanguage('fr-CA', 'fr-CA')).toBe(true);
    expect(isOwnLanguage('fr-CA', 'en')).toBe(false);
  });

  it('leaves Host mode unread rather than guessing', () => {
    const [row] = phraseCoverage(LANGUAGES, DEFAULT_RECEPTIONIST_PHRASES, undefined);
    expect(row?.hostFrom).toBeUndefined();
  });
});

describe('receptionistFiguresOf', () => {
  const series = (metric: string) => ({
    metric,
    label: metric,
    unit: 'count' as const,
    aggregate: 'sum' as const,
    currency: null,
    total: 3,
    series: [],
  });
  const response: AnalyticsDashboardResponse = {
    dashboard: 'admin-business',
    subject: { type: 'business', id: null },
    from: '2026-09-01',
    to: '2026-09-28',
    timezone: 'UTC',
    metrics: [
      series('business.page_view'),
      series('receptionist.calls'),
      series('receptionist.call_minutes'),
    ],
    ratios: [{ ratio: 'ads.ctr', label: 'CTR', currency: null, value: 0.1 }],
    breakdowns: [
      {
        metric: 'receptionist.calls',
        dimension: 'type',
        currency: null,
        rows: [{ value: 'message', total: 2 }],
      },
      { metric: 'ads.clicks', dimension: 'type', currency: null, rows: [] },
    ],
    hourOfDay: [{ metric: 'business.page_view', hours: Array.from({ length: 24 }, () => 0) }],
    coverage: [
      { source: 'receptionist', missing: ['2026-09-02'] },
      { source: 'ads', missing: [] },
    ],
  };

  it('keeps the receptionist figures and their coverage, and nothing else', () => {
    const slice = receptionistFiguresOf(response);
    expect(slice.metrics.map((entry) => entry.metric)).toEqual([
      'receptionist.calls',
      'receptionist.call_minutes',
    ]);
    expect(slice.breakdowns.map((entry) => entry.metric)).toEqual(['receptionist.calls']);
    expect(slice.ratios).toEqual([]);
    expect(slice.hourOfDay).toEqual([]);
    expect(slice.coverage).toEqual([{ source: 'receptionist', missing: ['2026-09-02'] }]);
    expect(slice.from).toBe(response.from);
  });
});
