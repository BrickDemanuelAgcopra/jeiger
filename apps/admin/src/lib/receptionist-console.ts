/**
 * AI ▸ Receptionist/Host's arithmetic (`AIP-1`, `AI-1`, feature map §23, §40 ·
 * P99d · TASK-099d) — pure, so `test/unit/receptionist-console.test.ts` holds
 * it to the contracts the call itself runs on.
 *
 * Everything this screen shows about the catalogues is **a resolution the call
 * performs**, drawn for every offered language at once: which provider voice a
 * voice speaks with (`receptionistVoiceIdFor`, the call's own lookup), and which
 * phrase-book language a caller hears (`phraseBookTagOf`, the tag `phraseFor`
 * speaks from). Neither is restated here; a table that restated them would
 * agree today and drift on the next change to the call.
 *
 * The values are the **global** rows or the catalogue default, because every
 * `receptionist.*` key is catalogued `scope: 'global'` — `PromptStatus`'s rule.
 * A value that no longer parses with its catalogue schema reads as `undefined`
 * and the page says the row could not be read, never an empty table.
 */

import {
  HostPhrasesSchema,
  ReceptionistLanguageSchema,
  ReceptionistPhrasesSchema,
  ReceptionistVoiceSchema,
  TelephonyProviderKeySchema,
  phraseBookTagOf,
  receptionistVoiceIdFor,
  type AnalyticsDashboardResponse,
  type HostPhrases,
  type ReceptionistLanguage,
  type ReceptionistPhrases,
  type ReceptionistVoice,
} from '@jeiger/contracts';
import { z } from 'zod';

/** The slice of a config setting this module reads (`ConfigSetting`'s shape). */
export interface SettingLike {
  readonly key: string;
  readonly default?: unknown;
  readonly rows: readonly { readonly scope: string; readonly value: unknown }[];
}

/** The global row where one is written, else the catalogue's default, parsed. */
export function globalValueOf<T>(
  settings: readonly SettingLike[],
  key: string,
  schema: z.ZodType<T>,
): T | undefined {
  const setting = settings.find((entry) => entry.key === key);
  if (setting === undefined) return undefined;
  const written = setting.rows.find((row) => row.scope === 'global');
  const parsed = schema.safeParse(written === undefined ? setting.default : written.value);
  return parsed.success ? parsed.data : undefined;
}

/** The four catalogue rows this screen draws, each `undefined` when unreadable. */
export interface ReceptionistCatalogueRows {
  readonly providers: readonly string[] | undefined;
  readonly languages: readonly ReceptionistLanguage[] | undefined;
  readonly voices: readonly ReceptionistVoice[] | undefined;
  readonly phrases: ReceptionistPhrases | undefined;
  readonly hostPhrases: HostPhrases | undefined;
}

export function catalogueRowsOf(settings: readonly SettingLike[]): ReceptionistCatalogueRows {
  return {
    providers: globalValueOf(
      settings,
      'receptionist.telephony_providers',
      z.array(TelephonyProviderKeySchema),
    ),
    languages: globalValueOf(
      settings,
      'receptionist.languages',
      z.array(ReceptionistLanguageSchema),
    ),
    voices: globalValueOf(settings, 'receptionist.voices', z.array(ReceptionistVoiceSchema)),
    phrases: globalValueOf(settings, 'receptionist.phrases', ReceptionistPhrasesSchema),
    hostPhrases: globalValueOf(settings, 'receptionist.host_phrases', HostPhrasesSchema),
  };
}

/* ------------------------------------------------------------- voices */

export interface VoiceCell {
  readonly locale: string;
  /**
   * The voice lists this language. When it does not, a business speaking the
   * language cannot choose the voice at all — `receptionistSettingsProblem`
   * refuses the save.
   */
  readonly speaks: boolean;
  /**
   * Per provider, the provider's own voice id — `undefined` means the call is
   * spoken in that provider's default voice, which is allowed and audible.
   */
  readonly ids: Readonly<Record<string, string | undefined>>;
}

export interface VoiceRow {
  readonly key: string;
  readonly label: string;
  readonly cells: readonly VoiceCell[];
}

export function voiceCoverage(
  languages: readonly ReceptionistLanguage[],
  voices: readonly ReceptionistVoice[],
  providers: readonly string[],
): VoiceRow[] {
  return voices.map((voice) => {
    const tags = new Set(Object.keys(voice.voices).map((tag) => tag.toLowerCase()));
    return {
      key: voice.key,
      label: voice.label,
      cells: languages.map((language) => ({
        locale: language.locale,
        speaks: tags.has(language.locale.toLowerCase()),
        ids: Object.fromEntries(
          providers.map((provider) => [
            provider,
            receptionistVoiceIdFor(voice, language.locale, provider),
          ]),
        ),
      })),
    };
  });
}

/**
 * Offered languages no voice speaks. A business cannot pick such a language
 * with any voice, so offering it offers nothing — the one misconfiguration of
 * the two rows that no save of either row refuses.
 */
export function unvoicedLanguages(
  rows: readonly VoiceRow[],
  languages: readonly ReceptionistLanguage[],
): string[] {
  return languages
    .map((language) => language.locale)
    .filter(
      (locale) =>
        !rows.some((row) => row.cells.some((cell) => cell.locale === locale && cell.speaks)),
    );
}

/* ------------------------------------------------------------ phrases */

export interface PhraseRow {
  readonly locale: string;
  readonly label: string;
  /** The `receptionist.phrases` language a caller in `locale` hears. */
  readonly spokenFrom: string;
  /** The `receptionist.host_phrases` language Host mode answers in; `undefined` when unreadable. */
  readonly hostFrom: string | undefined;
}

export function phraseCoverage(
  languages: readonly ReceptionistLanguage[],
  phrases: ReceptionistPhrases,
  hostPhrases: HostPhrases | undefined,
): PhraseRow[] {
  return languages.map((language) => ({
    locale: language.locale,
    label: language.label,
    spokenFrom: phraseBookTagOf(phrases, language.locale),
    hostFrom: hostPhrases === undefined ? undefined : phraseBookTagOf(hostPhrases, language.locale),
  }));
}

/** Whether a resolved tag is the language itself (or its subtag) rather than the English fallback. */
export function isOwnLanguage(locale: string, tag: string): boolean {
  const lower = locale.toLowerCase();
  return tag.toLowerCase() === lower || tag.toLowerCase() === lower.split('-')[0];
}

/* ----------------------------------------------------------- analytics */

const PREFIX = 'receptionist.';

/**
 * The receptionist's figures out of §40's `admin-business` dashboard — every
 * business summed — and nothing else, for `AnalyticsFigures` to draw below
 * this screen. The dashboard is the one that already carries §34's
 * `receptionist.*` metrics; a second read of the same facts would be a second
 * number for one question.
 */
export function receptionistFiguresOf(
  response: AnalyticsDashboardResponse,
): AnalyticsDashboardResponse {
  return {
    ...response,
    metrics: response.metrics.filter((entry) => entry.metric.startsWith(PREFIX)),
    ratios: response.ratios.filter((entry) => entry.ratio.startsWith(PREFIX)),
    breakdowns: response.breakdowns.filter((entry) => entry.metric.startsWith(PREFIX)),
    hourOfDay: response.hourOfDay.filter((entry) => entry.metric.startsWith(PREFIX)),
    coverage: response.coverage.filter((entry) => entry.source === 'receptionist'),
  };
}
