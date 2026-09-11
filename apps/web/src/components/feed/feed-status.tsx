'use client';

/**
 * The status line every card action reports through.
 *
 * ## Why this exists instead of `notify()` from `@jeiger/ui`
 *
 * The design system exports a toast built on `sonner`, and `apps/web` cannot
 * use it. P28 found out why: sonner injects a stylesheet at runtime and probes
 * for CSP support with `Function('')`, which produces two violations on every
 * page that loads it — and "CSP report-only clean on all pages" is an
 * acceptance criterion this app already holds. The package was fixed so sonner
 * no longer reaches an initial chunk *unused*; using it deliberately would
 * bring both violations back.
 *
 * So feedback on this surface is a plain `aria-live` region. That is not a
 * downgrade for the thing it has to do: "Added to your Wishlist" needs to reach
 * a screen reader, and a polite live region is the mechanism for that with or
 * without a toast around it.
 *
 * ## A live region that persists, and `<output>` rather than `role="status"`
 *
 * A live region has to be **in the document before the text changes** — one
 * mounted at the same moment as its message is frequently not announced at all.
 * So this renders an empty region and swaps its text, which is the difference
 * between a message that is read and one that is merely correct.
 *
 * `<output>` carries `role="status"` implicitly, which is what `FormSuccess`
 * already uses and what the a11y rule set requires: `prefer-tag-over-role`
 * rejects `role="status"` wherever the element exists. An error is a `<p
 * role="alert">` instead, because there is no element whose implicit role is
 * `alert`.
 */

import { cn } from '@jeiger/ui';

export interface FeedStatusProps {
  /** The current message, or an empty string for "nothing to say". */
  readonly message: string;
  /** An error is assertive: it interrupts, because it usually means "try again". */
  readonly tone?: 'info' | 'error';
  readonly className?: string;
}

export function FeedStatus({
  message,
  tone = 'info',
  className,
}: FeedStatusProps): React.JSX.Element {
  /*
   * `<output>` is polite, `role="alert"` is assertive. Both are announced
   * without moving focus, which is what a background action needs — moving
   * focus to a confirmation is how somebody loses their place in an infinite
   * feed.
   *
   * `sr-only` when empty rather than unmounted, so the region exists before its
   * first message and an appearing message does not push the grid down a line.
   */
  const shared = cn(
    'block text-sm',
    tone === 'error' ? 'text-danger' : 'text-foreground-muted',
    message.length === 0 && 'sr-only',
    className,
  );

  return tone === 'error' ? (
    <p role="alert" className={shared}>
      {message}
    </p>
  ) : (
    <output className={shared}>{message}</output>
  );
}
