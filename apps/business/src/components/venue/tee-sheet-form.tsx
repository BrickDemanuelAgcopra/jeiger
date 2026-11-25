'use client';

/**
 * A golf offer's tee sheet — TASK-243c (`RST-7`; PRD §12 q1350, ADR-181 §3).
 *
 * The course states its tee times (first and last, the gap, the days), how many
 * players a tee time takes and the smallest booking, who may share a tee time,
 * and the rounds it sells with a price per player. Dated blocks close tee
 * times for a closure, a tournament or maintenance. Organizers then hold places
 * at a tee time; the course is never held whole.
 *
 * TASK-243j: a course with two nines states its turn (minutes to the tenth
 * tee); its tee times then also start on hole 10, and an 18-hole round holds
 * its places again at the back-nine tee time it reaches. TASK-243k: two-tee
 * (crossover) starts let 18-hole rounds start on hole 10 too.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  isoToZonedLocal,
  VENUE_TEE_BLOCK_REASONS,
  VENUE_TEE_HOLES,
  VENUE_TEE_PAIRINGS,
  type VenueTeeSheetView,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  addTeeBlockAction,
  removeTeeBlockAction,
  setTeeSheetAction,
} from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import { TEE_BLOCK_CONTROL, TEE_CONTROL, TEE_SHEET_DAYS } from '@/lib/tee-sheet-form';
import { priceText } from '@/lib/venue-form';

export function TeeSheetForm({
  businessId,
  view,
  currency,
  csrfField,
}: {
  readonly businessId: string;
  readonly view: VenueTeeSheetView;
  readonly currency: string | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.teeSheet');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    setTeeSheetAction,
    IDLE,
  );
  const errorOf = (name: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((error) => error.path === name)?.message;
  const sheet = view.sheet;
  const productOf = (holes: number) => sheet?.products.find((product) => product.holes === holes);

  return (
    <div className="space-y-6">
      <form
        action={action}
        onSubmit={submitWithoutReset(action)}
        className="space-y-4"
        data-testid={`tee-sheet-${view.venueTypeId}`}
      >
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="venueTypeId" value={view.venueTypeId} />
        {sheet === null ? <p className="text-sm text-foreground-muted">{t('none')}</p> : null}
        <div className="grid gap-4 sm:grid-cols-3">
          <Input
            name={TEE_CONTROL.firstTee}
            type="time"
            label={t('firstTee')}
            defaultValue={sheet?.firstTee ?? '07:00'}
            error={errorOf(TEE_CONTROL.firstTee)}
            required
          />
          <Input
            name={TEE_CONTROL.lastTee}
            type="time"
            label={t('lastTee')}
            defaultValue={sheet?.lastTee ?? '16:00'}
            error={errorOf(TEE_CONTROL.lastTee)}
            required
          />
          <Input
            name={TEE_CONTROL.intervalMin}
            type="number"
            min={4}
            max={60}
            label={t('interval')}
            defaultValue={sheet?.intervalMin ?? 10}
            error={errorOf(TEE_CONTROL.intervalMin)}
            required
          />
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('days')}</legend>
          <div className="flex flex-wrap gap-3">
            {TEE_SHEET_DAYS.map((day) => (
              <Checkbox
                key={day}
                name={TEE_CONTROL.day}
                value={String(day)}
                defaultChecked={sheet === null || sheet.days.includes(day)}
                label={t(`day.${String(day)}`)}
              />
            ))}
          </div>
          {errorOf(TEE_CONTROL.day) === undefined ? null : (
            <p className="text-sm text-danger">{errorOf(TEE_CONTROL.day)}</p>
          )}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-3">
          <Input
            name={TEE_CONTROL.playersPerTeeTime}
            type="number"
            min={1}
            max={8}
            label={t('players')}
            hint={t('playersHint')}
            defaultValue={sheet?.playersPerTeeTime ?? 4}
            error={errorOf(TEE_CONTROL.playersPerTeeTime)}
            required
          />
          <Input
            name={TEE_CONTROL.minPlayers}
            type="number"
            min={1}
            max={8}
            label={t('minPlayers')}
            defaultValue={sheet?.minPlayers ?? 1}
            error={errorOf(TEE_CONTROL.minPlayers)}
            required
          />
          <Select
            name={TEE_CONTROL.pairing}
            label={t('pairing')}
            defaultValue={sheet?.pairing ?? 'open'}
            options={VENUE_TEE_PAIRINGS.map((pairing) => ({
              value: pairing,
              label: t(`pairingOption.${pairing}`),
            }))}
          />
        </div>
        <Input
          name={TEE_CONTROL.turnMin}
          type="number"
          min={60}
          max={300}
          label={t('turn')}
          hint={t('turnHint')}
          defaultValue={sheet?.turnMin ?? ''}
          error={errorOf(TEE_CONTROL.turnMin)}
        />
        <div className="flex flex-col gap-1">
          <Checkbox
            name={TEE_CONTROL.crossover}
            defaultChecked={sheet?.crossover === true}
            label={t('crossover')}
          />
          <p className="text-xs text-foreground-muted">{t('crossoverHint')}</p>
          {errorOf(TEE_CONTROL.crossover) === undefined ? null : (
            <p className="text-sm text-danger">{errorOf(TEE_CONTROL.crossover)}</p>
          )}
        </div>
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">{t('rounds')}</legend>
          {VENUE_TEE_HOLES.map((holes) => (
            <div key={holes} className="grid items-end gap-3 sm:grid-cols-2">
              <Checkbox
                name={TEE_CONTROL.sells(holes)}
                defaultChecked={sheet === null ? holes === 18 : productOf(holes) !== undefined}
                label={t('sells', { holes })}
              />
              <Input
                name={TEE_CONTROL.price(holes)}
                label={t('price', { holes, currency: currency ?? '' })}
                hint={currency === null ? t('noCurrency') : undefined}
                defaultValue={priceText(productOf(holes)?.pricePerPlayerMinor ?? null, currency)}
                error={errorOf(TEE_CONTROL.price(holes))}
                inputMode="decimal"
              />
            </div>
          ))}
          {errorOf(TEE_CONTROL.sells(18)) === undefined ? null : (
            <p className="text-sm text-danger">{errorOf(TEE_CONTROL.sells(18))}</p>
          )}
        </fieldset>
        <FormMessage state={state} success={tApp('saved')} />
        <Button type="submit" loading={pending}>
          {tApp('save')}
        </Button>
      </form>

      {sheet === null ? null : (
        <TeeBlocks businessId={businessId} view={view} csrfField={csrfField} />
      )}
    </div>
  );
}

function TeeBlocks({
  businessId,
  view,
  csrfField,
}: {
  readonly businessId: string;
  readonly view: VenueTeeSheetView;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.teeSheet');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    addTeeBlockAction,
    IDLE,
  );
  const [removed, remove, removing] = useActionState<ActionResult<null> | undefined, FormData>(
    removeTeeBlockAction,
    IDLE,
  );
  const errorOf = (name: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((error) => error.path === name)?.message;
  const zone = view.timezone;
  const local = (iso: string): string => {
    const wall = zone === null ? undefined : isoToZonedLocal(iso, zone);
    return wall === undefined ? iso : `${wall.date} ${wall.time}`;
  };

  return (
    <section className="space-y-3" aria-labelledby={`tee-blocks-${view.venueTypeId}`}>
      <h3 id={`tee-blocks-${view.venueTypeId}`} className="type-label">
        {t('blocks')}
      </h3>
      {view.blocks.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('noBlocks')}</p>
      ) : (
        <ul className="space-y-2">
          {view.blocks.map((block) => (
            <li key={block.id} className="flex flex-wrap items-center gap-3 text-sm">
              <span>
                {t('blockLine', {
                  from: local(block.startsAt),
                  to: local(block.endsAt),
                  reason: t(`reason.${block.reason}`),
                })}
                {block.note === null ? null : ` — ${block.note}`}
              </span>
              <form action={remove} onSubmit={submitWithoutReset(remove)}>
                {csrfField}
                <input type="hidden" name="businessId" value={businessId} />
                <input type="hidden" name="venueTypeId" value={view.venueTypeId} />
                <input type="hidden" name="blockId" value={block.id} />
                <Button type="submit" variant="ghost" size="sm" loading={removing}>
                  {t('removeBlock')}
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <FormMessage state={removed} />
      {zone === null ? (
        <p className="text-sm text-foreground-muted">{t('noTimezone')}</p>
      ) : (
        <form action={action} onSubmit={submitWithoutReset(action)} className="space-y-3">
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="venueTypeId" value={view.venueTypeId} />
          <p className="text-sm text-foreground-muted">{t('blockHint', { zone })}</p>
          <div className="grid gap-3 sm:grid-cols-4">
            <Input
              name={TEE_BLOCK_CONTROL.startDate}
              type="date"
              label={t('blockStartDate')}
              error={errorOf(TEE_BLOCK_CONTROL.startDate)}
              required
            />
            <Input
              name={TEE_BLOCK_CONTROL.startTime}
              type="time"
              label={t('blockStartTime')}
              defaultValue="00:00"
              required
            />
            <Input
              name={TEE_BLOCK_CONTROL.endDate}
              type="date"
              label={t('blockEndDate')}
              error={errorOf(TEE_BLOCK_CONTROL.endDate)}
              required
            />
            <Input
              name={TEE_BLOCK_CONTROL.endTime}
              type="time"
              label={t('blockEndTime')}
              defaultValue="23:59"
              required
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              name={TEE_BLOCK_CONTROL.reason}
              label={t('blockReason')}
              defaultValue="closure"
              options={VENUE_TEE_BLOCK_REASONS.filter(
                // TASK-243l: an accepted shotgun quote writes its own block.
                (reason) => reason !== 'shotgun',
              ).map((reason) => ({
                value: reason,
                label: t(`reason.${reason}`),
              }))}
            />
            <Input
              name={TEE_BLOCK_CONTROL.note}
              label={t('blockNote')}
              maxLength={200}
              error={errorOf(TEE_BLOCK_CONTROL.note)}
            />
          </div>
          <FormMessage state={state} />
          <Button type="submit" loading={pending}>
            {t('addBlock')}
          </Button>
        </form>
      )}
    </section>
  );
}
