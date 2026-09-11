'use client';

/**
 * `HOME-2`'s **Share** (feature map §6: "Share via link/social/DM").
 *
 * ## The links come from the server, not from `location.origin`
 *
 * `MasonryShareSchema` carries two: a universal `url` and an `appUrl` deep
 * link, "built server-side because the origins are `config` rows a white-label
 * brand overrides (`MON-4`), and a client that assembled its own would
 * hard-code one deployment's domain". So this dialog renders what it was
 * handed and builds nothing.
 *
 * ## Native share first, clipboard second, a visible link always
 *
 * `navigator.share` is the right control where it exists — it reaches the
 * user's real address book and their messaging apps, which is what "share via
 * DM" means on a phone. It is absent on most desktops and rejects with
 * `NotAllowedError` when a gesture is not close enough, so:
 *
 * 1. the sheet always shows the URL in a readable, selectable field;
 * 2. Copy is always offered, and falls back to selecting the text when the
 *    clipboard API is unavailable or refused (an insecure origin, a permission
 *    policy) — a Copy button that silently does nothing is worse than none;
 * 3. the native sheet is one more button, shown only when it exists.
 *
 * ## The share is recorded, but never before it happens
 *
 * `PDD §7` counts `share` in `product_stats`, and `HOME-6` shows it on a
 * business dashboard. The count is incremented when the person actually copies
 * or opens the sheet — not when the dialog opens — because a number that
 * counted "looked at the share dialog" would be a different metric wearing the
 * same name.
 */

import { useId, useState, useSyncExternalStore, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icon,
  Input,
} from '@jeiger/ui';

import { CSRF_FIELD } from '@/lib/csrf-field';
import { recordProductAction } from '@/actions/product.actions';
import { FeedStatus } from '@/components/feed/feed-status';

export interface ShareTarget {
  /**
   * The product whose `share` counter this increments (`PDD §7` step 4).
   *
   * Absent when the thing being shared is not a product — a listing page's
   * Share, for instance. `product_stats` has no row for a business, and posting
   * a business id to `/products/:id/actions` would be a 404 dressed up as a
   * counter.
   */
  readonly productId?: string | undefined;
  readonly name: string;
  readonly url: string;
  /** The `jeiger://` deep link. Offered to the native sheet, never shown as text. */
  readonly appUrl: string;
}

export interface ShareDialogProps {
  readonly csrf: string;
  readonly target: ShareTarget | null;
  readonly onOpenChange: (open: boolean) => void;
}

export function ShareDialog({ csrf, target, onOpenChange }: ShareDialogProps): React.JSX.Element {
  const t = useTranslations('feed.share');
  const descriptionId = useId();
  const inputId = useId();

  const [status, setStatus] = useState('');
  const [, startTransition] = useTransition();

  /*
   * Feature detection without a hydration mismatch and without a cascading
   * render.
   *
   * `navigator` does not exist on the server, so reading it during render would
   * make the two passes differ; setting it in a mount effect would render once
   * with the wrong answer and once with the right one. `useSyncExternalStore`
   * is React's own answer for exactly this: the server snapshot is `false`, the
   * client snapshot is the real capability, and the two are reconciled without
   * a second render. Nothing subscribes, because the capability does not change.
   */
  const nativeShare = useSyncExternalStore(subscribeNever, hasNativeShare, () => false);

  /*
   * Fresh dialog, fresh status — a stale "Link copied" over a different product
   * is a message about the wrong thing.
   *
   * Adjusted during render rather than in an effect, which is React's
   * documented way to reset state when a prop changes: an effect would render
   * the stale message once before clearing it.
   */
  const [lastUrl, setLastUrl] = useState(target?.url);
  if (lastUrl !== target?.url) {
    setLastUrl(target?.url);
    setStatus('');
  }

  function countShare(productId: string | undefined): void {
    if (productId === undefined) return;

    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('productId', productId);
    form.set('type', 'share');
    // Best-effort and deliberately unawaited: the share already happened, and a
    // failed counter must not turn a successful share into an error.
    startTransition(() => {
      void recordProductAction(undefined, form);
    });
  }

  async function copy(): Promise<void> {
    if (target === null) return;

    try {
      await navigator.clipboard.writeText(target.url);
      setStatus(t('copied'));
      countShare(target.productId);
    } catch {
      // An insecure origin, a permission policy, or a browser that refuses
      // without a closer gesture. Selecting the text is something the person
      // can act on; a silent failure is not.
      const field = document.getElementById(inputId);
      if (field instanceof HTMLInputElement) field.select();
      setStatus(t('copyFailed'));
    }
  }

  async function shareNatively(): Promise<void> {
    if (target === null) return;

    try {
      await navigator.share({ title: target.name, url: target.url });
      countShare(target.productId);
      onOpenChange(false);
    } catch {
      // `AbortError` is somebody closing the sheet, which is not a failure and
      // must not be reported as one. The two are indistinguishable without
      // inspecting the error name, and neither warrants a message.
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent placement="sheet" aria-describedby={descriptionId} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription id={descriptionId}>
            {t('description', { name: target?.name ?? '' })}
          </DialogDescription>
        </DialogHeader>

        <Input
          id={inputId}
          label={t('linkLabel')}
          readOnly
          value={target?.url ?? ''}
          onFocus={(event) => event.currentTarget.select()}
        />

        <FeedStatus message={status} />

        <DialogFooter>
          {nativeShare ? (
            <Button type="button" variant="secondary" onClick={() => void shareNatively()}>
              <Icon name="share" className="size-4" />
              {t('native')}
            </Button>
          ) : null}
          <Button type="button" onClick={() => void copy()}>
            <Icon name="copy" className="size-4" />
            {t('copy')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Whether this browser has a share sheet. See {@link ShareDialog}. */
function hasNativeShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

/** The capability never changes, so there is nothing to subscribe to. */
function subscribeNever(): () => void {
  return () => undefined;
}
