'use client';

/**
 * Inbox automation forms (TASK-332 · `INB-2`).
 *
 * One form for the three automatic messages, saved together because the API
 * takes them as one document; and one small form per saved reply. The away
 * message's "back at" is a local date and time the browser turns into an
 * instant before it is posted, so no server guesses the business's zone.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { InboxAutomationRules, InboxAutomationWrite, SavedReply } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  addSavedReplyAction,
  editSavedReplyAction,
  removeSavedReplyAction,
  saveInboxAutomationAction,
} from '@/actions/inbox.actions';
import { FormMessage } from '@/components/form-message';
import { localInputValue } from '@/lib/inbox-automation-form';

type Done = ActionResult<{ done: true }> | undefined;

const AREA = 'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm';

function isoOf(local: string): string {
  if (local.length === 0) return '';
  const at = new Date(local);
  return Number.isNaN(at.getTime()) ? '' : at.toISOString();
}

export function AutomationForm({
  businessId,
  rules,
  settings,
  csrfField,
}: {
  readonly businessId: string;
  readonly rules: InboxAutomationRules;
  readonly settings: InboxAutomationWrite;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('inboxAutomation');
  const [state, action, pending] = useActionState<Done, FormData>(saveInboxAutomationAction, IDLE);
  const [until, setUntil] = useState(() =>
    localInputValue(settings.away.until, new Date().getTimezoneOffset()),
  );
  const rows = Array.from({ length: rules.followUpsMax }, (_, index) => settings.followUps[index]);

  return (
    <form action={action} className="space-y-6" data-testid="inbox-automation-form">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="rules" value={JSON.stringify(rules)} />
      <input type="hidden" name="awayUntil" value={isoOf(until)} />

      <fieldset className="space-y-2">
        <legend className="type-label">{t('instant.title')}</legend>
        <p className="text-sm text-foreground-muted">{t('instant.hint')}</p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="instantEnabled"
            defaultChecked={settings.instantReply.enabled}
          />
          {t('on')}
        </label>
        <textarea
          name="instantBody"
          rows={3}
          maxLength={rules.bodyMax}
          defaultValue={settings.instantReply.body}
          aria-label={t('instant.title')}
          className={AREA}
        />
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="type-label">{t('away.title')}</legend>
        <p className="text-sm text-foreground-muted">{t('away.hint')}</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="awayEnabled" defaultChecked={settings.away.enabled} />
          {t('on')}
        </label>
        <textarea
          name="awayBody"
          rows={3}
          maxLength={rules.bodyMax}
          defaultValue={settings.away.body}
          aria-label={t('away.title')}
          className={AREA}
        />
        <Input
          type="datetime-local"
          label={t('away.until')}
          value={until}
          onChange={(event) => setUntil(event.target.value)}
        />
      </fieldset>

      {rules.followUpsMax === 0 ? null : (
        <fieldset className="space-y-3">
          <legend className="type-label">{t('followUps.title')}</legend>
          <p className="text-sm text-foreground-muted">
            {t('followUps.hint', { min: rules.followUpMinHours, max: rules.followUpMaxHours })}
          </p>
          {rows.map((row, index) => (
            // The rows are fixed positions in a sequence, so the position is the key.
            // eslint-disable-next-line react/no-array-index-key
            <div key={index} className="grid gap-2 sm:grid-cols-[10rem_1fr]">
              <Input
                name="followUpHours"
                type="number"
                min={rules.followUpMinHours}
                max={rules.followUpMaxHours}
                label={t('followUps.hours', { n: index + 1 })}
                defaultValue={row === undefined ? '' : String(row.afterHours)}
              />
              <textarea
                name="followUpBody"
                rows={2}
                maxLength={rules.bodyMax}
                defaultValue={row?.body ?? ''}
                aria-label={t('followUps.body', { n: index + 1 })}
                className={AREA}
              />
            </div>
          ))}
        </fieldset>
      )}

      <p className="text-sm text-foreground-muted">{t('disclosure')}</p>
      {state !== undefined && !state.ok && state.fieldErrors !== undefined ? (
        <ul className="list-disc pl-5 text-sm text-danger">
          {state.fieldErrors.slice(1).map((error) => (
            <li key={`${error.path}:${error.code}`}>{error.message}</li>
          ))}
        </ul>
      ) : null}
      <FormMessage state={state} success={t('saved')} />
      <Button type="submit" loading={pending}>
        {t('save')}
      </Button>
    </form>
  );
}

function ReplyFields({
  reply,
  bodyMax,
}: {
  readonly reply?: SavedReply;
  readonly bodyMax: number;
}): React.JSX.Element {
  const t = useTranslations('inboxAutomation');
  return (
    <>
      <Input
        name="title"
        label={t('replies.name')}
        maxLength={80}
        defaultValue={reply?.title ?? ''}
      />
      <textarea
        name="replyBody"
        rows={3}
        maxLength={bodyMax}
        defaultValue={reply?.body ?? ''}
        aria-label={t('replies.words')}
        className={AREA}
      />
    </>
  );
}

export function SavedReplyEditor({
  businessId,
  reply,
  bodyMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly reply: SavedReply;
  readonly bodyMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('inboxAutomation');
  const [saved, save, saving] = useActionState<Done, FormData>(editSavedReplyAction, IDLE);
  const [removed, remove, removing] = useActionState<Done, FormData>(removeSavedReplyAction, IDLE);
  return (
    <li className="space-y-2 py-3" data-testid="saved-reply">
      <form action={save} className="space-y-2">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="replyId" value={reply.id} />
        <ReplyFields reply={reply} bodyMax={bodyMax} />
        <FormMessage state={saved} success={t('saved')} />
        <Button type="submit" variant="secondary" loading={saving}>
          {t('save')}
        </Button>
      </form>
      <form action={remove}>
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="replyId" value={reply.id} />
        <FormMessage state={removed} />
        <Button type="submit" variant="ghost" loading={removing}>
          {t('replies.remove')}
        </Button>
      </form>
    </li>
  );
}

export function SavedReplyAdder({
  businessId,
  bodyMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly bodyMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('inboxAutomation');
  const [state, action, pending] = useActionState<Done, FormData>(addSavedReplyAction, IDLE);
  return (
    // Keyed by the outcome so a saved reply leaves empty boxes for the next one.
    <form action={action} className="space-y-2" data-testid="saved-reply-add">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <ReplyFields bodyMax={bodyMax} />
      <FormMessage state={state} success={t('saved')} />
      <Button type="submit" loading={pending}>
        {t('replies.add')}
      </Button>
    </form>
  );
}
