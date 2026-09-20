'use client';

/**
 * Choosing a time (`RST-1`; P81b).
 *
 * ## Every slot is a form, not a link
 *
 * Holding a table is a write — it takes inventory away from other people for
 * five minutes — so a time is a submit button in its own `<form>`, never a
 * `GET` a crawler or a prefetch could fire. Next prefetches links on hover.
 *
 * ## What is offered is exactly what the API would accept
 *
 * `reservationSlots` **is** `reservationFit` over a date, so a start on this
 * screen is one the hold would take. It can still be refused — somebody else
 * may take the last covers in the seconds between — and that refusal comes
 * back with the engine's own reason, which is why the page re-reads the day's
 * availability rather than saying "try again".
 *
 * ## The area picker only appears where it can be honoured
 *
 * A slot carries the areas that could seat the party *at that start*, so the
 * choices change with the time. "Guarantee this area" is refused rather than
 * substituted, which is the whole point of it — and is said on the control,
 * because a guest ticking it should know it can cost them the booking.
 */

import { useActionState, useState } from 'react';
import { groupSlotsByPeriod, type Reservation, type SlotPeriod } from '@jeiger/contracts';
import { Button, Checkbox, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { holdTable } from '@/actions/reservation.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface SlotPickerCopy {
  readonly periods: Readonly<Record<SlotPeriod, string>>;
  readonly area: string;
  readonly anyArea: string;
  readonly guarantee: string;
  readonly guaranteeHint: string;
  readonly hold: string;
  readonly none: string;
}

export interface PickerSlot {
  /** ISO instant. */
  readonly startsAt: string;
  /** Already formatted in the restaurant's zone by the server. */
  readonly label: string;
  readonly areaIds: readonly string[];
}

export function SlotPicker({
  csrf,
  slug,
  businessId,
  date,
  partySize,
  linkCode,
  slots,
  areaNames,
  timezone,
  copy,
}: {
  readonly csrf: string;
  readonly slug: string;
  readonly businessId: string;
  readonly date: string;
  readonly partySize: number;
  readonly linkCode: string | undefined;
  readonly slots: readonly PickerSlot[];
  /** Area id → name, from the restaurant's own options. */
  readonly areaNames: Readonly<Record<string, string>>;
  readonly timezone: string;
  readonly copy: SlotPickerCopy;
}): React.JSX.Element {
  const [areaId, setAreaId] = useState('');
  const [guarantee, setGuarantee] = useState(false);
  /*
   * One action state for every time on the day, not one per button. A
   * successful hold **navigates**, so there is nothing to render afterwards;
   * what this holds is the refusal — and forty little result lines, thirty-nine
   * of them always empty, is not a page.
   */
  const [state, holdAction] = useActionState<ActionResult<Reservation> | undefined, FormData>(
    holdTable,
    IDLE,
  );

  if (slots.length === 0) {
    return (
      <p className="text-sm" data-testid="no-slots">
        {copy.none}
      </p>
    );
  }

  /*
   * The buckets are the contracts' own, computed in the **restaurant's** zone:
   * a table at seven in the evening is an evening table wherever the person
   * booking it happens to be sitting.
   */
  const groups = groupSlotsByPeriod(
    slots.map((slot) => ({ startsAt: new Date(slot.startsAt), areaIds: slot.areaIds })),
    timezone,
  );
  const bySlot = new Map(slots.map((slot) => [slot.startsAt, slot]));

  // Only areas some slot on this day could actually seat the party in.
  const offered = [...new Set(slots.flatMap((slot) => slot.areaIds))].filter(
    (id) => areaNames[id] !== undefined,
  );

  return (
    <div className="space-y-6">
      {offered.length > 0 ? (
        <div className="space-y-2">
          <Select
            name="areaPreference"
            label={copy.area}
            value={areaId}
            onChange={(value) => {
              setAreaId(value);
              // A guarantee with nothing to guarantee is refused by the
              // schema, so clearing the area clears the tick too.
              if (value === '') setGuarantee(false);
            }}
            options={[
              { value: '', label: copy.anyArea },
              ...offered.map((id) => ({ value: id, label: areaNames[id] ?? id })),
            ]}
            data-testid="reserve-area"
          />
          {areaId === '' ? null : (
            <Checkbox
              checked={guarantee}
              onCheckedChange={(checked) => setGuarantee(checked === true)}
              label={copy.guarantee}
              description={copy.guaranteeHint}
              data-testid="reserve-guarantee"
            />
          )}
        </div>
      ) : null}

      {groups.map((group) => (
        <section key={group.period} className="space-y-2">
          <h3 className="type-label">{copy.periods[group.period]}</h3>
          <ul className="flex flex-wrap gap-2">
            {group.slots.map((slot) => {
              const iso = slot.startsAt.toISOString();
              const row = bySlot.get(iso);
              // A chosen area this start cannot seat: the slot stays, and the
              // preference simply does not travel with it.
              const fits = areaId === '' || slot.areaIds.includes(areaId);
              return (
                <li key={iso}>
                  <form action={holdAction}>
                    <CsrfField token={csrf} />
                    <input type="hidden" name="slug" value={slug} />
                    <input type="hidden" name="businessId" value={businessId} />
                    <input type="hidden" name="date" value={date} />
                    <input type="hidden" name="startsAt" value={iso} />
                    <input type="hidden" name="partySize" value={String(partySize)} />
                    {fits && areaId !== '' ? (
                      <input type="hidden" name="areaId" value={areaId} />
                    ) : null}
                    {fits && areaId !== '' && guarantee ? (
                      <input type="hidden" name="guaranteeArea" value="on" />
                    ) : null}
                    {linkCode === undefined ? null : (
                      <input type="hidden" name="linkCode" value={linkCode} />
                    )}
                    <Button
                      type="submit"
                      variant="secondary"
                      size="sm"
                      data-testid="reserve-slot"
                      data-starts-at={iso}
                      aria-label={`${copy.hold} ${row?.label ?? iso}`}
                    >
                      {row?.label ?? iso}
                    </Button>
                  </form>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <FormError result={state} />
    </div>
  );
}
