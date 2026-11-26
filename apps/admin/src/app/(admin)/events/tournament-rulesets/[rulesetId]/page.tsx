/**
 * One ruleset version (TASK-244f · `TRN-2`; PDD §8.14, PRD §12 q1353): what it
 * says, where it is in its life, and — while it is a draft — its editor.
 *
 * The moves are exactly the ones the service accepts from the status
 * (`rulesetMovesFor`): publish a draft, retire a published version, and make
 * the next version from a published or retired one. A published version is
 * frozen by a database trigger, so its settings are drawn as facts, never as a
 * form.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { EditRulesetForm, RulesetControls } from '@/components/tournaments/ruleset-forms';
import { instantText } from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { getRuleset } from '@/lib/server/tournaments';
import {
  RULESETS_PATH,
  RULESET_STATUS_TONES,
  TOURNAMENT_OUTCOMES,
  TOURNAMENT_PERMISSIONS,
  choiceLabel,
  settingsFacts,
  settingsFieldsFor,
  tournamentOutcomeOf,
} from '@/lib/tournament-consoles';

export const metadata: Metadata = { title: 'Tournament ruleset' };

function backLink(): React.JSX.Element {
  return (
    <Link className="text-link underline underline-offset-2" href={RULESETS_PATH as Route}>
      Back to Tournament Rulesets
    </Link>
  );
}

export default async function TournamentRulesetPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly rulesetId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const rulesetId = decodeURIComponent((await params).rulesetId);
  const outcome = tournamentOutcomeOf((await searchParams)['done']);
  if (!IdSchema.safeParse(rulesetId).success) {
    return (
      <>
        <PageHeader title="Tournament ruleset" />
        <EmptyNotice>That is not a ruleset id. {backLink()}</EmptyNotice>
      </>
    );
  }

  const [session, ruleset] = await Promise.all([currentSession(), getRuleset(rulesetId)]);
  if (!ruleset.ok) {
    return (
      <>
        <PageHeader title="Tournament ruleset" />
        {ruleset.reason === 'not_found' ? (
          <EmptyNotice>No ruleset has that id. {backLink()}</EmptyNotice>
        ) : (
          <ReadNotice reason={ruleset.reason} />
        )}
      </>
    );
  }
  const current = ruleset.data;
  const canWrite = can(session, TOURNAMENT_PERMISSIONS.rulesets);
  const fields = settingsFieldsFor(current.sport);

  return (
    <>
      <PageHeader title={`${current.key} v${String(current.version)}`} description={current.name} />
      <p className="text-sm">{backLink()}</p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {TOURNAMENT_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Version">
        <div className="mb-3">
          <Badge size="sm" mono tone={RULESET_STATUS_TONES[current.status]}>
            {current.status}
          </Badge>
        </div>
        <Facts
          items={[
            ['Ruleset id', current.id],
            ['Key', current.key],
            ['Version', String(current.version)],
            ['Sport', choiceLabel(current.sport)],
            ['Name', current.name],
            ['Created', instantText(current.createdAt)],
            ['Published', instantText(current.publishedAt)],
          ]}
        />
      </Panel>

      <Panel
        title="Settings"
        description={
          current.status === 'draft'
            ? 'A draft: edit it below, then publish it.'
            : 'Immutable: a change is a new version.'
        }
      >
        <Facts items={settingsFacts(fields, current.settings)} />
      </Panel>

      <Panel
        title="Lifecycle"
        description="draft → published → retired. Tournaments published under a version keep it whatever happens to it later."
      >
        {canWrite ? (
          <RulesetControls ruleset={current} csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Publishing, retiring or versioning a ruleset needs{' '}
            <Key>{TOURNAMENT_PERMISSIONS.rulesets}</Key>, which you do not hold.
          </output>
        )}
      </Panel>

      {canWrite && current.status === 'draft' ? (
        <Panel
          title="Edit draft"
          description="Every box is a field of the sport’s rules schema; the API checks it again on save."
        >
          <EditRulesetForm key={current.status} ruleset={current} csrfField={<CsrfField />} />
        </Panel>
      ) : null}
    </>
  );
}
