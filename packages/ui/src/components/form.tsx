'use client';

import * as LabelPrimitive from '@radix-ui/react-label';
import { Slot } from '@radix-ui/react-slot';
import { createContext, useContext, useId, useMemo, type ComponentProps } from 'react';
import {
  Controller,
  FormProvider,
  useFormContext,
  useFormState,
  type ControllerProps,
  type FieldPath,
  type FieldValues,
} from 'react-hook-form';
import { cn } from '../lib/cn.js';

/**
 * Accessible form primitives over `react-hook-form`.
 *
 * The point of `FormField` → `FormItem` → `FormControl` is that the wiring a
 * screen reader needs is generated rather than remembered: every control gets
 * an `id`, its `<label>` gets a matching `htmlFor`, its description and error
 * are joined into `aria-describedby`, and a failed field is marked
 * `aria-invalid` (WCAG 1.3.1, 3.3.1, 3.3.2). Doing this by hand is where forms
 * usually lose their accessibility.
 *
 * Validation itself belongs to the schema in `@jeiger/contracts`, applied here
 * through a resolver — the same schema the server validates with, so the client
 * cannot accept what the API will reject.
 */
export const Form = FormProvider;

interface FormFieldContextValue<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
> {
  name: TName;
}

const FormFieldContext = createContext<FormFieldContextValue | null>(null);
const FormItemContext = createContext<{ id: string } | null>(null);

export function FormField<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
>(props: ControllerProps<TFieldValues, TName>) {
  // Memoised so that re-rendering the field does not invalidate every
  // consumer of the context on each keystroke.
  const context = useMemo(() => ({ name: props.name }), [props.name]);
  return (
    <FormFieldContext.Provider value={context}>
      <Controller {...props} />
    </FormFieldContext.Provider>
  );
}

/**
 * The ids and error state for the field the caller is inside.
 *
 * Throws rather than degrading when used outside a `FormField`/`FormItem`: a
 * silently unlabelled control is an accessibility defect that no test would
 * catch, so it fails loudly at development time instead.
 */
export function useFormField() {
  const fieldContext = useContext(FormFieldContext);
  const itemContext = useContext(FormItemContext);
  const { getFieldState } = useFormContext();
  // The hooks run before the guards below because hook order must not depend
  // on a condition; `useFormState` accepts an absent name.
  const formState = useFormState({ name: fieldContext?.name });

  if (fieldContext === null) throw new Error('useFormField must be used within a <FormField>');
  if (itemContext === null) throw new Error('useFormField must be used within a <FormItem>');

  const fieldState = getFieldState(fieldContext.name, formState);
  const { id } = itemContext;

  return {
    id,
    name: fieldContext.name,
    formItemId: `${id}-form-item`,
    formDescriptionId: `${id}-form-item-description`,
    formMessageId: `${id}-form-item-message`,
    ...fieldState,
  };
}

export function FormItem({ className, ...props }: ComponentProps<'div'>) {
  const id = useId();
  const context = useMemo(() => ({ id }), [id]);
  return (
    <FormItemContext.Provider value={context}>
      <div data-slot="form-item" className={cn('grid gap-2', className)} {...props} />
    </FormItemContext.Provider>
  );
}

export function FormLabel({ className, ...props }: ComponentProps<typeof LabelPrimitive.Root>) {
  const { error, formItemId } = useFormField();
  return (
    <LabelPrimitive.Root
      data-slot="form-label"
      data-error={error ? true : undefined}
      htmlFor={formItemId}
      className={cn(
        'text-sm leading-none font-medium select-none',
        'peer-disabled:cursor-not-allowed peer-disabled:opacity-70',
        error ? 'text-danger' : undefined,
        className,
      )}
      {...props}
    />
  );
}

/**
 * Wraps the actual input and applies the generated a11y attributes to it.
 *
 * `aria-describedby` names the description always and the message only when
 * there is one, so a screen reader never points at an empty node.
 */
export function FormControl(props: ComponentProps<typeof Slot>) {
  const { error, formItemId, formDescriptionId, formMessageId } = useFormField();
  return (
    <Slot
      data-slot="form-control"
      id={formItemId}
      aria-describedby={error ? `${formDescriptionId} ${formMessageId}` : formDescriptionId}
      aria-invalid={error ? true : undefined}
      {...props}
    />
  );
}

export function FormDescription({ className, ...props }: ComponentProps<'p'>) {
  const { formDescriptionId } = useFormField();
  return (
    <p
      data-slot="form-description"
      id={formDescriptionId}
      className={cn('text-sm text-foreground-muted', className)}
      {...props}
    />
  );
}

/**
 * The field's error text.
 *
 * `role="alert"` so the message is announced when validation fails after
 * submit, which is the moment the user needs it (WCAG 3.3.1). Renders nothing
 * when there is neither an error nor children.
 */
export function FormMessage({ className, children, ...props }: ComponentProps<'p'>) {
  const { error, formMessageId } = useFormField();
  const body = error?.message ?? children;

  if (body === undefined || body === null || body === '') return null;

  return (
    <p
      data-slot="form-message"
      id={formMessageId}
      role="alert"
      className={cn('text-sm font-medium text-danger', className)}
      {...props}
    >
      {body}
    </p>
  );
}
