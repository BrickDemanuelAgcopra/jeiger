import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Compose Tailwind class names.
 *
 * `clsx` resolves the conditional forms (arrays, objects, falsy values) and
 * `twMerge` resolves *conflicts*: without it, `cn('p-2', 'p-4')` emits both and
 * the winner depends on stylesheet order rather than on call order. Every
 * component here takes a `className` prop that must be able to override the
 * component's own defaults, which only works if the later class wins.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export type { ClassValue };
