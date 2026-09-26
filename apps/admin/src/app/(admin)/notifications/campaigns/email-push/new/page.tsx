/**
 * The email and push campaign composer (P90e · TASK-090e; ADR-117; PRD §12
 * q731, q740–q742).
 *
 * Drawn for `permission.notification.read` (the Notifications section), the
 * composer only for `permission.campaign.send`. Built from
 * `GET /admin/campaigns/rules` — the switch, the lengths, the channels, the
 * per-place window — never from the contracts' wire ceilings (P88d).
 *
 * ## The places
 *
 * Countries are one select from the public geo vocabulary; a city is found by a
 * search form above the composer (`?city=`), whose results join the same
 * select. Search first, then write: the search is a navigation.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { Button, Input } from '@jeiger/ui';

import { CampaignComposer } from '@/components/notifications/campaign-composer';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { CAMPAIGNS_PATH, CAMPAIGNS_SEND, COMPOSE_PATH } from '@/lib/campaigns';
import { can } from '@/lib/operator';
import { campaignCities, campaignCountries, campaignRules } from '@/lib/server/campaigns';
import { csrfToken } from '@/lib/server/csrf';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Campaigns · New email or push campaign' };

export default async function NewEmailPushCampaignPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const cityQuery = typeof params['city'] === 'string' ? params['city'].trim().slice(0, 120) : '';
  const [session, rules, countries, cities, csrf] = await Promise.all([
    currentSession(),
    campaignRules(),
    campaignCountries(),
    cityQuery.length === 0 ? undefined : campaignCities(cityQuery),
    csrfToken(),
  ]);
  const canSend = can(session, CAMPAIGNS_SEND);

  return (
    <div className="space-y-6">
      <PageHeader
        title="New email or push campaign"
        description="Sent to every account in one country or one city that has opted in to marketing — nobody else, in any region."
      />

      <Panel title="Rules">
        {rules.ok ? (
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
            data-testid="campaign-rules"
          >
            <dt className="text-foreground-muted">marketing_campaigns</dt>
            <dd>
              {rules.data.open
                ? 'On for the platform as a whole.'
                : 'Off for the platform as a whole. It may be on for some countries only: the send asks it for the place’s country, and refuses where it is off.'}{' '}
              Edited at System ▸ Feature Flags.
            </dd>
            <dt className="text-foreground-muted">marketing.campaign_limit</dt>
            <dd>
              At most {rules.data.limit.max} campaign{rules.data.limit.max === 1 ? '' : 's'} to one
              place every {rules.data.limit.windowHours} hours, whoever sends them. A country and a
              city inside it are different places. Edited in Central Settings.
            </dd>
            <dt className="text-foreground-muted">Consent</dt>
            <dd>
              Marketing is opt-in everywhere: an account is counted only once it has turned
              &ldquo;Send me news and offers from JEIGER&rdquo; on in its notification settings.
            </dd>
          </dl>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      {!canSend ? (
        <p className="text-sm text-foreground-muted">
          Sending a campaign needs {CAMPAIGNS_SEND}, which no role holds by default — the Super
          Admin has it (PRD §12 q741).
        </p>
      ) : !rules.ok ? null : (
        <Panel title="Compose">
          <form method="get" action={COMPOSE_PATH} className="flex flex-wrap items-end gap-3 pb-4">
            <Input
              name="city"
              label="Find a city"
              defaultValue={cityQuery}
              hint="The start of its name. Search before you write: searching reloads the page."
            />
            <Button type="submit" variant="secondary">
              Search
            </Button>
          </form>
          {cities === undefined ? null : cities.ok ? (
            <p className="pb-4 text-sm text-foreground-muted" data-testid="campaign-city-results">
              {cities.data.total === 0
                ? `No city starts with “${cityQuery}”.`
                : `${String(cities.data.cities.length)} ${cities.data.cities.length === 1 ? 'city' : 'cities'} found — choose from “Who receives it”.`}
            </p>
          ) : (
            <ReadNotice reason={cities.reason} />
          )}
          {countries.ok ? null : <ReadNotice reason={countries.reason} />}
          <CampaignComposer
            csrf={csrf}
            rules={rules.data}
            countries={countries.ok ? countries.data : []}
            cities={cities?.ok === true ? cities.data.cities : []}
          />
        </Panel>
      )}

      <Link href={CAMPAIGNS_PATH as Route} className="text-sm text-link hover:underline">
        Back to Campaigns
      </Link>
    </div>
  );
}
