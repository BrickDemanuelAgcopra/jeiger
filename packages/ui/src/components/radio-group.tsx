'use client';

import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export interface RadioOption<TValue extends string = string> {
  value: TValue;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<TValue extends string = string> extends Omit<
  ComponentProps<typeof RadioGroupPrimitive.Root>,
  'children' | 'onValueChange'
> {
  options: readonly RadioOption<TValue>[];
  onValueChange?: (value: TValue) => void;
  /** `stack` reads as a list of choices; `row` as a segmented set of cards. */
  layout?: 'stack' | 'row';
}

/**
 * A radio group rendered as selectable option cards.
 *
 * This is how a cost-share scheme is chosen (PDD §8.3, feature map §12), where
 * each option needs an icon and a line of explanation — a bare radio list
 * cannot carry "Winner free, loser pays".
 *
 * Radix provides roving tabindex and arrow-key navigation, so the group is one
 * tab stop and the arrows move between options. The imported design puts
 * `role="radio"` and `tabIndex={0}` on every option, which makes a five-option
 * group five tab stops and leaves the arrows dead.
 *
 * The card is the label, so the whole card is the click target rather than just
 * the 18px dot.
 */
export function RadioGroup<TValue extends string = string>({
  className,
  options,
  layout = 'stack',
  onValueChange,
  ...props
}: RadioGroupProps<TValue>) {
  const groupId = useId();

  return (
    <RadioGroupPrimitive.Root
      data-slot="radio-group"
      onValueChange={onValueChange as ((value: string) => void) | undefined}
      className={cn('gap-2', layout === 'row' ? 'flex flex-wrap' : 'grid', className)}
      {...props}
    >
      {options.map((option) => {
        const itemId = `${groupId}-${option.value}`;
        const descriptionId = `${itemId}-description`;
        return (
          <label
            key={option.value}
            htmlFor={itemId}
            className={cn(
              'group flex cursor-pointer items-center gap-3 rounded-md border p-3.5',
              'border-border bg-surface-muted',
              'transition-[background-color,border-color] duration-(--dur-fast)',
              'has-[button[data-state=checked]]:border-brand has-[button[data-state=checked]]:bg-brand-soft',
              'has-[button:disabled]:cursor-not-allowed has-[button:disabled]:opacity-(--opacity-disabled)',
              'motion-reduce:transition-none',
              layout === 'row' && 'min-w-40 flex-1',
            )}
          >
            <RadioGroupPrimitive.Item
              id={itemId}
              value={option.value}
              disabled={option.disabled}
              aria-describedby={option.description ? descriptionId : undefined}
              className={cn(
                'grid size-4.5 shrink-0 place-items-center rounded-full border-2',
                // Transparent, not a filled well: on a light card a filled
                // circle reads as *selected*, which is the one thing an
                // unchecked radio must never look like.
                'border-border-strong bg-transparent',
                'data-[state=checked]:border-brand',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
              )}
            >
              <RadioGroupPrimitive.Indicator className="size-2 rounded-full bg-brand" />
            </RadioGroupPrimitive.Item>

            {option.icon ? (
              <span
                aria-hidden="true"
                className="flex text-foreground-muted group-has-[button[data-state=checked]]:text-brand"
              >
                {option.icon}
              </span>
            ) : null}

            <span className="grid min-w-0 gap-0.5">
              <span className="type-body-sm font-semibold text-foreground">{option.label}</span>
              {option.description ? (
                <span id={descriptionId} className="type-caption text-foreground-subtle">
                  {option.description}
                </span>
              ) : null}
            </span>
          </label>
        );
      })}
    </RadioGroupPrimitive.Root>
  );
}
