'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

/**
 * Modal dialog, on Radix — which supplies the parts that are easy to get wrong
 * by hand: focus trapping, focus restoration on close, `aria-modal`, escape
 * and outside-click dismissal, and inert background content.
 *
 * `DialogTitle` is **required** by Radix: a dialog without an accessible name
 * is announced as an unlabelled region. Where a design has no visible title,
 * wrap one in `DialogPrimitive.Title` inside a visually-hidden span rather than
 * omitting it.
 *
 * Two placements, from the imported design. `centered` is the desktop modal;
 * `sheet` rises from the bottom edge, which is where a modal belongs on a phone
 * — within thumb reach, and dismissible by the gesture people already expect.
 * Both are the same dialog: same focus trap, same escape handling, same
 * `aria-modal`.
 */
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogPortal = DialogPrimitive.Portal;
export const DialogClose = DialogPrimitive.Close;

export function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-overlay backdrop-blur-overlay',
        'data-[state=open]:animate-fade-up motion-reduce:animate-none',
        className,
      )}
      {...props}
    />
  );
}

const dialogContentVariants = cva(
  [
    'fixed z-50 grid gap-4 overflow-y-auto',
    'border border-border bg-surface p-6 text-foreground',
    'inset-shadow-edge shadow-float',
    'data-[state=open]:animate-fade-up motion-reduce:animate-none',
  ],
  {
    variants: {
      placement: {
        centered: [
          'top-1/2 left-1/2 w-[calc(100%-3rem)] max-w-lg -translate-x-1/2 -translate-y-1/2',
          'max-h-[calc(100%-3rem)] rounded-xl',
        ],
        sheet: [
          'inset-x-0 bottom-0 max-h-[92%] w-full rounded-t-sheet rounded-b-none',
          // The grab handle is drawn rather than rendered, so it cannot end up
          // in the tab order or be announced as content.
          'before:mx-auto before:-mt-2 before:h-1 before:w-10 before:rounded-xs',
          'before:bg-border-strong before:content-[""]',
        ],
      },
    },
    defaultVariants: { placement: 'centered' },
  },
);

export interface DialogContentProps
  extends
    React.ComponentProps<typeof DialogPrimitive.Content>,
    VariantProps<typeof dialogContentVariants> {
  /** Hide the built-in close button when the dialog supplies its own. */
  showCloseButton?: boolean;
}

export function DialogContent({
  className,
  children,
  placement,
  showCloseButton = true,
  ...props
}: DialogContentProps) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(dialogContentVariants({ placement }), className)}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className={cn(
              'absolute top-4 right-4 rounded-sm p-1 text-foreground-muted transition-colors',
              'hover:bg-accent hover:text-accent-foreground',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              'motion-reduce:transition-none',
            )}
          >
            <Icon name="x" className="size-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="dialog-header" className={cn('flex flex-col gap-1.5', className)} {...props} />
  );
}

export function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

export function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('type-h3', className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('type-body-sm text-foreground-muted', className)}
      {...props}
    />
  );
}
