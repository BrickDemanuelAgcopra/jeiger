'use client';

/**
 * Delete a saved segment (P100k · TASK-100k). Not behind `broadcast_segments`
 * — the API lets a segment be deleted with the flag off, as a broadcast's
 * history outlives its switch — and a confirmation is required first.
 * Campaigns already sent to it keep their frozen rules (ADR-140 §3).
 */

import { useTranslations } from 'next-intl';
import { Checkbox } from '@jeiger/ui';

import { deleteSegmentAction } from '@/actions/segment.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { SUBJECT_ID_FIELD, type ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import { SEGMENT_FIELDS } from '@/lib/segment-form';

export function SegmentDeleteForm({
  subject,
  segmentId,
  csrfField,
}: {
  readonly subject: ConsoleBroadcastSubject;
  readonly segmentId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('segments.delete');
  return (
    <ActionForm
      action={deleteSegmentAction}
      csrfField={csrfField}
      hidden={{
        [SUBJECT_ID_FIELD[subject.type]]: subject.id,
        [SEGMENT_FIELDS.segmentId]: segmentId,
      }}
      label={t('label')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('hint')}</p>
      <Checkbox
        name={SEGMENT_FIELDS.confirm}
        label={t('confirm')}
        data-testid="segment-delete-confirm"
      />
      <Submit variant="danger" data-testid="segment-delete">
        {t('delete')}
      </Submit>
    </ActionForm>
  );
}
