/**
 * `/tournaments/new` — draft a tournament (TASK-244e · `TRN-1`; feature map
 * §14a "Create, draft, publish"). Organizer consoles live in `apps/web` (q657),
 * where the API authorises them.
 *
 * Drawn by `can('tournament.create')`: allowed → the form; `plan`/`quota` → an
 * upgrade prompt; any other step → a sentence and no form. The sports offered
 * are those with a published ruleset in the engine (`RULESET_SPORTS`) whose own
 * flag is on for this caller (`TOURNAMENT_SPORT_FLAGS`, q1361). TASK-244i: the
 * form offers each sport's published rulesets (`GET /tournament-rulesets`) and
 * shows the chosen one's rules; with none listed, the API picks the newest.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import { getTranslations } from 'next-intl/server';
import {
  RULESET_SPORTS,
  TOURNAMENT_SPORT_FLAGS,
  type FlagKey,
  type TournamentSport,
} from '@jeiger/contracts';

import { TournamentDraftForm } from '@/components/tournaments/organizer-forms';
import { formattingFor } from '@/i18n/locales';
import { glassPanel } from '@/lib/glass';
import { TOURNAMENTS_PATH } from '@/lib/tournament-view';
import { gate } from '@/lib/server/can';
import { csrfToken } from '@/lib/server/csrf';
import { myFlagsOf } from '@/lib/server/flags';
import { tournamentRulesets } from '@/lib/server/tournaments';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.new');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

/** A calendar day `days` from now, as `zone` writes it. */
function dayIn(zone: string, days: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + days * 86_400_000));
}

export default async function NewTournamentPage(): Promise<React.JSX.Element> {
  // Per request: nothing here may run at build time, where no environment exists.
  await connection();
  const sportFlags = RULESET_SPORTS.flatMap((sport) => {
    const flag = TOURNAMENT_SPORT_FLAGS[sport];
    return flag === undefined ? [] : [flag];
  });
  const [t, outcome, flags, csrf, headerList] = await Promise.all([
    getTranslations('tournaments.new'),
    gate('tournament.create'),
    myFlagsOf<FlagKey>(['tournaments', ...sportFlags]),
    csrfToken(),
    headers(),
  ]);
  const sports: TournamentSport[] = RULESET_SPORTS.filter((sport) => {
    const flag = TOURNAMENT_SPORT_FLAGS[sport];
    return flag !== undefined && flags[flag];
  });
  const rulesets = (
    await Promise.all(sports.map(async (sport) => tournamentRulesets(sport)))
  ).flat();
  const country = headerList.get('x-jeiger-country');
  const formatting = formattingFor(country);
  const zones = Intl.supportedValuesOf('timeZone');
  const zone = formatting.timeZone;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-h1 text-pretty">{t('heading')}</h1>
        <p className="text-foreground-muted">{t('intro')}</p>
      </div>
      {outcome === 'allow' && sports.length > 0 ? (
        <section aria-label={t('heading')} className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}>
          <TournamentDraftForm
            csrf={csrf}
            sports={sports}
            rulesets={rulesets}
            timezones={zones.includes(zone) ? zones : [zone, ...zones]}
            values={{
              title: '',
              description: '',
              region: (country ?? 'US').toUpperCase().slice(0, 2),
              currency: formatting.currency,
              timezone: zone,
              startDate: dayIn(zone, 14),
              startTime: '09:00',
              endDate: dayIn(zone, 14),
              endTime: '18:00',
            }}
          />
        </section>
      ) : (
        <div
          className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
          data-testid="tournament-create-closed"
        >
          <p className="text-sm">
            {outcome === 'upgrade' ? t('upgrade') : t('unavailable')}{' '}
            {outcome === 'upgrade' ? (
              <Link href="/plans" className="underline underline-offset-4">
                {t('upgradeLink')}
              </Link>
            ) : null}
          </p>
          <p className="text-sm">
            <Link href={TOURNAMENTS_PATH} className="underline underline-offset-4">
              {t('back')}
            </Link>
          </p>
        </div>
      )}
    </div>
  );
}
