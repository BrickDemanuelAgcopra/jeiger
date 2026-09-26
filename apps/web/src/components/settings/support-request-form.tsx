'use client';

/**
 * Ask for help (TASK-092i over TASK-092g's `POST /me/support-requests`;
 * feature map §39, §38).
 *
 * The refusal this form expects — too many requests already open, or the
 * feature switched off here — must not empty what somebody wrote, and React 19
 * resets a `<form action>` once the action settles, a refusal included (P88e).
 * So the words live in state and the form dispatches from `onSubmit` inside a
 * transition; `action` stays for a browser with no JavaScript. Success
 * redirects, so there is no success line to render here.
 */

import { startTransition, useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { fileSupportRequest } from '@/actions/support.actions';
import { CsrfField } from '@/components/forms/form-parts';

const FIELD =
  'w-full rounded-md border border-border bg-surface p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function errorFor(result: ActionResult<never> | undefined, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((entry) => entry.path === path)?.message;
}

export function SupportRequestForm({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('settings.support');
  const bodyField = useId();
  const bodyError = useId();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [result, dispatch, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    fileSupportRequest,
    undefined,
  );

  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      dispatch(data);
    });
  };

  const bodyMessage = errorFor(result, 'body');
  const refusal =
    result === undefined || result.ok
      ? undefined
      : result.code === 'flag'
        ? t('refusedFlag')
        : result.code === 'too_many_open'
          ? t('refusedTooMany')
          : result.fieldErrors.length > 0
            ? undefined
            : result.message;

  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      aria-label={t('form')}
      className="flex max-w-2xl flex-col gap-3"
    >
      <CsrfField token={csrf} />
      <Input
        label={t('subject')}
        name="subject"
        required
        minLength={3}
        maxLength={200}
        value={subject}
        onChange={(event) => setSubject(event.target.value)}
        error={errorFor(result, 'subject')}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={bodyField} className="text-sm font-medium">
          {t('body')}
        </label>
        <textarea
          id={bodyField}
          name="body"
          required
          minLength={10}
          maxLength={5000}
          rows={6}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          aria-invalid={bodyMessage === undefined ? undefined : true}
          aria-describedby={bodyMessage === undefined ? undefined : bodyError}
          className={FIELD}
        />
        {bodyMessage === undefined ? null : (
          <p id={bodyError} className="text-xs text-danger">
            {bodyMessage}
          </p>
        )}
      </div>
      {refusal === undefined ? null : (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
        >
          {refusal}
        </p>
      )}
      <div>
        <Button type="submit" loading={pending}>
          {pending ? t('sending') : t('submit')}
        </Button>
      </div>
    </form>
  );
}
