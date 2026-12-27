'use client';

/**
 * The emailed code, one box per digit (TASK-306).
 *
 * One real `<input>` lies over boxes that only draw its value. Separate inputs
 * look the same and break everything the platform does with a code: pasting six
 * digits, a phone's "From Messages" suggestion, a password manager, a screen
 * reader that should hear one field rather than six.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { cn } from '@jeiger/ui';

export function CodeInput({
  name,
  label,
  length,
  error,
  attempt,
}: {
  readonly name: string;
  readonly label: string;
  readonly length: number;
  readonly error?: string | undefined;
  /** The last answer. A new one empties the boxes for the next try. */
  readonly attempt: unknown;
}): React.JSX.Element {
  const id = useId();
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [answered, setAnswered] = useState(attempt);
  const input = useRef<HTMLInputElement>(null);

  if (answered !== attempt) {
    setAnswered(attempt);
    setValue('');
  }

  // The last digit sends the form: there is nothing left to decide. In an effect,
  // so React has already written the digits into the field being sent.
  useEffect(() => {
    if (value.length === length) input.current?.form?.requestSubmit();
  }, [value, length]);

  const active = Math.min(value.length, length - 1);

  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      <div className="relative">
        <div aria-hidden="true" className="flex justify-between gap-2">
          {Array.from({ length }, (_, index) => (
            <span
              // The boxes never move or change number, so their place is their identity.
              key={index}
              data-slot="code-box"
              className={cn(
                'flex h-14 min-w-0 flex-1 items-center justify-center rounded-input border',
                'bg-surface-sunken type-h3 tabular-nums text-foreground inset-shadow-edge',
                'transition-[border-color,box-shadow] duration-(--dur-fast) motion-reduce:transition-none',
                error === undefined ? 'border-border' : 'border-danger',
                value[index] === undefined || error !== undefined ? '' : 'border-ring',
                focused && index === active ? 'border-ring ring-3 ring-uv-soft' : '',
              )}
            >
              {value[index] ?? ''}
            </span>
          ))}
        </div>
        <input
          ref={input}
          id={id}
          name={name}
          value={value}
          required
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : `${id}-error`}
          // Over the boxes, with its own text and caret unseen: they draw both.
          className="absolute inset-0 size-full cursor-text bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) => {
            // No `maxLength`: it would cut a pasted "123 456" before the space goes.
            setValue(event.target.value.replaceAll(/\D/gu, '').slice(0, length));
          }}
        />
      </div>
      {error === undefined ? null : (
        <span id={`${id}-error`} role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </div>
  );
}
