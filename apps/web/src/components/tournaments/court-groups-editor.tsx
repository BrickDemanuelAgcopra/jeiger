'use client';

/**
 * TASK-246a (`TRN-6`; PRD §12 q1384): the organizer console's editor for a
 * tournament's shared-floor court groups (`PUT /tournaments/:id/court-groups`,
 * the organizer or a director). One box per floor, its courts separated by
 * commas; Add and Remove change the boxes on screen and Save sends them all,
 * replacing what was stored. A kept form (`useKeptForm`, the TASK-130 rule): a
 * refusal keeps every box and names the wrong one. Rows are keyed on a stable
 * id, never on their index, so removing a box keeps the text of the others.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { TOURNAMENT_COURT_GROUPS_MAX, type TournamentCourtGroups } from '@jeiger/contracts';

import { saveCourtGroups } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import { COURT_GROUP_FIELD, courtGroupPath, courtGroupText } from '@/lib/tournament-court-groups';

interface Row {
  readonly key: string;
  readonly text: string;
}

interface Rows {
  readonly rows: readonly Row[];
  readonly next: number;
}

function rowsOf(groups: TournamentCourtGroups): Rows {
  const rows = groups.map((group, index) => ({
    key: `saved-${String(index)}`,
    text: courtGroupText(group),
  }));
  return rows.length === 0 ? { rows: [{ key: 'new-0', text: '' }], next: 1 } : { rows, next: 0 };
}

export interface CourtGroupsEditorProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly groups: TournamentCourtGroups;
}

export function CourtGroupsEditor({
  csrf,
  tournamentId,
  groups,
}: CourtGroupsEditorProps): React.JSX.Element {
  const t = useTranslations('tournaments.manage.courtGroups');
  const router = useRouter();
  const form = useKeptForm(saveCourtGroups);
  const [state, setState] = useState<Rows>(() => rowsOf(groups));
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);

  const failed = form.result !== undefined && !form.result.ok ? form.result : undefined;
  const wrong = new Set(failed?.fieldErrors.map((error) => error.path) ?? []);

  const add = (): void =>
    setState((current) => ({
      rows: [...current.rows, { key: `new-${String(current.next)}`, text: '' }],
      next: current.next + 1,
    }));
  const remove = (key: string): void =>
    setState((current) => ({ ...current, rows: current.rows.filter((row) => row.key !== key) }));

  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-3"
      aria-label={t('formLabel')}
      data-testid="court-groups-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <ul className="flex flex-col gap-3">
        {state.rows.map((row, index) => (
          <li key={row.key} className="flex flex-wrap items-end gap-2">
            <Input
              name={COURT_GROUP_FIELD}
              label={t('group', { number: index + 1 })}
              hint={t('groupHint')}
              defaultValue={row.text}
              autoComplete="off"
              containerClassName="min-w-0 flex-1"
              error={wrong.has(courtGroupPath(index)) ? t('groupError') : undefined}
            />
            <Button type="button" size="sm" variant="ghost" onClick={() => remove(row.key)}>
              {t('remove', { number: index + 1 })}
            </Button>
          </li>
        ))}
      </ul>
      <TournamentFormError result={form.result} />
      {form.result?.ok === true ? (
        <output className="text-sm text-foreground-muted">{t('saved')}</output>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="ghost"
          onClick={add}
          disabled={state.rows.length >= TOURNAMENT_COURT_GROUPS_MAX}
        >
          {t('add')}
        </Button>
        <Button type="submit" variant="secondary" loading={form.pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}
