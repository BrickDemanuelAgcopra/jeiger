import * as AvatarPrimitive from '@radix-ui/react-avatar';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';

const avatarVariants = cva('relative inline-block shrink-0', {
  variants: {
    size: { xs: 'size-6', sm: 'size-8', md: 'size-10', lg: 'size-14', xl: 'size-20' },
  },
  defaultVariants: { size: 'md' },
});

const imageVariants = cva(
  [
    'grid size-full place-items-center overflow-hidden rounded-full',
    'bg-linear-135 from-surface-sunken to-surface-muted text-bone',
    'font-display font-semibold tracking-tight',
  ],
  {
    variants: {
      size: { xs: 'text-2xs', sm: 'text-xs', md: 'text-sm', lg: 'text-lg', xl: 'text-2xl' },
      verified: {
        // A UV ring, offset by the page colour so it reads as a ring rather
        // than a thick border on any surface.
        true: 'ring-2 ring-uv ring-offset-2 ring-offset-canvas',
        false: 'inset-shadow-edge',
      },
    },
    defaultVariants: { size: 'md', verified: false },
  },
);

const presenceVariants = cva(
  'absolute right-0 bottom-0 rounded-full border-2 border-canvas bg-success',
  {
    variants: {
      size: { xs: 'size-2', sm: 'size-2.5', md: 'size-3', lg: 'size-3.5', xl: 'size-5' },
    },
    defaultVariants: { size: 'md' },
  },
);

/** "Ava Reyes" → "AR". Single-word names give one letter, not a truncation. */
function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .map((part) => part[0])
    .filter((letter): letter is string => Boolean(letter))
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

export interface AvatarProps
  extends Omit<React.ComponentProps<'span'>, 'children'>, VariantProps<typeof avatarVariants> {
  src?: string;
  /** Required: it is both the alt text and the initials fallback. */
  name: string;
  /** Identity-verified (feature map §30) — a UV ring, not a badge overlay. */
  verified?: boolean;
  online?: boolean;
}

/**
 * A user avatar with an initials fallback.
 *
 * Radix handles the part that is easy to get wrong: it renders the fallback
 * until the image has actually loaded, so a slow or broken URL shows initials
 * rather than a blank circle or a flash of alt text.
 *
 * The verified ring and the presence dot are visual only, so both are also
 * stated in visually-hidden text: a ring colour conveys nothing to a screen
 * reader (WCAG 1.4.1). That text lives in a `<span class="sr-only">` rather
 * than in an `aria-label` on a `role="img"` wrapper, because an avatar next to
 * the name it belongs to should read as "Ava Reyes, verified" once — not as an
 * image whose label repeats the name beside it.
 */
export function Avatar({ className, size, src, name, verified, online, ...props }: AvatarProps) {
  const description = [name, verified && 'verified', online && 'online'].filter(Boolean).join(', ');

  return (
    <span data-slot="avatar" className={cn(avatarVariants({ size }), className)} {...props}>
      <AvatarPrimitive.Root
        aria-hidden="true"
        className={imageVariants({ size, verified: verified ?? false })}
      >
        {src ? <AvatarPrimitive.Image src={src} alt="" className="size-full object-cover" /> : null}
        <AvatarPrimitive.Fallback delayMs={src ? 300 : 0}>
          {initialsOf(name)}
        </AvatarPrimitive.Fallback>
      </AvatarPrimitive.Root>
      {online ? <span aria-hidden="true" className={presenceVariants({ size })} /> : null}
      <span className="sr-only">{description}</span>
    </span>
  );
}
