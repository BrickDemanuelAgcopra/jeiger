'use client';

/**
 * Where this listing will travel — feature map §7's service-area row, the
 * Business column (`BIZ-1`, `GEO-2`, `TASK-033`).
 *
 * ## Three states, one radio group
 *
 * "Nothing", "a named place", "a distance around my pin". They are mutually
 * exclusive by construction rather than by validation, which is what a radio
 * group is for — and it mirrors `ServiceAreaInputSchema`'s own refusal of two
 * shapes at once, so the control cannot express something the API rejects.
 *
 * The boundary upload — the schema's third shape — is deliberately absent:
 * drawing a polygon needs a map editor, and the platform-side console already
 * has the upload for the rare case that needs one.
 *
 * ## Kilometres here, metres on the wire
 *
 * People say "within twenty kilometres"; PostGIS measures in metres. The
 * conversion is one multiplication in `parseServiceAreaForm` and nowhere else.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, RadioGroup } from '@jeiger/ui';
import type { ServiceArea } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setServiceAreaAction } from '@/actions/listing.actions';
import { FormMessage } from '@/components/form-message';

export function ServiceAreaForm({
  businessId,
  area,
  csrfField,
  readOnly,
}: {
  readonly businessId: string;
  /**
   * `null` when nothing is set — and `undefined` is possible too.
   *
   * Nest answers a handler that returns `null` with an **empty body**, and
   * `readJson` turns an empty body into `undefined`. So the runtime value is
   * `undefined` where the type says `null`, and `area === null` was false while
   * `area.locationId` threw. Found by the browser sweep, which walked the
   * listing screen of a business with no service area. Compared with `== null`
   * throughout, which covers both.
   */
  readonly area: ServiceArea | null | undefined;
  readonly csrfField: React.ReactNode;
  readonly readOnly: boolean;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(setServiceAreaAction, IDLE);

  const initial = area == null ? 'none' : area.locationId !== null ? 'location' : 'radius';
  const [shape, setShape] = useState(initial);

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <p className="text-sm text-foreground-muted">{t('serviceAreaHint')}</p>

      <fieldset disabled={readOnly} className="space-y-4">
        <p className="type-label">{t('serviceArea')}</p>
        <RadioGroup
          name="shape"
          aria-label={t('serviceArea')}
          value={shape}
          onValueChange={setShape}
          options={[
            { value: 'none', label: t('serviceAreaNone') },
            { value: 'location', label: t('serviceAreaLocation') },
            { value: 'radius', label: t('serviceAreaRadius') },
          ]}
        />

        {shape === 'none' ? null : (
          <Input name="label" label={t('serviceAreaLabel')} defaultValue={area?.label ?? ''} />
        )}

        {/*
         * Only the selected shape's fields are rendered, so the form cannot
         * carry a radius *and* a location — the refusal the API would give is
         * a refusal this control makes unreachable.
         */}
        {shape === 'location' ? (
          <Input
            name="locationId"
            label={t('serviceAreaLocation')}
            mono
            defaultValue={area?.locationId ?? ''}
          />
        ) : null}

        {shape === 'radius' ? (
          <div className="grid gap-4 sm:grid-cols-3">
            <Input
              name="centerLatitude"
              label={t('latitude')}
              mono
              inputMode="decimal"
              defaultValue={area?.center?.latitude ?? ''}
            />
            <Input
              name="centerLongitude"
              label={t('longitude')}
              mono
              inputMode="decimal"
              defaultValue={area?.center?.longitude ?? ''}
            />
            <Input
              name="radiusKm"
              label="km"
              mono
              inputMode="decimal"
              defaultValue={
                area?.radiusM === null || area?.radiusM === undefined ? '' : area.radiusM / 1_000
              }
            />
          </div>
        ) : null}
      </fieldset>

      <FormMessage state={state} success={tApp('saved')} />
      {readOnly ? null : (
        <Button type="submit" loading={pending}>
          {shape === 'none' ? t('serviceAreaRemove') : tApp('save')}
        </Button>
      )}
    </form>
  );
}
