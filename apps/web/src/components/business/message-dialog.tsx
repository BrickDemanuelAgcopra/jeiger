'use client';

/**
 * `BIZ-5`'s **Message** — opening a `user_business` thread (`INB-1`, feature
 * map §24).
 *
 * ## The first message travels with the open, and that is not an optimisation
 *
 * §24's anti-spam heuristic decides a thread's initial lead status from the
 * body of its first message — `ConversationsController` computes it there and
 * hands it to `ConversationService`. Opening an empty thread and sending
 * separately would classify every JEIGER thread as though it arrived blank, so
 * this dialog requires the message before it will open anything.
 *
 * ## Opening twice is safe
 *
 * "Opening a `direct` conversation that already exists returns the existing
 * thread rather than a second one, and costs no allowance." So a double-tapped
 * Message button is one thread, and the dialog does not need to guard it.
 *
 * ## Where it goes afterwards
 *
 * `/messages/:conversationId`, which is a placeholder until P30 builds the
 * thread view. The redirect is still right: the person has sent something and
 * needs to land somewhere that says so, and P30 replaces the page rather than
 * the flow.
 */

import { useActionState, useEffect, useId } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@jeiger/ui';

import { openBusinessThread } from '@/actions/business.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface MessageDialogProps {
  readonly csrf: string;
  readonly businessId: string;
  readonly businessName: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function MessageDialog({
  csrf,
  businessId,
  businessName,
  open,
  onOpenChange,
}: MessageDialogProps): React.JSX.Element {
  const t = useTranslations('business.message');
  const router = useRouter();
  const bodyId = useId();
  const descriptionId = useId();

  const [result, formAction, pending] = useActionState<
    ActionResult<{ id: string }> | undefined,
    FormData
  >(openBusinessThread, undefined);

  /*
   * Navigating in an effect rather than inside the action: `redirect()` from a
   * Server Action called through `useActionState` unmounts the dialog mid-
   * transition, and React logs the abort as an error. Reacting to the result is
   * the supported shape.
   */
  useEffect(() => {
    if (result?.ok !== true) return;
    onOpenChange(false);
    router.push(`/messages/${result.data.id}`);
  }, [onOpenChange, result, router]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={descriptionId}>
        <DialogHeader>
          <DialogTitle>{t('title', { name: businessName })}</DialogTitle>
          <DialogDescription id={descriptionId}>{t('description')}</DialogDescription>
        </DialogHeader>

        <FormError result={result} />

        <form action={formAction} className="flex flex-col gap-4">
          <CsrfField token={csrf} />
          <input type="hidden" name="businessId" value={businessId} />

          <div className="flex flex-col gap-1.5">
            <label htmlFor={bodyId} className="text-sm font-medium">
              {t('bodyLabel')}
            </label>
            <textarea
              id={bodyId}
              name="body"
              required
              rows={5}
              maxLength={20_000}
              placeholder={t('placeholder')}
              className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" loading={pending}>
              {pending ? t('sending') : t('send')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
