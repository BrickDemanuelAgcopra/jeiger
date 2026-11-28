'use client';

/**
 * The organizer console's forms (TASK-244e · `TRN-1`; feature map §14a
 * "Create, draft, publish", "Division builder", "Close registration, lock draw,
 * cancel"). Each is a kept form (`useKeptForm`, the TASK-130 rule): a refusal
 * keeps what was typed and says which box, worded by `TournamentFormError`.
 * Which lifecycle buttons draw is the page's (`lifecycleMoves` over the
 * contracts' transition table); the API judges every press.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  GRAND_FINAL_RESETS,
  ROTATING_COURTS_MAX,
  ROTATING_ROUNDS_MAX,
  ROTATING_SETTINGS_DEFAULT,
  SWISS_ROUNDS_MAX,
  SWISS_SETTINGS_DEFAULT,
  SWISS_TIEBREAKS,
  TOURNAMENT_DIVISION_SEEDINGS,
  TEAM_TIE_SYSTEM_KEYS,
  TOURNAMENT_ENTRY_KINDS,
  TOURNAMENT_FORMATS,
  TOURNAMENT_STAFF_ROLES,
  type TournamentDivisionView,
  type TournamentRulesetSummary,
  type TournamentSport,
} from '@jeiger/contracts';

import {
  addTournamentStaff,
  cancelTournament,
  createTournament,
  moveTournament,
  removeDivision,
  removeTournamentStaff,
  saveDivision,
  saveTournamentDraft,
  setEntrySeed,
} from '@/actions/tournament.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TEXTAREA_CLASS } from '@/components/events/event-fields';
import { RulesetSummary } from '@/components/tournaments/ruleset-summary';
import { TournamentFormError, useFieldError } from '@/components/tournaments/tournament-form-error';
import type { LifecycleMove } from '@/lib/tournament-view';

/** Refresh the page once a same-page write succeeds. */
function useRefreshOnSuccess(result: ActionResult<null> | undefined): void {
  const router = useRouter();
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
}

function Saved({
  result,
}: {
  readonly result: ActionResult<null> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('tournaments.manage');
  return result?.ok === true ? (
    <output className="text-sm text-foreground-muted">{t('saved')}</output>
  ) : null;
}

/* --------------------------------------------------------------- the draft */

export interface DraftValues {
  readonly title: string;
  readonly description: string;
  readonly region: string;
  readonly currency: string;
  readonly timezone: string;
  readonly startDate: string;
  readonly startTime: string;
  readonly endDate: string;
  readonly endTime: string;
}

export interface TournamentDraftFormProps {
  readonly csrf: string;
  /** Absent: create a new draft. */
  readonly tournamentId?: string;
  /** The sports that may be created here (a published ruleset and the sport's flag). */
  readonly sports: readonly TournamentSport[];
  readonly values: DraftValues;
  /** IANA zones, read on the server so both renders draw the same list. */
  readonly timezones: readonly string[];
  /**
   * TASK-244i: the published rulesets of the offered sports
   * (`GET /tournament-rulesets`), and the one the draft names (absent: the
   * sport's newest, which is what the API picks when none is sent).
   */
  readonly rulesets?: readonly TournamentRulesetSummary[];
  readonly rulesetId?: string;
}

export function TournamentDraftForm(props: TournamentDraftFormProps): React.JSX.Element {
  const { csrf, tournamentId, sports, values, timezones } = props;
  const t = useTranslations('tournaments.form');
  const tSport = useTranslations('tournaments.sport');
  const creating = tournamentId === undefined;
  const form = useKeptForm(creating ? createTournament : saveTournamentDraft);
  const errorFor = useFieldError(form.result);
  useRefreshOnSuccess(form.result);
  const [sport, setSport] = useState<string>(sports[0] ?? '');
  const offered = (props.rulesets ?? []).filter((ruleset) => ruleset.sport === sport);
  const [rulesetId, setRulesetId] = useState<string>(
    props.rulesetId !== undefined && offered.some((ruleset) => ruleset.id === props.rulesetId)
      ? props.rulesetId
      : (offered[0]?.id ?? ''),
  );
  const chosen = offered.find((ruleset) => ruleset.id === rulesetId) ?? offered[0];

  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-4"
      aria-label={creating ? t('createLabel') : t('editLabel')}
      data-testid="tournament-draft-form"
    >
      <CsrfField token={csrf} />
      {creating ? null : <input type="hidden" name="tournamentId" value={tournamentId} />}
      {creating ? (
        <Select
          name="sport"
          label={t('sport')}
          value={sport}
          onChange={(next) => {
            setSport(next);
            setRulesetId(
              (props.rulesets ?? []).find((ruleset) => ruleset.sport === next)?.id ?? '',
            );
          }}
          options={sports.map((option) => ({ value: option, label: tSport(option) }))}
        />
      ) : null}
      <Input
        name="title"
        label={t('title')}
        defaultValue={values.title}
        maxLength={120}
        required
        error={errorFor('title')}
      />
      <div className="grid gap-1.5">
        <label htmlFor="tournament-description" className="type-caption text-foreground-muted">
          {t('description')}
        </label>
        <textarea
          id="tournament-description"
          name="description"
          defaultValue={values.description}
          maxLength={4000}
          rows={4}
          className={TEXTAREA_CLASS}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="startDate"
          type="date"
          label={t('startDate')}
          defaultValue={values.startDate}
          required
          error={errorFor('startDate')}
        />
        <Input
          name="startTime"
          type="time"
          label={t('startTime')}
          defaultValue={values.startTime}
          required
        />
        <Input
          name="endDate"
          type="date"
          label={t('endDate')}
          defaultValue={values.endDate}
          required
          error={errorFor('endDate')}
        />
        <Input
          name="endTime"
          type="time"
          label={t('endTime')}
          defaultValue={values.endTime}
          required
        />
      </div>
      <Select
        name="timezone"
        label={t('timezone')}
        defaultValue={values.timezone}
        options={timezones}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="region"
          label={t('region')}
          hint={t('regionHint')}
          defaultValue={values.region}
          maxLength={2}
          required
          error={errorFor('region')}
        />
        <Input
          name="currency"
          label={t('currency')}
          hint={t('currencyHint')}
          defaultValue={values.currency}
          maxLength={3}
          required
          error={errorFor('currency')}
        />
      </div>
      {chosen === undefined ? (
        <p className="text-xs text-foreground-muted">{t('rulesNote')}</p>
      ) : (
        <div className="flex flex-col gap-2" data-testid="ruleset-picker">
          <Select
            name="rulesetId"
            label={t('ruleset')}
            value={chosen.id}
            onChange={setRulesetId}
            options={offered.map((ruleset) => ({
              value: ruleset.id,
              label: t('rulesetOption', { name: ruleset.name, version: ruleset.version }),
            }))}
          />
          <RulesetSummary rules={chosen.settings} testId="ruleset-preview" />
          <p className="text-xs text-foreground-muted">{t('rulesetNote')}</p>
        </div>
      )}
      <TournamentFormError result={form.result} />
      <Saved result={form.result} />
      <div>
        <Button type="submit" loading={form.pending}>
          {creating ? t('create') : t('save')}
        </Button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- divisions */

export interface DivisionFormProps {
  readonly csrf: string;
  readonly tournamentId: string;
  /** Absent: add a division. */
  readonly division?: TournamentDivisionView;
  /** The fee box's current text, in the tournament's own currency. */
  readonly feeText: string;
  readonly currency: string;
  /** Formats and entry kinds the ruleset offers; every catalogue value when unknown. */
  readonly formats?: readonly (typeof TOURNAMENT_FORMATS)[number][];
  readonly entryKinds?: readonly (typeof TOURNAMENT_ENTRY_KINDS)[number][];
  /**
   * TASK-245b (q1440): a table tennis tournament, whose team divisions play ties —
   * the form offers team entries and the tie system (sent for a team division only).
   */
  readonly teamTies?: boolean;
  /**
   * TASK-244i: `limited` after publishing — the name and a capacity no lower
   * than the places held, nothing else (the API's division lock decides).
   */
  readonly mode?: 'full' | 'limited';
}

export function DivisionForm(props: DivisionFormProps): React.JSX.Element {
  const { csrf, tournamentId, division, feeText, currency } = props;
  const t = useTranslations('tournaments.division');
  const tKind = useTranslations('tournaments.entryKind');
  const tFormat = useTranslations('tournaments.format');
  const adding = division === undefined;
  const form = useKeptForm(saveDivision, { resetOnSuccess: adding });
  const errorFor = useFieldError(form.result);
  const [format, setFormat] = useState<string>(division?.format ?? 'single_elimination');
  useRefreshOnSuccess(form.result);
  const formats = props.formats ?? TOURNAMENT_FORMATS;
  const kinds = props.entryKinds ?? TOURNAMENT_ENTRY_KINDS.filter((kind) => kind !== 'team');

  if (props.mode === 'limited' && division !== undefined) {
    return (
      <form
        action={form.formProps.action}
        onSubmit={form.formProps.onSubmit}
        className="flex flex-col gap-3"
        aria-label={t('editLabel', { name: division.name })}
        data-testid="division-edit-limited"
      >
        <CsrfField token={csrf} />
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="divisionId" value={division.id} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            name="name"
            label={t('name')}
            defaultValue={division.name}
            maxLength={80}
            required
            error={errorFor('name')}
          />
          <Input
            name="capacity"
            type="number"
            inputMode="numeric"
            min={Math.max(2, division.placesTaken)}
            max={1024}
            label={t('capacity')}
            hint={t('capacityHeld', { held: division.placesTaken })}
            defaultValue={String(division.capacity)}
            required
            error={errorFor('capacity')}
          />
        </div>
        <p className="text-xs text-foreground-muted">{t('limitedNote')}</p>
        <TournamentFormError result={form.result} />
        <Saved result={form.result} />
        <div>
          <Button type="submit" variant="secondary" loading={form.pending}>
            {t('save')}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-3"
      aria-label={adding ? t('addLabel') : t('editLabel', { name: division.name })}
      data-testid={adding ? 'division-add' : 'division-edit'}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      {adding ? null : <input type="hidden" name="divisionId" value={division.id} />}
      <Input
        name="name"
        label={t('name')}
        defaultValue={division?.name ?? ''}
        maxLength={80}
        required
        error={errorFor('name')}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          name="entryKind"
          label={t('entryKind')}
          defaultValue={division?.entryKind ?? kinds[0]}
          options={kinds.map((kind) => ({ value: kind, label: tKind(kind) }))}
        />
        <Select
          name="format"
          label={t('format')}
          value={format}
          onChange={setFormat}
          options={formats.map((value) => ({ value, label: tFormat(value) }))}
        />
        <Input
          name="capacity"
          type="number"
          inputMode="numeric"
          min={2}
          max={1024}
          label={t('capacity')}
          defaultValue={String(division?.capacity ?? 16)}
          required
          error={errorFor('capacity')}
        />
        <Input
          name="entryFee"
          inputMode="decimal"
          label={t('entryFee', { currency })}
          hint={t('entryFeeHint')}
          defaultValue={feeText}
          error={errorFor('entryFee')}
        />
      </div>
      {format === 'pools_knockout' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            name="pools"
            type="number"
            inputMode="numeric"
            min={2}
            max={32}
            label={t('pools')}
            defaultValue={
              division?.formatSettings.pools === null
                ? ''
                : String(division?.formatSettings.pools ?? 2)
            }
            error={errorFor('pools')}
          />
          <Input
            name="qualifiersPerPool"
            type="number"
            inputMode="numeric"
            min={1}
            max={8}
            label={t('qualifiersPerPool')}
            defaultValue={
              division?.formatSettings.qualifiersPerPool === null
                ? ''
                : String(division?.formatSettings.qualifiersPerPool ?? 2)
            }
            error={errorFor('qualifiersPerPool')}
          />
        </div>
      ) : null}
      {format === 'double_elimination' ? (
        <Select
          name="grandFinalReset"
          label={t('grandFinalReset')}
          hint={t('grandFinalResetHint')}
          defaultValue={division?.formatSettings.grandFinalReset ?? 'double'}
          options={GRAND_FINAL_RESETS.map((value) => ({
            value,
            label: t(`grandFinalResets.${value}`),
          }))}
        />
      ) : null}
      {format === 'single_elimination' ? (
        <Select
          name="seeding"
          label={t('seeding')}
          hint={t('seedingHint')}
          defaultValue={division?.formatSettings.seeding ?? 'standard'}
          options={TOURNAMENT_DIVISION_SEEDINGS.map((value) => ({
            value,
            label: t(`seedings.${value}`),
          }))}
        />
      ) : null}
      {format === 'swiss' ? (
        <fieldset className="flex flex-col gap-2" data-testid="swiss-settings">
          <legend className="text-sm font-semibold">{t('swiss')}</legend>
          <Input
            name="swissRounds"
            type="number"
            inputMode="numeric"
            min={1}
            max={SWISS_ROUNDS_MAX}
            label={t('swissRounds')}
            hint={t('swissRoundsHint')}
            defaultValue={String(
              division?.formatSettings.swiss?.rounds ?? SWISS_SETTINGS_DEFAULT.rounds,
            )}
            error={errorFor('swissRounds')}
          />
          <Select
            name="swissByeScore"
            label={t('swissByeScore')}
            defaultValue={String(
              division?.formatSettings.swiss?.byeScore ?? SWISS_SETTINGS_DEFAULT.byeScore,
            )}
            options={[
              { value: '1', label: t('swissByeWin') },
              { value: '0', label: t('swissByeNothing') },
            ]}
          />
          {SWISS_TIEBREAKS.map((tiebreak) => (
            <Checkbox
              key={tiebreak}
              name={`tiebreak_${tiebreak}`}
              defaultChecked={(
                division?.formatSettings.swiss?.tiebreaks ?? SWISS_SETTINGS_DEFAULT.tiebreaks
              ).includes(tiebreak)}
              label={t(`swissTiebreaks.${tiebreak}`)}
            />
          ))}
        </fieldset>
      ) : null}
      {format === 'rotating_partners' ? (
        <fieldset className="flex flex-col gap-2" data-testid="rotating-settings">
          <legend className="text-sm font-semibold">{t('rotating')}</legend>
          <p className="text-xs text-foreground-muted">{t('rotatingHint')}</p>
          <Input
            name="rotatingRounds"
            type="number"
            inputMode="numeric"
            min={1}
            max={ROTATING_ROUNDS_MAX}
            label={t('rotatingRounds')}
            defaultValue={String(
              division?.formatSettings.rotating?.rounds ?? ROTATING_SETTINGS_DEFAULT.rounds,
            )}
            error={errorFor('rotatingRounds')}
          />
          <Input
            name="rotatingCourts"
            type="number"
            inputMode="numeric"
            min={1}
            max={ROTATING_COURTS_MAX}
            label={t('rotatingCourts')}
            hint={t('rotatingCourtsHint')}
            defaultValue={
              division?.formatSettings.rotating?.courts === undefined ||
              division.formatSettings.rotating.courts === null
                ? ''
                : String(division.formatSettings.rotating.courts)
            }
            error={errorFor('rotatingCourts')}
          />
        </fieldset>
      ) : null}
      {format === 'round_robin' ||
      format === 'double_elimination' ||
      format === 'swiss' ||
      format === 'rotating_partners' ? null : (
        <Checkbox
          name="thirdPlace"
          defaultChecked={division?.formatSettings.thirdPlace ?? false}
          label={t('thirdPlace')}
        />
      )}
      {props.teamTies === true ? (
        <fieldset className="flex flex-col gap-2" data-testid="team-tie-settings">
          <legend className="text-sm font-semibold">{t('teamTie')}</legend>
          <p className="text-xs text-foreground-muted">{t('teamTieHint')}</p>
          <Select
            name="teamTieSystem"
            label={t('teamTieSystem')}
            defaultValue={division?.formatSettings.teamTie?.system ?? 'swaythling'}
            options={TEAM_TIE_SYSTEM_KEYS.map((value) => ({
              value,
              label: t(`teamTieSystems.${value}`),
            }))}
          />
          {errorFor('teamTieSystem') === undefined ? null : (
            <p className="text-sm text-danger">{errorFor('teamTieSystem')}</p>
          )}
          <Checkbox
            name="teamTiePlayAll"
            defaultChecked={division?.formatSettings.teamTie?.stopOnClinch === false}
            label={t('teamTiePlayAll')}
          />
        </fieldset>
      ) : null}
      <TournamentFormError result={form.result} />
      <Saved result={form.result} />
      <div>
        <Button type="submit" variant={adding ? 'primary' : 'secondary'} loading={form.pending}>
          {adding ? t('add') : t('save')}
        </Button>
      </div>
    </form>
  );
}

/**
 * TASK-244i: remove a division — a draft's, or one holding no place before the
 * draw (the page draws it only then; the API judges under the lock). A
 * confirmation step first, because a published division's waitlist goes with it.
 */
export function RemoveDivisionForm({
  csrf,
  tournamentId,
  division,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly division: TournamentDivisionView;
}): React.JSX.Element {
  const t = useTranslations('tournaments.division.remove');
  const [confirming, setConfirming] = useState(false);
  const form = useKeptForm(removeDivision);
  useRefreshOnSuccess(form.result);

  if (!confirming) {
    return (
      <div>
        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
          {t('start', { name: division.name })}
        </Button>
      </div>
    );
  }
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-2"
      aria-label={t('label', { name: division.name })}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={division.id} />
      <input type="hidden" name="confirm" value="yes" />
      <p className="text-sm">{division.waitlisted > 0 ? t('warningWaitlist') : t('warning')}</p>
      <TournamentFormError result={form.result} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="danger" loading={form.pending}>
          {t('confirm')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setConfirming(false)}>
          {t('keep')}
        </Button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- lifecycle */

export function LifecycleControls({
  csrf,
  tournamentId,
  moves,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  /** The machine's moves from here, `cancel` excepted (its own form). */
  readonly moves: readonly Exclude<LifecycleMove, 'cancel'>[];
}): React.JSX.Element | null {
  const t = useTranslations('tournaments.manage');
  const form = useKeptForm(moveTournament);
  useRefreshOnSuccess(form.result);
  if (moves.length === 0) return null;
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-2"
      aria-label={t('lifecycleLabel')}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <TournamentFormError result={form.result} />
      <div className="flex flex-wrap gap-2">
        {moves.map((move) => (
          <Button key={move} type="submit" name="move" value={move} disabled={form.pending}>
            {t(`move.${move}`)}
          </Button>
        ))}
      </div>
    </form>
  );
}

export function CancelTournamentForm({
  csrf,
  tournamentId,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.manage.cancel');
  const [confirming, setConfirming] = useState(false);
  const form = useKeptForm(cancelTournament);
  const errorFor = useFieldError(form.result);
  useRefreshOnSuccess(form.result);

  if (!confirming) {
    return (
      <div>
        <Button type="button" variant="danger" onClick={() => setConfirming(true)}>
          {t('start')}
        </Button>
      </div>
    );
  }
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-3"
      aria-label={t('label')}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="confirm" value="yes" />
      <p className="text-sm">{t('warning')}</p>
      <Input name="reason" label={t('reason')} maxLength={500} error={errorFor('reason')} />
      <TournamentFormError result={form.result} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" loading={form.pending}>
          {t('confirm')}
        </Button>
        <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
          {t('keep')}
        </Button>
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------- seeds */

export function SeedForm({
  csrf,
  tournamentId,
  entryId,
  entryName,
  seed,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly entryId: string;
  readonly entryName: string;
  readonly seed: number | null;
}): React.JSX.Element {
  const t = useTranslations('tournaments.manage.entrants');
  const form = useKeptForm(setEntrySeed);
  const errorFor = useFieldError(form.result);
  useRefreshOnSuccess(form.result);
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-wrap items-end gap-2"
      aria-label={t('seedLabel', { name: entryName })}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="entryId" value={entryId} />
      <Input
        name="seed"
        type="number"
        inputMode="numeric"
        min={1}
        max={1024}
        label={t('seedFor', { name: entryName })}
        defaultValue={seed === null ? '' : String(seed)}
        containerClassName="w-40"
        error={errorFor('seed')}
      />
      <Button type="submit" size="sm" variant="secondary" loading={form.pending}>
        {t('saveSeed')}
      </Button>
      <div className="basis-full">
        <TournamentFormError result={form.result} />
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------- staff */

export function AddStaffForm({
  csrf,
  tournamentId,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.manage.staff');
  const form = useKeptForm(addTournamentStaff, { resetOnSuccess: true });
  const errorFor = useFieldError(form.result);
  useRefreshOnSuccess(form.result);
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-3"
      aria-label={t('addLabel')}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="account"
          label={t('account')}
          hint={t('accountHint')}
          autoComplete="off"
          error={errorFor('account')}
        />
        <StaffRoleSelect />
      </div>
      <TournamentFormError result={form.result} />
      <div>
        <Button type="submit" variant="secondary" loading={form.pending}>
          {t('add')}
        </Button>
      </div>
    </form>
  );
}

function StaffRoleSelect(): React.JSX.Element {
  const t = useTranslations('tournaments.manage.staff');
  return (
    <Select
      name="role"
      label={t('role')}
      defaultValue="director"
      options={TOURNAMENT_STAFF_ROLES.map((role) => ({ value: role, label: t(`roles.${role}`) }))}
    />
  );
}

export function RemoveStaffForm({
  csrf,
  tournamentId,
  userId,
  name,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly userId: string;
  readonly name: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.manage.staff');
  const form = useKeptForm(removeTournamentStaff);
  useRefreshOnSuccess(form.result);
  return (
    <form action={form.formProps.action} onSubmit={form.formProps.onSubmit} className="inline">
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" size="sm" variant="ghost" loading={form.pending}>
        {t('remove', { name })}
      </Button>
      <TournamentFormError result={form.result} />
    </form>
  );
}
