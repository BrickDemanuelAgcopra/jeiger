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
 *
 * ## The total, and a table that follows it (TASK-230, PRD §12 q1343)
 *
 * The estimate is drawn as its parts: the venue, the Theme products (each its
 * price times its quantity, set in the Theme section) and **Other costs**, a
 * box for whatever the event costs beyond those two. The estimated total is
 * their sum (`estimateTotalMinor`), recomputed as the box is typed. Share and
 * Owes are drawn for every scheme as soon as it is chosen, with the engine's
 * own percentages (`previewSharePcts`, the split `apportion` will save) and
 * cents (`allocateMinor`), so nothing waits for Save. The server's answer
 * still decides: a saved table is what it stored.
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, Select, formatMoney } from '@jeiger/ui';
import {
  allocateMinor,
  estimatePartsOf,
  estimateTotalMinor,
  perPersonEstimate,
  PLANNED_HEADCOUNT_MIN,
  previewCustomShareErrors,
  previewSharePcts,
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
  /** The event is still a Draft: nobody has been invited yet (prod walk, 2026-11-23). */
  readonly draft?: boolean;
}

export function CostShareForm({
  csrf,
  eventId,
  eventType,
  view,
  schemes,
  locale,
  locked,
  draft = false,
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
  const [otherCost, setOtherCost] = useState(
    view.estimate.otherCostMinor === null
      ? ''
      : minorToMajorString(view.estimate.otherCostMinor, digits),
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
              error.path !== 'otherCostMinor' &&
              error.path !== 'plannedHeadcount',
          )
          .map((error) => error.message)
      : []),
    ...live.filter((error) => error.party === undefined).map((error) => error.message),
  ];

  /** The other costs as typed; `undefined` when the box cannot be read. */
  const otherTyped =
    otherCost.trim() === '' ? null : (parseMajorToMinor(otherCost, digits) ?? undefined);
  const parts = estimatePartsOf(view.estimate.lines);
  const effective = estimateTotalMinor(view.estimate.computedMinor, otherTyped ?? null);
  const sum = shares.reduce((total, share) => total + share.pct, 0);
  /** The percentages the chosen scheme gives each row, as `apportion` will. */
  const pctsNow =
    scheme === null
      ? null
      : previewSharePcts(
          scheme,
          view.rows.length,
          shares.map((share) => share.pct),
        );
  const amounts = pctsNow === null ? null : allocateMinor(effective, pctsNow);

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

      {inputs.override ? (
        <Input
          label={t('otherLabel', { currency: view.estimate.currency })}
          hint={t('otherHint')}
          name="otherCost"
          inputMode="decimal"
          value={otherCost}
          disabled={locked}
          onChange={(change) => setOtherCost(change.target.value)}
          error={
            otherTyped === undefined
              ? t('otherInvalid')
              : result !== undefined && !result.ok && !touched
                ? result.fieldErrors.find((error) => error.path === 'otherCostMinor')?.message
                : view.errors.find((error) => error.field === 'otherCostMinor')?.message
          }
          data-testid="cost-other"
        />
      ) : null}

      {inputs.estimate ? (
        <dl
          className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm"
          data-testid="cost-estimate"
        >
          <dt className="text-foreground-muted">{t('venuePart')}</dt>
          <dd className="type-mono text-right" data-testid="estimate-venue">
            {money(parts.venueMinor)}
          </dd>
          <dt className="text-foreground-muted">{t('productsPart')}</dt>
          <dd className="type-mono text-right" data-testid="estimate-products">
            {money(parts.productsMinor)}
          </dd>
          {inputs.override ? (
            <>
              <dt className="text-foreground-muted">{t('otherPart')}</dt>
              <dd className="type-mono text-right" data-testid="estimate-other">
                {money(otherTyped ?? 0)}
              </dd>
            </>
          ) : null}
          <dt className="font-semibold">{t('estimate')}</dt>
          <dd className="type-price text-right" data-testid="estimate-total">
            {money(inputs.override ? effective : view.estimate.computedMinor)}
          </dd>
        </dl>
      ) : null}
      {inputs.estimate && !view.estimate.complete ? (
        <p className="text-xs text-foreground-muted">{t('estimateIncomplete')}</p>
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
                const amount = amounts?.[index] ?? null;
                const pctNow = pctsNow?.[index] ?? null;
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
                          {row.status === null
                            ? ''
                            : ` · ${t(draft && row.status === 'Invited' ? 'status.notSent' : `status.${row.status}`)}`}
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
                      ) : pctNow === null ? (
                        '—'
                      ) : (
                        `${pctNow}%`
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
          {saved ? null : (
            <p className="type-caption border-t border-border px-3.5 py-2 text-foreground-muted">
              {t('saveToKeep')}
            </p>
          )}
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
