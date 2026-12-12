'use client';

/**
 * Payment by QR — TASK-282 (`EVT-26`, `BIZ-11`; PRD §12 q1494–q1496).
 *
 * A venue in a country where bookings are paid by QR (the Philippines first)
 * uploads its QR Ph code from GCash, Maya or its bank app, names the account
 * and says what the organizer should know. Organizers then scan it, send the
 * reference and a receipt, and the team confirms on the booking page after
 * checking its own wallet or bank history. The QR is uploaded at once (a
 * `venue_payment` media item owned by the listing) and saved with the form.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import { VENUE_PAYMENT_WALLETS, type VenuePaymentProfile } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setVenuePaymentProfileAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { uploadMedia } from '@/lib/client/upload-media';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';

const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function errorOf(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

export function VenuePaymentProfileForm({
  businessId,
  profile,
  csrfField,
}: {
  readonly businessId: string;
  readonly profile: VenuePaymentProfile;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.payment');
  const tApp = useTranslations('app');
  const ids = useId();
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    setVenuePaymentProfileAction,
    IDLE,
  );
  const [qrMediaId, setQrMediaId] = useState(profile.qrMediaId ?? '');
  const [preview, setPreview] = useState<string | null>(profile.qrUrl);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const upload = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    setUploadError(null);
    setUploading(true);
    const outcome = await uploadMedia(file, 'venue_payment', businessId);
    setUploading(false);
    if (!outcome.ok) {
      setUploadError(outcome.message ?? t('uploadFailed'));
      return;
    }
    setQrMediaId(outcome.payload.id);
    setPreview(URL.createObjectURL(file));
  };

  return (
    <form
      action={action}
      onSubmit={submitWithoutReset(action)}
      className="space-y-4"
      data-testid="venue-payment-profile"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="qrMediaId" value={qrMediaId} />
      <p className="text-sm" data-testid="venue-payment-in-use">
        {profile.inUse ? t('inUse') : t('notInUse')}
      </p>
      <div className="flex flex-col gap-2">
        {preview === null ? null : (
          // A local preview or a short-lived signed URL: next/image would cache it.
          // oxlint-disable-next-line nextjs/no-img-element
          <img
            src={preview}
            alt={t('qrAlt')}
            className="size-48 rounded-md border border-border bg-white object-contain p-2"
          />
        )}
        <Input
          type="file"
          accept="image/*"
          label={t('qr')}
          hint={uploading ? t('uploading') : t('qrHint')}
          error={uploadError ?? errorOf(state, 'qrMediaId')}
          onChange={(event) => {
            void upload(event.currentTarget.files?.[0]);
          }}
        />
      </div>
      <Input
        name="accountName"
        label={t('accountName')}
        hint={t('accountNameHint')}
        maxLength={100}
        required
        defaultValue={profile.accountName}
        error={errorOf(state, 'accountName')}
      />
      <Select
        name="wallet"
        label={t('wallet')}
        defaultValue={profile.wallet}
        options={VENUE_PAYMENT_WALLETS.map((wallet) => ({
          value: wallet,
          label: t(`walletOption.${wallet}`),
        }))}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-instructions`} className="text-sm font-medium">
          {t('instructions')}
        </label>
        <textarea
          id={`${ids}-instructions`}
          name="instructions"
          rows={3}
          maxLength={500}
          defaultValue={profile.instructions ?? ''}
          aria-describedby={`${ids}-instructions-hint`}
          className={TEXTAREA}
        />
        <p id={`${ids}-instructions-hint`} className="text-xs text-foreground-muted">
          {errorOf(state, 'instructions') ?? t('instructionsHint')}
        </p>
      </div>
      <Checkbox
        name="active"
        value="on"
        defaultChecked={profile.active}
        label={t('active')}
        description={t('activeHint')}
      />
      <FormMessage state={state} success={tApp('saved')} />
      <Button type="submit" loading={pending || uploading}>
        {tApp('save')}
      </Button>
    </form>
  );
}
