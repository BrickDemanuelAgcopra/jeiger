'use client';

import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cva, type VariantProps } from 'class-variance-authority';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';

const trackVariants = cva(
  [
    'relative inline-flex shrink-0 items-center rounded-pill border',
    'transition-colors duration-(--dur-base) ease-out',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    'disabled:cursor-not-allowed disabled:opacity-(--opacity-disabled)',
    'data-[state=unchecked]:border-border-strong data-[state=unchecked]:bg-surface-sunken',
    'data-[state=unchecked]:inset-shadow-edge data-[state=checked]:border-transparent',
    'motion-reduce:transition-none',
  ],
  {
    variants: {
      size: { sm: 'h-5.5 w-9', md: 'h-7 w-12' },
      tone: {
        ember: 'data-[state=checked]:bg-brand data-[state=checked]:shadow-glow-ember',
        // Date Mode is the UV surface throughout the product (feature map §15).
        uv: 'data-[state=checked]:bg-uv data-[state=checked]:shadow-glow-uv',
      },
    },
    defaultVariants: { size: 'md', tone: 'ember' },
  },
);

const thumbVariants = cva(
  [
    'pointer-events-none block rounded-full bg-bone shadow-sm',
    'transition-transform duration-(--dur-base) ease-spring',
    'motion-reduce:transition-none',
  ],
  {
    variants: {
      size: {
        sm: 'size-4 translate-x-0.5 data-[state=checked]:translate-x-4',
        md: 'size-5.5 translate-x-0.5 data-[state=checked]:translate-x-6',
      },
    },
    defaultVariants: { size: 'md' },
  },
);

export interface SwitchProps
  extends
    Omit<ComponentProps<typeof SwitchPrimitive.Root>, 'children'>,
    VariantProps<typeof trackVariants> {
  label?: ReactNode;
  containerClassName?: string;
}

/**
 * A toggle switch — Date Mode in the consumer header, feature toggles in the
 * dashboard.
 *
 * Radix gives it `role="switch"` on a real `<button>`, Space and Enter, and a
 * hidden input so the value posts with a form. The imported design puts the
 * role on a `<span tabIndex={0}>` with a hand-written keydown handler, which
 * neither submits nor participates in form reset.
 */
export function Switch({
  className,
  containerClassName,
  size,
  tone,
  label,
  id,
  ...props
}: SwitchProps) {
  const generatedId = useId();
  const switchId = id ?? generatedId;

  const control = (
    <SwitchPrimitive.Root
      id={switchId}
      data-slot="switch"
      className={cn(trackVariants({ size, tone }), className)}
      {...props}
    >
      <SwitchPrimitive.Thumb className={thumbVariants({ size })} />
    </SwitchPrimitive.Root>
  );

  if (!label) return control;

  return (
    <div
      data-slot="switch-field"
      className={cn('inline-flex items-center gap-2.5', containerClassName)}
    >
      {control}
      <label
        htmlFor={switchId}
        className="type-body-sm cursor-pointer font-medium whitespace-nowrap"
      >
        {label}
      </label>
    </div>
  );
}
