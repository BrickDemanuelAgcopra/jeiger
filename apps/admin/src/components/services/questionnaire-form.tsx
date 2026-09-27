'use client';

/**
 * A category's questionnaire editor (`SVC-1`; P95 · TASK-095).
 *
 * The questions are one JSON textarea validated by the API's own schema before
 * the API sees it, so a refusal names the path (`questions.2.options`). It
 * dispatches from `onSubmit` in a transition and holds its text in state, so a
 * refusal keeps what was typed (P88e).
 */

import { useActionState, useState, useTransition } from 'react';
import type { ServiceQuestion } from '@jeiger/contracts';
import { Button, Checkbox } from '@jeiger/ui';

import { IDLE } from '@/actions/action-result';
import { saveQuestionnaireAction } from '@/actions/services.actions';
import { FormMessage } from '@/components/form-message';

export function QuestionnaireForm({
  csrfField,
  categoryId,
  questions,
  active,
}: {
  readonly csrfField: React.ReactNode;
  readonly categoryId: string;
  readonly questions: readonly ServiceQuestion[];
  readonly active: boolean;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(saveQuestionnaireAction, IDLE);
  const [, startTransition] = useTransition();
  const [text, setText] = useState(() => JSON.stringify(questions, null, 2));
  const errors = state === undefined || state.ok ? [] : state.fieldErrors;

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="space-y-3"
    >
      {csrfField}
      <input type="hidden" name="categoryId" value={categoryId} />
      <label htmlFor="questionnaire-questions" className="block text-sm font-medium">
        Questions (JSON)
      </label>
      <textarea
        id="questionnaire-questions"
        name="questions"
        rows={16}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        aria-describedby="questionnaire-questions-hint"
        className="w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs"
      />
      <p id="questionnaire-questions-hint" className="text-xs text-foreground-muted">
        An array of questions: each has a unique <span className="font-mono">key</span>, a{' '}
        <span className="font-mono">type</span>, a <span className="font-mono">label</span> and{' '}
        <span className="font-mono">required</span>; choice types carry{' '}
        <span className="font-mono">options</span>. At most 30.
      </p>
      {errors.length === 0 ? null : (
        <ul role="alert" className="space-y-0.5 text-sm text-danger">
          {errors.map((error) => (
            <li key={`${error.path}:${error.code}`}>
              <span className="font-mono">{error.path}</span> — {error.message}
            </li>
          ))}
        </ul>
      )}
      <Checkbox
        name="active"
        label="Active"
        defaultChecked={active}
        description="An inactive questionnaire is skipped, and the category inherits its parent's."
      />
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Save questionnaire
        </Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
