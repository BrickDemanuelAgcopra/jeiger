'use client';

/**
 * "Who is the date with?" — the product card's *Create Event ▸ Date Event*
 * (PRD §7.1 steps 1–2, PRD §12 q450, TASK-094j).
 *
 * §7.1 starts on the card and adds the invitee, and with
 * `date_event.require_match` on (the default) an invitee added by address is
 * refused — nothing links an address to an account (q247). So when the viewer
 * has active matches the card asks which one the date is with, and the draft
 * is opened with the product **and** the match, the pairing P69's
 * `POST /events/drafts` already accepts. *Someone else* keeps the old path (a
 * draft with the product only); whether that invitee is allowed stays the
 * API's answer, asked when they are added.
 *
 * Each choice is a button: a single decision that navigates, with nothing to
 * fill in, so a radio group and a submit would be two steps for one.
 */

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@jeiger/ui';

import type { DateInvitee } from '@/actions/product.actions';

export interface DateInviteeChoice {
  readonly productId: string;
  readonly productName: string;
  readonly invitees: readonly DateInvitee[];
}

export interface DateInviteeDialogProps {
  /** The card and the matches to offer, or `null` when the dialog is closed. */
  readonly choice: DateInviteeChoice | null;
  readonly pending: boolean;
  /** A match id, or `undefined` for *Someone else*. */
  readonly onChoose: (productId: string, matchId: string | undefined) => void;
  readonly onOpenChange: (open: boolean) => void;
}

export function DateInviteeDialog({
  choice,
  pending,
  onChoose,
  onOpenChange,
}: DateInviteeDialogProps): React.JSX.Element {
  const t = useTranslations('feed.dateInvitee');
  const descriptionId = useId();

  return (
    <Dialog open={choice !== null} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={descriptionId}>
        <DialogHeader>
          <DialogTitle>{t('title', { name: choice?.productName ?? '' })}</DialogTitle>
          <DialogDescription id={descriptionId}>{t('description')}</DialogDescription>
        </DialogHeader>

        <ul className="flex flex-col gap-2" aria-label={t('listLabel')}>
          {(choice?.invitees ?? []).map((invitee) => (
            <li key={invitee.matchId}>
              <Button
                type="button"
                variant="secondary"
                className="w-full justify-start"
                disabled={pending}
                onClick={() => {
                  if (choice !== null) onChoose(choice.productId, invitee.matchId);
                }}
              >
                {invitee.name === null
                  ? t('withUnnamedMatch')
                  : t('withMatch', { name: invitee.name })}
              </Button>
            </li>
          ))}
        </ul>

        <div className="flex flex-col gap-1">
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              if (choice !== null) onChoose(choice.productId, undefined);
            }}
          >
            {t('someoneElse')}
          </Button>
          <p className="text-xs text-foreground-muted">{t('someoneElseHint')}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
