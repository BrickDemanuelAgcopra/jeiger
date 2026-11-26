'use client';

/**
 * TASK-247a (`TRN-10`; PRD §12 q1388, q1389, q1393, q1394): the organizer
 * console's golf and bowling forms over the TASK-247 routes.
 *
 * - `GolfCourseForm` — a golf division's tee (`PUT …/course`): name, tee,
 *   ratings, and each hole's par and stroke index as two lists in hole order.
 * - `StartListForm` — a round's start list (`POST …/rounds/:round/start-list`):
 *   tee times (one tee or two), a shotgun, or bowling squads on lane pairs; the
 *   first start as a date box and a time box in the tournament's zone (q1211).
 * - `StepladderPanel` — a bowling stepladder: seed it from the complete
 *   qualifying leaderboard (`POST …/stepladder`), then the next game's pins and
 *   the roll-off winner on a tie (`POST …/stepladder/games`, with its version).
 *
 * Every form is a kept form (`useKeptForm`): a refusal keeps every box and names
 * the wrong one. The stepladder's presses carry an Idempotency-Key minted at the
 * press and kept until the write succeeds, so a retry is the same press.
 */

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import type { StepladderView, TournamentGolfCourseView } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  recordStepladderGame,
  saveGolfCourse,
  saveStartList,
  seedStepladder,
} from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm, type KeptFormAction } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import { courseBoxesOf } from '@/lib/tournament-aggregate-console';

/* ---------------------------------------------------------------- shared */

function useRefreshOnSuccess(result: ActionResult<null> | undefined): void {
  const router = useRouter();
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
}

/** The paths a refusal named. */
function wrongOf(result: ActionResult<null> | undefined): ReadonlySet<string> {
  return new Set(result !== undefined && !result.ok ? result.fieldErrors.map((e) => e.path) : []);
}

/** A kept form whose press carries an Idempotency-Key, kept until the write succeeds. */
function useKeyedForm(action: KeptFormAction<null>): ReturnType<typeof useKeptForm<null>> {
  const key = useRef<string | null>(null);
  const form = useKeptForm(async (previous: ActionResult<null> | undefined, data: FormData) => {
    key.current ??= crypto.randomUUID();
    data.set('idempotencyKey', key.current);
    const result = await action(previous, data);
    if (result.ok) key.current = null;
    return result;
  });
  useRefreshOnSuccess(form.result);
  return form;
}

interface DivisionScope {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly divisionName: string;
}

function Hidden({ csrf, tournamentId, divisionId }: DivisionScope): React.JSX.Element {
  return (
    <>
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
    </>
  );
}

/* ---------------------------------------------------------------- course */

export interface GolfCourseFormProps extends DivisionScope {
  readonly course: TournamentGolfCourseView | null;
  /** Holes on the ruleset's card (9 or 18). */
  readonly holes: number;
}

export function GolfCourseForm(props: GolfCourseFormProps): React.JSX.Element {
  const { course, holes, divisionName } = props;
  const t = useTranslations('tournaments.manage.aggregate.course');
  const form = useKeptForm(saveGolfCourse);
  useRefreshOnSuccess(form.result);
  const wrong = wrongOf(form.result);
  const boxes = courseBoxesOf(course);
  const error = (path: string): string | undefined => (wrong.has(path) ? t('error') : undefined);
  return (
    <form
      {...form.formProps}
      aria-label={t('formLabel', { division: divisionName })}
      className="flex flex-col gap-3"
      data-testid="golf-course-form"
    >
      <Hidden {...props} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="name"
          label={t('name')}
          defaultValue={boxes.name}
          maxLength={120}
          error={error('name')}
        />
        <Input
          name="tee"
          label={t('tee')}
          defaultValue={boxes.tee}
          maxLength={40}
          error={error('tee')}
        />
        <Input
          name="courseRating"
          label={t('courseRating')}
          hint={t('courseRatingHint')}
          inputMode="decimal"
          defaultValue={boxes.courseRating}
          error={error('courseRating')}
        />
        <Input
          name="slopeRating"
          label={t('slopeRating')}
          hint={t('slopeRatingHint')}
          inputMode="numeric"
          defaultValue={boxes.slopeRating}
          error={error('slopeRating')}
        />
      </div>
      <Input
        name="pars"
        label={t('pars')}
        hint={t('parsHint', { holes })}
        defaultValue={boxes.pars}
        autoComplete="off"
        error={error('pars')}
      />
      <Input
        name="strokeIndexes"
        label={t('strokeIndexes')}
        hint={t('strokeIndexesHint', { holes })}
        defaultValue={boxes.strokeIndexes}
        autoComplete="off"
        error={error('strokeIndexes')}
      />
      <TournamentFormError result={form.result} />
      {form.result?.ok === true ? (
        <output className="text-sm text-foreground-muted">{t('saved')}</output>
      ) : null}
      <div>
        <Button type="submit" variant="secondary" loading={form.pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------ start list */

export type StartKind = 'tee_times' | 'shotgun' | 'lanes';

export interface StartListFormProps extends DivisionScope {
  readonly rounds: number;
  /** The starts the ruleset offers (`startsFor`), the first chosen. */
  readonly starts: readonly StartKind[];
  /** The ruleset's minutes between tee times, for the hint (golf). */
  readonly teeIntervalMinutes: number | null;
  readonly timezone: string;
}

export function StartListForm(props: StartListFormProps): React.JSX.Element {
  const { rounds, starts, divisionName, teeIntervalMinutes, timezone } = props;
  const t = useTranslations('tournaments.manage.aggregate.starts');
  const form = useKeptForm(saveStartList);
  useRefreshOnSuccess(form.result);
  const [start, setStart] = useState<string>(starts[0] ?? 'lanes');
  const wrong = wrongOf(form.result);
  const error = (path: string): string | undefined => (wrong.has(path) ? t('error') : undefined);
  return (
    <form
      {...form.formProps}
      aria-label={t('formLabel', { division: divisionName })}
      className="flex flex-col gap-3"
      data-testid="start-list-form"
    >
      <Hidden {...props} />
      <p className="text-sm text-foreground-muted">{t('intro', { zone: timezone })}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          name="round"
          label={t('round')}
          defaultValue="1"
          options={Array.from({ length: rounds }, (_, index) => String(index + 1))}
        />
        <Select
          name="start"
          label={t('start')}
          value={start}
          onChange={setStart}
          options={starts.map((kind) => ({ value: kind, label: t(`startType.${kind}`) }))}
        />
        <Input name="date" type="date" label={t('date')} error={error('date')} />
        <Input name="time" type="time" label={t('time')} error={error('time')} />
        {start === 'tee_times' ? (
          <>
            <Input
              name="interval"
              label={t('interval')}
              hint={
                teeIntervalMinutes === null
                  ? undefined
                  : t('intervalHint', { minutes: teeIntervalMinutes })
              }
              inputMode="numeric"
              error={error('interval')}
            />
            <Select
              name="tees"
              label={t('tees')}
              defaultValue="1"
              options={[
                { value: '1', label: t('teesOne') },
                { value: '1,10', label: t('teesTwo') },
              ]}
            />
          </>
        ) : null}
        {start === 'shotgun' ? (
          <Select
            name="groupsPerHole"
            label={t('groupsPerHole')}
            defaultValue="1"
            options={['1', '2']}
          />
        ) : null}
        {start === 'lanes' ? (
          <>
            <Input
              name="squadMinutes"
              label={t('squadMinutes')}
              inputMode="numeric"
              defaultValue="120"
              error={error('squadMinutes')}
            />
            <Input
              name="firstLane"
              label={t('firstLane')}
              inputMode="numeric"
              defaultValue="1"
              error={error('firstLane')}
            />
            <Input name="pairs" label={t('pairs')} inputMode="numeric" error={error('pairs')} />
          </>
        ) : null}
      </div>
      <TournamentFormError result={form.result} />
      {form.result?.ok === true ? (
        <output className="text-sm text-foreground-muted">{t('saved')}</output>
      ) : null}
      <div>
        <Button type="submit" variant="secondary" loading={form.pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------ stepladder */

export interface StepladderPanelProps extends DivisionScope {
  /** `null` until seeded. */
  readonly stepladder: StepladderView | null;
}

function SeedForm(props: DivisionScope): React.JSX.Element {
  const t = useTranslations('tournaments.manage.aggregate.stepladder');
  const form = useKeyedForm(seedStepladder);
  return (
    <form
      {...form.formProps}
      aria-label={t('seedLabel', { division: props.divisionName })}
      className="flex flex-col gap-2"
      data-testid="stepladder-seed-form"
    >
      <Hidden {...props} />
      <p className="text-sm text-foreground-muted">{t('notSeeded')}</p>
      <TournamentFormError result={form.result} />
      <div>
        <Button type="submit" variant="secondary" loading={form.pending}>
          {t('seed')}
        </Button>
      </div>
    </form>
  );
}

function GameForm(
  props: DivisionScope & {
    readonly stepladder: StepladderView;
    readonly next: NonNullable<StepladderView['next']>;
  },
): React.JSX.Element {
  const { stepladder, next } = props;
  const t = useTranslations('tournaments.manage.aggregate.stepladder');
  const form = useKeyedForm(recordStepladderGame);
  const wrong = wrongOf(form.result);
  const nameOf = (seed: number): string =>
    stepladder.finalists.find((finalist) => finalist.seed === seed)?.displayName ?? String(seed);
  const a = nameOf(next.a);
  const b = nameOf(next.b);
  return (
    <form
      {...form.formProps}
      aria-label={t('gameLabel', { step: next.step })}
      className="flex flex-col gap-3"
      data-testid="stepladder-game-form"
    >
      <Hidden {...props} />
      <input type="hidden" name="version" value={stepladder.version} />
      <p className="text-sm">
        {t('next', { step: next.step, a: next.a, aName: a, b: next.b, bName: b })}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          name="a"
          label={t('pins', { name: a })}
          inputMode="numeric"
          error={wrong.has('a') ? t('pinsError') : undefined}
        />
        <Input
          name="b"
          label={t('pins', { name: b })}
          inputMode="numeric"
          error={wrong.has('b') ? t('pinsError') : undefined}
        />
        <Select
          name="winner"
          label={t('winner')}
          hint={t('winnerHint')}
          defaultValue=""
          options={[
            { value: '', label: t('winnerNone') },
            { value: 'a', label: a },
            { value: 'b', label: b },
          ]}
        />
      </div>
      <TournamentFormError result={form.result} />
      <div>
        <Button type="submit" variant="secondary" loading={form.pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

export function StepladderPanel(props: StepladderPanelProps): React.JSX.Element {
  const { stepladder } = props;
  const t = useTranslations('tournaments.manage.aggregate.stepladder');
  if (stepladder === null) return <SeedForm {...props} />;
  const nameOf = (seed: number): string =>
    stepladder.finalists.find((finalist) => finalist.seed === seed)?.displayName ?? String(seed);
  return (
    <div className="flex flex-col gap-3" data-testid="stepladder-console">
      {stepladder.games.length === 0 ? null : (
        <ol className="flex flex-col gap-1 text-sm" data-testid="stepladder-games">
          {stepladder.games.map((game) => (
            <li key={game.step}>
              {t('game', {
                step: game.step,
                aName: nameOf(game.a),
                aPins: game.aPins,
                bPins: game.bPins,
                bName: nameOf(game.b),
                winner: nameOf(game.winner === 'a' ? game.a : game.b),
              })}
            </li>
          ))}
        </ol>
      )}
      {stepladder.next === null ? (
        <p className="text-sm font-semibold" data-testid="stepladder-champion">
          {t('champion', { name: stepladder.champion === null ? '' : nameOf(stepladder.champion) })}
        </p>
      ) : (
        <GameForm
          key={stepladder.version}
          {...props}
          stepladder={stepladder}
          next={stepladder.next}
        />
      )}
    </div>
  );
}
