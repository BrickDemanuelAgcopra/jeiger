'use client';

/**
 * The dashboard language control.
 *
 * A form that submits on change, with a submit button for anyone whose
 * JavaScript has not loaded — the `onChange` is the convenience and the button
 * is the guarantee. A `<select>` that only worked with JavaScript would be a
 * language switcher unusable from exactly the connection that most needs one.
 *
 * The label is visible here, unlike in the location switcher: this control sits
 * on the settings screen where it is one row among several, and a bare select
 * in a list of labelled settings reads as a mistake.
 */

import { useActionState, useId, useRef } from 'react';

import { setLocaleAction } from '@/actions/settings.actions';
import { FormMessage } from '@/components/form-message';
import { IDLE } from '@/actions/action-result';
import { LOCALES } from '@/i18n/locales';

/** What each catalogue calls itself, in itself. Never translated. */
const ENDONYMS: Readonly<Record<string, string>> = {
  en: 'English',
  es: 'Español',
};

export function LanguageSwitcher({
  current,
  csrf,
  label,
  hint,
  submitLabel,
  savedLabel,
}: {
  readonly current: string;
  readonly csrf: React.ReactNode;
  readonly label: string;
  readonly hint: string;
  readonly submitLabel: string;
  readonly savedLabel: string;
}): React.JSX.Element {
  const [state, action, pending] = useActionState(setLocaleAction, IDLE);
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <form ref={formRef} action={action} className="flex flex-col gap-2">
      {csrf}
      <label htmlFor={id} className="type-label">
        {label}
      </label>
      <p className="text-sm text-foreground-muted">{hint}</p>
      <div className="flex items-center gap-2">
        <select
          id={id}
          name="locale"
          defaultValue={current}
          onChange={() => formRef.current?.requestSubmit()}
          className="rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-foreground"
        >
          {LOCALES.map((locale) => (
            <option key={locale} value={locale}>
              {ENDONYMS[locale] ?? locale}
            </option>
          ))}
        </select>
        {/*
         * `noscript`-friendly rather than hidden: the button is what makes the
         * control work without JavaScript, and hiding it with CSS would leave
         * it announced to a screen reader that then cannot see why it is there.
         */}
        <button
          type="submit"
          disabled={pending}
          className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground-muted hover:bg-surface-muted"
        >
          {submitLabel}
        </button>
      </div>
      <FormMessage state={state} success={savedLabel} />
    </form>
  );
}
