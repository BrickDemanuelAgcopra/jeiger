/**
 * AI ▸ Receptionist/Host (`AIP-1`, `AI-1`, feature map §23, §33, §40 · P99d ·
 * TASK-099d over P99a–c's API, ADR-133, ADR-134).
 *
 * Feature map §23's Super Admin column is "subscription eligibility, telephony
 * provider, voice catalog, RAG/LLM config, retention/security, analytics", and
 * this page is those six panels, then the rows themselves through the one
 * config editor. It replaces P84d's placeholder.
 *
 * ## Explained, then edited through the editors that own it
 *
 * Every rule is a `receptionist.*` config row (all thirteen claimed here —
 * `lib/ai-consoles.ts`), the `ai_receptionist` flag or the `receptionist` plan
 * cell, and none has a second write path on this page. What a row cannot say
 * is whether this deployment can take a call at all — an adapter implementing
 * the provider, its credentials and its **public webhook base**, which are
 * environment values — so that is the one narrow read on the owner,
 * `GET /admin/ai/receptionist`, which also counts live numbers and switched-on
 * businesses and **names none of them**.
 *
 * ## Resolutions, not restatements
 *
 * The voice table and the phrase table are what the call resolves for each
 * offered language, drawn through the contracts functions the call itself
 * runs (`receptionistVoiceIdFor`, `phraseBookTagOf`) — `lib/receptionist-console.ts`.
 * An operator adding a language learns here, before a caller does, that no
 * voice speaks it or that it will be spoken in English.
 *
 * ## No business's calls
 *
 * There is no admin read of a call, a transcript or a caller, and this page
 * does not borrow one: a console listing who rang which business would be a
 * surveillance tool over people who never agreed to JEIGER (PRD §12 q879's
 * position, q904). The figures at the foot are §34's, every business summed.
 */

import {
  ReceptionistCallLimitsSchema,
  ReceptionistRetentionSchema,
  ReceptionistSpamRulesSchema,
  analyticsRangeOf,
  analyticsRangePresetOf,
} from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';
import type { Metadata } from 'next';
import { z } from 'zod';

import { AiConsoleRules, CapabilityPanel, PromptStatus } from '@/components/ai/ai-panels';
import { AnalyticsFigures, AnalyticsRangeLinks } from '@/components/analytics/analytics-console';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import {
  catalogueRowsOf,
  globalValueOf,
  isOwnLanguage,
  phraseCoverage,
  receptionistFiguresOf,
  unvoicedLanguages,
  voiceCoverage,
} from '@/lib/receptionist-console';
import { aiStatus, promptKeys, receptionistStatus } from '@/lib/server/ai';
import { adminDashboard } from '@/lib/server/analytics';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';
import { plansGranting } from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Receptionist/Host' };

const PATH = '/ai/receptionist-host';

export default async function AiReceptionistHostPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  // The query first: a page that reads the clock before anything dynamic
  // fails `next build`'s prerender (P89c).
  const params = await searchParams;
  const preset = analyticsRangePresetOf(params['days']);
  const range = analyticsRangeOf(preset, new Date());

  const [session, status, registered, settings, flags, telephony, plans, dashboard] =
    await Promise.all([
      currentSession(),
      aiStatus(),
      promptKeys(),
      listConfig(),
      listFlags(),
      receptionistStatus(),
      plansGranting('receptionist', 'business'),
      adminDashboard('admin-business', range),
    ]);

  const rows = settings.ok ? catalogueRowsOf(settings.data) : undefined;
  const number = (key: string): number | undefined =>
    settings.ok ? globalValueOf(settings.data, key, z.number()) : undefined;
  const limits = settings.ok
    ? globalValueOf(settings.data, 'receptionist.call_limits', ReceptionistCallLimitsSchema)
    : undefined;
  const spam = settings.ok
    ? globalValueOf(settings.data, 'receptionist.spam', ReceptionistSpamRulesSchema)
    : undefined;
  const retention = settings.ok
    ? globalValueOf(settings.data, 'receptionist.retention', ReceptionistRetentionSchema)
    : undefined;
  const cron = settings.ok
    ? globalValueOf(settings.data, 'receptionist.retention_cron', z.string())
    : undefined;

  const providerKeys = telephony.ok
    ? telephony.data.providers.map((provider) => provider.key)
    : (rows?.providers ?? []);
  const voices =
    rows?.languages !== undefined && rows.voices !== undefined
      ? voiceCoverage(rows.languages, rows.voices, providerKeys)
      : undefined;
  const unvoiced =
    voices !== undefined && rows?.languages !== undefined
      ? unvoicedLanguages(voices, rows.languages)
      : [];
  const phrases =
    rows?.languages !== undefined && rows.phrases !== undefined
      ? phraseCoverage(rows.languages, rows.phrases, rows.hostPhrases)
      : undefined;
  const turnTimeout = number('receptionist.turn_timeout_ms');
  const faqTopK = number('receptionist.faq_top_k');

  return (
    <>
      <PageHeader
        title="Receptionist/Host"
        description="A business's phone, answered by an AI receptionist on a number JEIGER gives it — and, for a restaurant, Host mode's bookings, waitlist and dietary answers. The platform's rules only: every setting, number and call belongs to its business."
      />

      <Panel
        title="Who can have it"
        description="Subscription eligibility: a flag, a plan cell, asked of the owner on every call."
      >
        <div className="space-y-3 text-sm text-foreground-muted" data-testid="receptionist-who">
          <p>
            A business&rsquo;s receptionist answers only while the <Key>ai_receptionist</Key> flag
            is on for it (targeting at{' '}
            <EditorLink href="/system/feature-flags">System ▸ Feature Flags</EditorLink>) and its{' '}
            <strong>owner&rsquo;s</strong> plan grants <Key>receptionist</Key>, with the
            listing&rsquo;s categories (<Key>TAX-4</Key>&rsquo;s category eligibility). Both are
            asked <strong>on every call</strong>, not when the business switched it on: a lapsed
            add-on stops the next call, which hears &ldquo;not taking calls&rdquo; and is recorded{' '}
            <Key>refused</Key>. The same question gates switching it on and buying a number;
            switching it off, releasing the number, reading the call log and blocking a caller are
            never gated.
          </p>
          <div data-testid="receptionist-plans">
            {plans.ok ? (
              plans.data.length === 0 ? (
                <p>
                  <strong className="text-foreground">No business plan grants it</strong>, so every
                  business&rsquo;s calls are refused until one does (
                  <EditorLink href="/subscriptions/entitlements">
                    Subscriptions ▸ Entitlements
                  </EditorLink>
                  ).
                </p>
              ) : (
                <p>
                  Granted by{' '}
                  {plans.data.map((plan, index) => (
                    <span key={plan.id}>
                      {index > 0 ? ', ' : null}
                      <strong className="text-foreground">{plan.name}</strong> (
                      <Key>{plan.slug}</Key>)
                    </span>
                  ))}
                  , edited at{' '}
                  <EditorLink href="/subscriptions/entitlements">
                    Subscriptions ▸ Entitlements
                  </EditorLink>
                  .
                </p>
              )
            ) : (
              <ReadNotice reason={plans.reason} />
            )}
          </div>
          <p>
            In the business dashboard every screen asks <Key>permission.reservation.manage</Key> at
            the business (Owner, Manager and Restaurant Host). <strong>Host mode</strong> — a
            restaurant&rsquo;s bookings, waitlist, current wait, dietary answers and takeout links
            on the same call — additionally asks the <Key>restaurant</Key> flag for the
            listing&rsquo;s country and, for booking and the line, the owner&rsquo;s{' '}
            <Key>reservations</Key> (
            <EditorLink href="/restaurants/reservations">Restaurants ▸ Reservations</EditorLink>
            ). A call has no request context, so a flag targeted by anything but country is off for
            it (PRD §12 q900).
          </p>
          {telephony.ok ? (
            <p data-testid="receptionist-switched-on">
              <strong className="text-foreground">
                {telephony.data.switchedOn.toLocaleString('en')}
              </strong>{' '}
              {telephony.data.switchedOn === 1 ? 'business has' : 'businesses have'} it switched on.
            </p>
          ) : null}
        </div>
      </Panel>

      <Panel
        title="Telephony provider"
        description="Whether this deployment can take a call: what the config row lists, what this build implements, and what is deployed."
      >
        {telephony.ok ? (
          <div className="space-y-3">
            <table className="w-full text-left text-sm" data-testid="receptionist-providers">
              <caption className="sr-only">Telephony providers</caption>
              <thead className="text-foreground-muted">
                <tr>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Provider
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Listed
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Implemented
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Credentials
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Webhook base
                  </th>
                  <th scope="col" className="py-1.5 font-medium">
                    Live numbers
                  </th>
                </tr>
              </thead>
              <tbody>
                {telephony.data.providers.map((provider) => (
                  <tr key={provider.key} className="border-t border-border align-top">
                    <th scope="row" className="py-1.5 pr-4 font-mono font-normal">
                      {provider.key}
                    </th>
                    <td className="py-1.5 pr-4">{yesNo(provider.listed)}</td>
                    <td className="py-1.5 pr-4">{yesNo(provider.implemented)}</td>
                    <td className="py-1.5 pr-4">
                      {provider.implemented ? yesNo(provider.credentials) : '—'}
                    </td>
                    <td className="py-1.5 pr-4">
                      {provider.implemented ? yesNo(provider.webhookBase) : '—'}
                      {provider.incomingUrl === null ? null : (
                        <span className="block break-all font-mono text-xs text-foreground-muted">
                          {provider.incomingUrl}
                        </span>
                      )}
                    </td>
                    <td className="py-1.5">{provider.liveNumbers.toLocaleString('en')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-sm" data-testid="receptionist-preferred">
              {telephony.data.preferred === null ? (
                <>
                  <strong>No provider can sell a number here</strong>, so a business asking for one
                  is refused and its dashboard says so instead of offering the button. Numbers
                  already given keep answering.
                </>
              ) : (
                <>
                  A new number is bought from <Key>{telephony.data.preferred}</Key> — the first
                  listed provider that is implemented and deployed.
                </>
              )}
            </p>
            <p className="text-sm text-foreground-muted">
              The list is <Key>receptionist.telephony_providers</Key>, below. Credentials and the
              public webhook base are <strong>environment values, never config rows</strong> — for
              Telnyx, <Key>TELNYX_API_KEY</Key>, <Key>TELNYX_PUBLIC_KEY</Key> and{' '}
              <Key>TELNYX_OUTBOUND_VOICE_PROFILE_ID</Key>, and{' '}
              <Key>TELNYX_VOICE_WEBHOOK_BASE_URL</Key>, the address the provider posts every call
              to. &ldquo;Credentials&rdquo; means present, not valid: nothing here calls the
              provider. A provider taken off the list sells no new number, while the numbers it
              already gave keep answering through it — which is why an unlisted adapter with live
              numbers stays in this table.
            </p>
          </div>
        ) : (
          <ReadNotice reason={telephony.reason} />
        )}
      </Panel>

      <CapabilityPanel status={status} only={['chat', 'transcribe']} />

      <Panel
        title="Voices and languages"
        description="What a caller hears in each offered language: the voice catalog as the call resolves it."
      >
        {voices !== undefined && rows?.languages !== undefined ? (
          <div className="space-y-3">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm" data-testid="receptionist-voices">
                <caption className="sr-only">Each voice in each offered language</caption>
                <thead className="text-foreground-muted">
                  <tr>
                    <th scope="col" className="py-1.5 pr-4 font-medium">
                      Voice
                    </th>
                    {rows.languages.map((language) => (
                      <th key={language.locale} scope="col" className="py-1.5 pr-4 font-medium">
                        {language.label} <span className="font-mono">({language.locale})</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {voices.map((voice) => (
                    <tr key={voice.key} className="border-t border-border align-top">
                      <th scope="row" className="py-1.5 pr-4 font-normal">
                        {voice.label} <span className="font-mono">({voice.key})</span>
                      </th>
                      {voice.cells.map((cell) => (
                        <td key={cell.locale} className="py-1.5 pr-4">
                          {cell.speaks ? (
                            <ul className="space-y-0.5">
                              {Object.entries(cell.ids).map(([provider, id]) => (
                                <li key={provider}>
                                  <span className="font-mono text-xs">{provider}</span>:{' '}
                                  {id === undefined ? (
                                    <span className="text-warning">
                                      the provider&rsquo;s default voice
                                    </span>
                                  ) : (
                                    <span className="font-mono text-xs">{id}</span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <span className="text-foreground-muted">
                              Not offered — a business speaking this cannot choose it
                            </span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {unvoiced.length > 0 ? (
              <p className="text-sm text-warning" data-testid="receptionist-unvoiced">
                No voice speaks{' '}
                {unvoiced.map((locale, index) => (
                  <span key={locale}>
                    {index > 0 ? ', ' : null}
                    <Key>{locale}</Key>
                  </span>
                ))}
                , so no business can choose {unvoiced.length === 1 ? 'it' : 'them'}: every save that
                includes {unvoiced.length === 1 ? 'it' : 'one'} is refused.
              </p>
            ) : null}
            <p className="text-sm text-foreground-muted">
              A business picks a main language and up to four more from{' '}
              <Key>receptionist.languages</Key>, and one voice from <Key>receptionist.voices</Key>{' '}
              that speaks all of them. A voice is language-specific, so <Key>es-US</Key> never
              borrows an <Key>es-MX</Key> voice; where a voice lists a language but not a provider,
              the call is spoken in that provider&rsquo;s default voice.
            </p>
          </div>
        ) : (
          <ReadNotice reason={settings.ok ? 'unavailable' : settings.reason} />
        )}

        {phrases !== undefined ? (
          <div className="mt-4 space-y-3">
            <table className="w-full text-left text-sm" data-testid="receptionist-phrases">
              <caption className="sr-only">Which phrase book each language is spoken from</caption>
              <thead className="text-foreground-muted">
                <tr>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Language
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    The receptionist&rsquo;s sentences
                  </th>
                  <th scope="col" className="py-1.5 font-medium">
                    Host mode&rsquo;s sentences
                  </th>
                </tr>
              </thead>
              <tbody>
                {phrases.map((row) => (
                  <tr key={row.locale} className="border-t border-border">
                    <th scope="row" className="py-1.5 pr-4 font-normal">
                      {row.label} <span className="font-mono">({row.locale})</span>
                    </th>
                    <td className="py-1.5 pr-4">
                      <PhraseTag locale={row.locale} tag={row.spokenFrom} />
                    </td>
                    <td className="py-1.5">
                      {row.hostFrom === undefined ? (
                        <span className="text-foreground-muted">could not be read</span>
                      ) : (
                        <PhraseTag locale={row.locale} tag={row.hostFrom} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-sm text-foreground-muted">
              The fixed sentences around the business&rsquo;s own words — the default greeting, the
              recording disclosure, the language menu, &ldquo;please leave a message&rdquo; — are{' '}
              <Key>receptionist.phrases</Key>; a restaurant&rsquo;s booking, waitlist and dietary
              answers are <Key>receptionist.host_phrases</Key>. Each language is spoken from its own
              entry, then its language subtag, then English. A business&rsquo;s greeting replaces
              the default only in its main language (PRD §12 q902), and the booking&rsquo;s texted
              confirmation stays in the default language (q898). The Spanish copy has not been
              reviewed by a speaker (q893).
            </p>
          </div>
        ) : null}
      </Panel>

      <Panel
        title="What the model is asked"
        description="RAG/LLM config: two prompts, one timeout, one FAQ shortlist."
      >
        <div className="space-y-3 text-sm text-foreground-muted">
          <PromptStatus
            configKey="receptionist.turn_prompt_key"
            settings={settings}
            registered={registered}
            what="every caller's question"
          />
          <PromptStatus
            configKey="receptionist.summary_prompt_key"
            settings={settings}
            registered={registered}
            what="the call summary"
          />
          <p>
            Both prompts <strong>ship unregistered</strong>. Until the turn prompt is written, every
            caller who gets past the greeting is asked to leave a message, and the business still
            receives it (PRD §12 q891).
          </p>
          <Facts
            items={[
              [
                'One turn waits for the model',
                turnTimeout === undefined ? '—' : `${turnTimeout.toLocaleString('en')} ms`,
              ],
              [
                'FAQ entries a turn is grounded in',
                faqTopK === undefined ? '—' : faqTopK.toLocaleString('en'),
              ],
            ]}
          />
          <p>
            <strong className="text-foreground">The model proposes; the call decides.</strong> A
            turn is told the listing&rsquo;s public words, the business&rsquo;s FAQ ranked against
            what was said (lexically, not by embedding), its qualifying questions, the links and
            skills it may use, the recent turns and the caller&rsquo;s words —{' '}
            <strong>never the caller&rsquo;s number</strong>. It answers one of eight actions; an
            action the business cannot honour (a transfer with no number, an unknown skill) becomes
            a message, and a model that is slow, refuses or writes prose becomes &ldquo;please leave
            a message&rdquo; — never silence. The timeout must leave the provider time to receive
            the answer: a provider waits about fifteen seconds for a webhook.
          </p>
          <p>
            A recorded call is transcribed (the <Key>transcribe</Key> capability above, asked{' '}
            <Key>receptionist</Key> of the owner&rsquo;s plan), then summarised; an unrecorded one
            is summarised from its turns. Every model call runs{' '}
            <strong>as the listing&rsquo;s owner</strong>, so a feature key or daily limit written
            on either prompt row is the owner&rsquo;s, and each call is logged against that account
            at <EditorLink href="/ai/usage-cost">AI ▸ Usage/Cost</EditorLink>.
          </p>
        </div>
      </Panel>

      <Panel
        title="Retention and security"
        description="How long a call's words and recording are kept, and who is refused before anything is said."
      >
        <div className="space-y-3 text-sm text-foreground-muted">
          <Facts
            items={[
              [
                'Recording kept at the provider',
                retention === undefined ? '—' : days(retention.recordingDays),
              ],
              [
                'Words and caller number kept',
                retention === undefined ? '—' : days(retention.transcriptDays),
              ],
              [
                'Retention sweep (UTC cron)',
                cron === undefined ? '—' : <Key key="cron">{cron}</Key>,
              ],
              [
                'Calls from one number to one business',
                spam === undefined
                  ? '—'
                  : `more than ${spam.maxCallsPerNumberPerHour.toLocaleString('en')} an hour are refused`,
              ],
              [
                'A withheld number',
                spam === undefined ? '—' : spam.refuseWithheldNumbers ? 'refused' : 'answered',
              ],
              [
                'One call',
                limits === undefined
                  ? '—'
                  : `at most ${limits.maxTurns} exchanges and ${limits.maxCallMinutes} minutes; ends after ${limits.maxSilences} silences of ${limits.gatherTimeoutSeconds} s; a transfer rings ${limits.transferTimeoutSeconds} s`,
              ],
            ]}
          />
          <p>
            The sweep deletes a recording <strong>at the provider first</strong> and marks it
            deleted only once the provider confirms; a provider that cannot answer leaves it for the
            next run. Past the second window a call&rsquo;s transcript, summary, turns, message,
            qualifying answers and the caller&rsquo;s number are erased and the call stays as a
            count. Until then the words are stored in plain text (PRD §12 q895).
          </p>
          <p>
            A caller&rsquo;s number is sealed and looked up by a blind index; a business blocks a
            caller by that index without the platform ever showing it the number again. A caller is
            a number, never an account, so erasing a JEIGER account erases nothing a caller said
            (q895). There is no carrier spam attestation (q894).
          </p>
          <p>
            <strong className="text-foreground">
              No admin screen reads a business&rsquo;s calls.
            </strong>{' '}
            Nothing here names a business, a caller or a call — the counts above and the figures
            below are totals (PRD §12 q904).
          </p>
        </div>
      </Panel>

      <section className="space-y-4" aria-labelledby="receptionist-figures">
        <header className="space-y-1">
          <h2 id="receptionist-figures" className="type-h3">
            Calls, every business summed
          </h2>
          <p className="max-w-3xl text-sm text-foreground-muted">
            §34&rsquo;s receptionist figures from{' '}
            <EditorLink href="/analytics/business">Analytics ▸ Business</EditorLink>, which reads
            them with <Key>permission.analytics.view</Key>: calls by outcome and minutes, computed
            nightly.
          </p>
        </header>
        <AnalyticsRangeLinks path={PATH} preset={preset} />
        <AnalyticsFigures
          read={
            dashboard.ok ? { ok: true, data: receptionistFiguresOf(dashboard.data) } : dashboard
          }
        />
      </section>

      <AiConsoleRules
        console="receptionist-host"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
        grantNote={
          <p className="text-sm text-foreground-muted">
            A <strong>boolean</strong> business capability, asked of the listing owner&rsquo;s plan
            on every call and when switching on or buying a number — never of the staff member
            pressing the button (q868).
          </p>
        }
      />
    </>
  );
}

function yesNo(value: boolean): React.JSX.Element {
  return (
    <Badge mono size="sm" tone={value ? 'success' : 'warning'}>
      {value ? 'yes' : 'no'}
    </Badge>
  );
}

function days(count: number): string {
  return `${count.toLocaleString('en')} ${count === 1 ? 'day' : 'days'}`;
}

function PhraseTag({
  locale,
  tag,
}: {
  readonly locale: string;
  readonly tag: string;
}): React.JSX.Element {
  return isOwnLanguage(locale, tag) ? (
    <span className="font-mono">{tag}</span>
  ) : (
    <span className="text-warning">
      falls back to <span className="font-mono">{tag}</span>
    </span>
  );
}
