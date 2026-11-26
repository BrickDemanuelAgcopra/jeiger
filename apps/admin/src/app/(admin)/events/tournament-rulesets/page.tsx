/**
 * Events ▸ Tournament Rulesets (TASK-244f · `TRN-2`; feature map §14a, §40;
 * PDD §8.14, PRD §12 q1353).
 *
 * Every version of every sport's rules, grouped by key with the newest version
 * first, and a new draft. A ruleset is a row per version: a draft is edited, a
 * published version is immutable and taken by tournaments published after it,
 * a retired one is taken by no new tournament. A tournament copies the version
 * it was published with, so nothing on this page changes a tournament that is
 * already published.
 *
 * Reading asks `permission.community.read` (the Read-only Auditor sees the
 * list); every write asks `permission.tournament.rulesets`, and without it the
 * new-draft form is a sentence naming the key.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button } from '@jeiger/ui';
import { RULESET_SPORTS, RULESET_STATUSES } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import { NewRulesetForm } from '@/components/tournaments/ruleset-forms';
import { instantText } from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listRulesets } from '@/lib/server/tournaments';
import {
  RULESET_STATUS_TONES,
  TOURNAMENTS_PATH,
  TOURNAMENT_PERMISSIONS,
  choiceLabel,
  rulesetFilterOf,
  rulesetPath,
  rulesetsByKey,
} from '@/lib/tournament-consoles';

export const metadata: Metadata = { title: 'Tournament Rulesets' };

export default async function TournamentRulesetsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const filter = rulesetFilterOf(await searchParams);
  const [session, rulesets] = await Promise.all([currentSession(), listRulesets(filter)]);
  const canWrite = can(session, TOURNAMENT_PERMISSIONS.rulesets);

  return (
    <>
      <PageHeader
        title="Tournament rulesets"
        description="Each sport’s rules as versioned presets. A published version never changes; a change is a new version under the same key, and a tournament keeps the version it was published with."
      />

      <Panel
        title="Versions"
        actions={
          <form className="flex flex-wrap items-end gap-2" aria-label="Filter rulesets">
            <FilterSelect
              id="rulesets-sport"
              name="sport"
              label="Sport"
              value={filter.sport}
              any="every sport"
              options={RULESET_SPORTS.map((value) => ({ value, label: choiceLabel(value) }))}
            />
            <FilterSelect
              id="rulesets-status"
              name="status"
              label="Status"
              value={filter.status}
              any="every status"
              options={RULESET_STATUSES.map((value) => ({ value, label: value }))}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {rulesets.ok ? (
          <DataTable
            caption="Ruleset versions by key, newest version first"
            columns={[
              { key: 'key', header: 'Key', mono: true },
              { key: 'version', header: 'Version', numeric: true },
              { key: 'name', header: 'Name' },
              { key: 'sport', header: 'Sport' },
              { key: 'status', header: 'Status' },
              { key: 'published', header: 'Published', mono: true },
            ]}
            rows={rulesetsByKey(rulesets.data).map((ruleset) => ({
              key: ruleset.id,
              cells: {
                key: ruleset.key,
                version: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={rulesetPath(ruleset.id) as Route}
                    aria-label={`${ruleset.key} version ${String(ruleset.version)}`}
                  >
                    {`v${String(ruleset.version)}`}
                  </Link>
                ),
                name: ruleset.name,
                sport: choiceLabel(ruleset.sport),
                status: (
                  <Badge size="sm" mono tone={RULESET_STATUS_TONES[ruleset.status]}>
                    {ruleset.status}
                  </Badge>
                ),
                published: instantText(ruleset.publishedAt),
              },
            }))}
            empty={
              filter.sport === undefined && filter.status === undefined
                ? 'No ruleset exists. The USA Pickleball 2026 preset is written by the migration, so an empty list means the database was not migrated.'
                : 'No ruleset matches this filter.'
            }
          />
        ) : (
          <ReadNotice reason={rulesets.reason} />
        )}
      </Panel>

      <Panel
        title="New draft"
        description="Starts from the sport’s preset. Reusing a key of the same sport makes its next version; publishing it is a separate step."
      >
        {canWrite ? (
          <NewRulesetForm csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Writing a ruleset needs <Key>{TOURNAMENT_PERMISSIONS.rulesets}</Key>, which you do not
            hold.
          </output>
        )}
      </Panel>

      <Panel title="Where they are used">
        <p className="text-sm text-foreground-muted">
          An organizer picks a published version when drafting a tournament (or gets the sport’s
          newest); it is copied into the tournament when it is published. Each tournament’s copy is
          on its page under{' '}
          <Link href={TOURNAMENTS_PATH as Route} className="underline underline-offset-2">
            Events ▸ Tournaments
          </Link>
          .
        </p>
      </Panel>
    </>
  );
}
