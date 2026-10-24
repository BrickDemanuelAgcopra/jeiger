'use client';

/**
 * `EVT-7`'s cost-sharing selector (P52 · `CS-1`, `CS-2`, `CS-3`; feature map
 * §12 "Select in dropdown"; PDD §8.3).
 *
 * ## The list of schemes is the API's
 *
 * `GET /events/:id/cost-share/schemes` is already filtered by the
 * administrator's catalogue and by `can()` — a Date Event offers the RPS
 * Challenge only to somebody holding `rps.challenge` — so this renders exactly
 * that list. Rendering `COST_SHARE_SCHEME_DEFAULTS` would offer what the route
 * refuses, and would ignore an administrator who disabled a scheme.
 *
 * ## What each scheme shows
 *
 * `schemeInputs()`: the RPS Challenge "hides other cost inputs" (`CS-2`) — no
 * estimate, no override, no table, because the loser pays whatever it comes
 * to. Every other scheme shows the estimate (auto-computed from the venue and
 * the Theme, `CS-3`) with an editable total, and the apportionment table;
 * CUSTOM makes the percentages editable.
 *
 * ## Errors land on their row
 *
 * PDD §8.3's structured errors carry the `party` they are about, and the
 * action hands them back as `shares.<party>`. Each is rendered inside that
 * party's row, tied to its input with `aria-describedby`; an error naming no
 * party (the total is not 100%) goes under the table. Before the round trip,
 * `previewCustomShareErrors` marks a row the way the engine will, using the
 * steps the view carries (`costshare.pct_steps`) — the server's answer still
 * decides.
 *
 * ## Before anybody is invited (TASK-143, PRD §12 q1237)
 *
 * A Meetup's Organizer covers all and Equal save with nobody on the list, so
 * the form offers a **planned headcount** (the organizer included) beside
 * them, and under Equal says what that comes to per person as it is typed —
 * `perPersonEstimate`, the same whole-percentage and cent rounding Send bills
 * by. The headcount is a plan: Send splits over whoever was invited.
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, Select, formatMoney } from '@jeiger/ui';
import {
  allocateMinor,
  perPersonEstimate,
  PLANNED_HEADCOUNT_MIN,
  previewCustomShareErrors,
  type CostShareScheme,
  type CostShareSchemeOption,
  type CostShareView,
} from '@jeiger/contracts';

import { setCostShare } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { FormError, FormSuccess } from '@/components/forms/form-parts';
import {
  currencyDigits,
  minorToMajorString,
  parseMajorToMinor,
  schemeInputs,
} from '@/lib/event-form';

export interface CostShareFormProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly eventType: 'meetup' | 'date';
  readonly view: CostShareView;
  readonly schemes: readonly CostShareSchemeOption[];
  readonly locale: string;
  readonly locked: boolean;
}

export function CostShareForm({
  csrf,
  eventId,
  eventType,
  view,
  schemes,
  locale,
  locked,
}: CostShareFormProps): React.JSX.Element {
  const t = useTranslations('events.costShare');
  const router = useRouter();
  const tableId = useId();
  const [result, formAction, pending] = useActionState(setCostShare, undefined);
  const [scheme, setScheme] = useState<CostShareScheme | null>(view.scheme);
  /*
   * "Edited since the last answer", derived rather than reset in an effect:
   * an edit records which answer it followed, and a new answer from the
   * server makes it stale on its own.
   */
  const [editedAfter, setEditedAfter] = useState<{ readonly after: typeof result } | null>(null);
  const touched = editedAfter !== null && editedAfter.after === result;
  const setTouched = (value: boolean): void => setEditedAfter(value ? { after: result } : null);
  const [pcts, setPcts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      view.rows.map((row) => [row.party, row.pct === null ? '' : String(row.pct)]),
    ),
  );
  const digits = currencyDigits(view.estimate.currency);
  const [override, setOverride] = useState(
    view.estimate.overrideMinor === null
      ? ''
      : minorToMajorString(view.estimate.overrideMinor, digits),
  );

  const [headcount, setHeadcount] = useState(
    view.plannedHeadcount === null ? '' : String(view.plannedHeadcount),
  );

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  const inputs = schemeInputs(scheme);
  /** TASK-143: the schemes a Meetup may save before anybody is invited. */
  const plans = eventType === 'meetup' && (scheme === 'EQUAL' || scheme === 'ORGANIZER_ALL');
  const saved = scheme !== null && scheme === view.scheme;

  const shares = view.rows.map((row) => ({
    party: row.party,
    pct:
      Number.isInteger(Number(pcts[row.party])) && pcts[row.party] !== ''
        ? Number(pcts[row.party])
        : 0,
  }));
  const live =
    scheme === 'CUSTOM' && touched ? previewCustomShareErrors(shares, view.pctSteps) : [];

  /** The message for a row: the server's last answer, else the live check. */
  const rowError = (party: string): string | undefined => {
    if (result !== undefined && !result.ok && !touched) {
      const server = result.fieldErrors.find((error) => error.path === `shares.${party}`);
      if (server !== undefined) return server.message;
    }
    return live.find((error) => error.party === party)?.message;
  };
  const tableErrors = [
    ...(result !== undefined && !result.ok && !touched
      ? result.fieldErrors
          .filter(
            (error) =>
              !error.path.startsWith('shares.') &&
              error.path !== 'estimatedCostOverrideMinor' &&
              error.path !== 'plannedHeadcount',
          )
          .map((error) => error.message)
      : []),
    ...live.filter((error) => error.party === undefined).map((error) => error.message),
  ];

  const effective = (() => {
    const typed = override.trim() === '' ? null : parseMajorToMinor(override, digits);
    return typed ?? view.estimate.computedMinor;
  })();
  const sum = shares.reduce((total, share) => total + share.pct, 0);
  const amounts =
    scheme === 'CUSTOM' && sum === 100
      ? allocateMinor(
          effective,
          shares.map((share) => share.pct),
        )
      : null;

  const money = (minor: number): string => formatMoney(minor, view.estimate.currency, locale);
  const planned = Number(headcount);
  const perPerson =
    plans && scheme === 'EQUAL' && headcount.trim() !== ''
      ? perPersonEstimate(effective, planned)
      : null;

  return (
    <form action={formAction} aria-label={t('formLabel')} className="flex flex-col gap-4">
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="eventType" value={eventType} />
      <input type="hidden" name="currencyDigits" value={digits} />

      <Select
        label={t('schemeLabel')}
        name="scheme"
        value={scheme ?? ''}
        disabled={locked}
        onChange={(value) => {
          setScheme(value === '' ? null : (value as CostShareScheme));
          setTouched(false);
        }}
        options={[
          { value: '', label: t('schemeNone'), disabled: true },
          ...schemes.map((option) => ({ value: option.code, label: option.label })),
        ]}
      />
      {schemes.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('noSchemes')}</p>
      ) : null}

      {scheme === 'RPS_CHALLENGE' ? (
        <p
          className="rounded-md border border-border bg-surface-muted p-3 text-sm"
          data-testid="rps-notice"
        >
          {t('rpsNotice')}
        </p>
      ) : null}

      {inputs.estimate ? (
        <div className="flex flex-col gap-2" data-testid="cost-estimate">
          <p className="text-sm">
            <span className="text-foreground-muted">{t('estimate')}: </span>
            <span className="type-price">{money(view.estimate.computedMinor)}</span>
          </p>
          {view.estimate.complete ? null : (
            <p className="text-xs text-foreground-muted">{t('estimateIncomplete')}</p>
          )}
        </div>
      ) : null}

      {inputs.override ? (
        <Input
          label={t('overrideLabel', { currency: view.estimate.currency })}
          hint={t('overrideHint')}
          name="estimatedCost"
          inputMode="decimal"
          value={override}
          disabled={locked}
          onChange={(change) => setOverride(change.target.value)}
          error={
            result !== undefined && !result.ok
              ? result.fieldErrors.find((error) => error.path === 'estimatedCostOverrideMinor')
                  ?.message
              : undefined
          }
          data-testid="cost-override"
        />
      ) : null}

      {plans ? (
        <div className="flex flex-col gap-2">
          <Input
            label={t('headcountLabel')}
            hint={t('headcountHint')}
            name="plannedHeadcount"
            type="number"
            inputMode="numeric"
            min={PLANNED_HEADCOUNT_MIN}
            step={1}
            value={headcount}
            disabled={locked}
            onChange={(change) => setHeadcount(change.target.value)}
            error={
              result !== undefined && !result.ok
                ? result.fieldErrors.find((error) => error.path === 'plannedHeadcount')?.message
                : undefined
            }
            data-testid="planned-headcount"
          />
          {perPerson === null ? null : (
            <output className="text-sm" data-testid="per-person-estimate">
              {t('perPerson', {
                each: money(perPerson.perPersonMinor),
                count: planned,
                organizer: money(perPerson.organizerMinor),
              })}
            </output>
          )}
        </div>
      ) : null}

      {inputs.table ? (
        <div
          // The kit's apportionment table (`CostShareTable`, TASK-117s PR-2):
          // the same surface, header row and cell rhythm, with this form's own
          // inputs and per-row refusals inside it.
          className="overflow-x-auto rounded-md border border-border bg-surface"
          data-testid="apportionment-table"
        >
          <table className="w-full border-collapse text-left text-sm" id={tableId}>
            <caption className="sr-only">{t('caption')}</caption>
            <thead>
              <tr className="bg-surface-muted">
                <th scope="col" className="type-label px-3.5 py-2.5 text-foreground-muted">
                  {t('party')}
                </th>
                <th
                  scope="col"
                  className="type-label px-3.5 py-2.5 text-right text-foreground-muted"
                >
                  {t('share')}
                </th>
                <th
                  scope="col"
                  className="type-label px-3.5 py-2.5 text-right text-foreground-muted"
                >
                  {t('owes')}
                </th>
              </tr>
            </thead>
            <tbody>
              {view.rows.map((row, index) => {
                const error = inputs.percentages ? rowError(row.party) : undefined;
                const errorId = `${tableId}-error-${index}`;
                const amount =
                  scheme === 'CUSTOM' ? (amounts?.[index] ?? null) : saved ? row.amountMinor : null;
                return (
                  <tr
                    key={row.party}
                    className="border-t border-border align-top"
                    data-testid={`share-row-${row.party}`}
                  >
                    <th scope="row" className="px-3.5 py-3 font-normal">
                      <span className="grid min-w-0 gap-0.5">
                        <span className="type-body-sm font-semibold">{row.name}</span>
                        <span className="type-caption text-foreground-muted">
                          {t(`role.${row.role}`)}
                          {row.status === null ? '' : ` · ${t(`status.${row.status}`)}`}
                        </span>
                      </span>
                      {error === undefined ? null : (
                        <span id={errorId} role="alert" className="mt-1 block text-xs text-danger">
                          {error}
                        </span>
                      )}
                    </th>
                    <td className="type-mono px-3.5 py-3 text-right">
                      {inputs.percentages ? (
                        <span className="inline-flex items-center gap-1.5">
                          {/* `step` 1, not the smallest configured step: the steps are a
                              rule this form explains in the row, and a browser that
                              silently refused to submit 35 would explain nothing. */}
                          <input
                            type="number"
                            name={`pct:${row.party}`}
                            min={0}
                            max={100}
                            step={1}
                            value={pcts[row.party] ?? ''}
                            disabled={locked}
                            aria-label={t('shareOf', { name: row.name })}
                            aria-invalid={error === undefined ? undefined : true}
                            aria-describedby={error === undefined ? undefined : errorId}
                            onChange={(change) => {
                              setPcts({ ...pcts, [row.party]: change.target.value });
                              setTouched(true);
                            }}
                            className="h-8 w-20 rounded-input border border-border bg-surface-sunken px-2.5 text-right focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-(--opacity-disabled)"
                          />
                          <span aria-hidden="true">%</span>
                        </span>
                      ) : saved && row.pct !== null ? (
                        `${row.pct}%`
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="type-mono px-3.5 py-3 text-right">
                      {amount === null ? '—' : money(amount)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {inputs.percentages ? (
              <tfoot>
                <tr className="border-t border-border-strong bg-surface-muted">
                  <th scope="row" className="type-body-sm px-3.5 py-3 font-semibold">
                    {t('total')}
                  </th>
                  <td className="type-mono px-3.5 py-3 text-right" data-testid="share-sum">
                    {sum}%
                  </td>
                  <td className="type-price px-3.5 py-3 text-right">{money(effective)}</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
          {!inputs.percentages && !saved ? (
            <p className="type-caption border-t border-border px-3.5 py-2 text-foreground-muted">
              {t('saveToSee')}
            </p>
          ) : null}
        </div>
      ) : null}

      {tableErrors.length === 0 ? null : (
        <ul
          role="alert"
          className="flex flex-col gap-1 text-sm text-danger"
          data-testid="share-errors"
        >
          {[...new Set(tableErrors)].map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}

      {result !== undefined && !result.ok && result.code !== 'cost_share_invalid' ? (
        <FormError result={result} />
      ) : null}
      {result?.ok === true ? <FormSuccess>{t('saved')}</FormSuccess> : null}

      {locked ? null : (
        <Button type="submit" loading={pending} disabled={scheme === null} className="self-start">
          {t('save')}
        </Button>
      )}
    </form>
  );
}
