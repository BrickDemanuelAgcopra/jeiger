'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button, PersonRow } from '@jeiger/ui';
import type { ProfilePreview } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';

import {
  acceptFriend,
  blockUser,
  declineFriend,
  removeFriend,
  requestFriend,
  unblockUser,
  unfollow,
} from '@/actions/social.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

/** One row's worth of who and what may be done to them. */
export interface PersonEntry {
  readonly userId: string;
  /** A distance, a mutual count, when they followed — already localised. */
  readonly detail?: string | undefined;
  /**
   * Which buttons to draw.
   *
   * `incoming` and `outgoing` are the same pending friendship seen from the two
   * ends: `requestedBy` is the only thing that tells them apart, and it decides
   * whether somebody is offered "accept" or "cancel".
   */
  readonly kind: 'friend' | 'incoming' | 'outgoing' | 'follow' | 'blocked' | 'stranger';
  /** For a follow row, which is not always a person. */
  readonly targetType?: string | undefined;
}

export interface PeopleListProps {
  readonly entries: readonly PersonEntry[];
  readonly people: ReadonlyMap<string, ProfilePreview>;
  readonly csrf: string;
  /** Rendered when there is nobody. Already localised. */
  readonly emptyLabel: string;
  readonly listLabel: string;
}

/**
 * Friends, requests, followers, nearby and blocks — one list (`SOC-1`).
 *
 * Five pages render the same row with a different set of buttons, so the row
 * and the actions live here rather than five times. What differs is `kind`,
 * which the page derives from the endpoint it read.
 *
 * ## Every button names the person
 *
 * Twenty rows each containing a button called "Accept" gives a screen reader
 * twenty identical buttons. Every action carries `aria-label` with the name in
 * it, which is the whole reason `PersonRow` takes nodes rather than booleans.
 */
export function PeopleList({
  entries,
  people,
  csrf,
  emptyLabel,
  listLabel,
}: PeopleListProps): React.JSX.Element {
  const t = useTranslations('social');

  if (entries.length === 0) {
    return <p className="type-body-sm text-foreground-muted">{emptyLabel}</p>;
  }

  return (
    <ul aria-label={listLabel} className="flex flex-col gap-2">
      {entries.map((entry) => {
        const profile = people.get(entry.userId);
        const name = profile?.displayName ?? t('someone');

        return (
          <PersonRow
            key={`${entry.kind}:${entry.userId}`}
            name={name}
            linkComponent={Link}
            href={`/u/${entry.userId}`}
            {...(entry.detail === undefined ? {} : { detail: entry.detail })}
            actions={<Actions entry={entry} name={name} csrf={csrf} />}
          />
        );
      })}
    </ul>
  );
}

function Actions({
  entry,
  name,
  csrf,
}: {
  readonly entry: PersonEntry;
  readonly name: string;
  readonly csrf: string;
}): React.JSX.Element | null {
  const t = useTranslations('social');

  switch (entry.kind) {
    case 'incoming':
      return (
        <>
          <ActionButton
            action={acceptFriend}
            csrf={csrf}
            userId={entry.userId}
            label={t('accept')}
            ariaLabel={t('acceptFrom', { name })}
          />
          <ActionButton
            action={declineFriend}
            csrf={csrf}
            userId={entry.userId}
            label={t('decline')}
            ariaLabel={t('declineFrom', { name })}
            variant="secondary"
          />
        </>
      );

    case 'outgoing':
      return (
        <ActionButton
          action={removeFriend}
          csrf={csrf}
          userId={entry.userId}
          label={t('cancel')}
          ariaLabel={t('cancelTo', { name })}
          variant="secondary"
        />
      );

    case 'friend':
      return (
        <ActionButton
          action={removeFriend}
          csrf={csrf}
          userId={entry.userId}
          label={t('remove')}
          ariaLabel={t('removeFriend', { name })}
          variant="secondary"
        />
      );

    case 'blocked':
      return (
        <ActionButton
          action={unblockUser}
          csrf={csrf}
          userId={entry.userId}
          label={t('unblock')}
          ariaLabel={t('unblockPerson', { name })}
          variant="secondary"
        />
      );

    case 'follow':
      return (
        <FollowForm
          csrf={csrf}
          targetId={entry.userId}
          targetType={entry.targetType ?? 'user'}
          ariaLabel={t('unfollowPerson', { name })}
          label={t('unfollow')}
        />
      );

    case 'stranger':
      return (
        <>
          <ActionButton
            action={requestFriend}
            csrf={csrf}
            userId={entry.userId}
            label={t('addFriend')}
            ariaLabel={t('addFriendTo', { name })}
          />
          <ActionButton
            action={blockUser}
            csrf={csrf}
            userId={entry.userId}
            label={t('block')}
            ariaLabel={t('blockPerson', { name })}
            variant="ghost"
          />
        </>
      );

    default:
      return null;
  }
}

/**
 * One `<form>` per action — a button that posts a user id and nothing else.
 *
 * Generic in the action's success type rather than taking `ActionResult<unknown>`:
 * a Server Action's `previous` parameter is contravariant, so an action
 * returning `ActionResult<{removed: true}>` is *not* assignable to one declared
 * over `unknown`. Inferring `T` per call site is what lets seven differently
 * shaped actions share this button, and the button renders none of the data
 * anyway — only whether the call failed.
 */
function ActionButton<T>({
  action,
  csrf,
  userId,
  label,
  ariaLabel,
  variant = 'primary',
}: {
  readonly action: (
    previous: ActionResult<T> | undefined,
    form: FormData,
  ) => Promise<ActionResult<T>>;
  readonly csrf: string;
  readonly userId: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly variant?: 'primary' | 'secondary' | 'ghost';
}): React.JSX.Element {
  const [result, formAction, pending] = useActionState(action, undefined);

  return (
    <form action={formAction} className="contents">
      <CsrfField token={csrf} />
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" size="sm" variant={variant} disabled={pending} aria-label={ariaLabel}>
        {label}
      </Button>
      <FormError result={result} />
    </form>
  );
}

function FollowForm({
  csrf,
  targetId,
  targetType,
  label,
  ariaLabel,
}: {
  readonly csrf: string;
  readonly targetId: string;
  readonly targetType: string;
  readonly label: string;
  readonly ariaLabel: string;
}): React.JSX.Element {
  const [result, formAction, pending] = useActionState(unfollow, undefined);

  return (
    <form action={formAction} className="contents">
      <CsrfField token={csrf} />
      <input type="hidden" name="targetId" value={targetId} />
      <input type="hidden" name="targetType" value={targetType} />
      <Button type="submit" size="sm" variant="secondary" disabled={pending} aria-label={ariaLabel}>
        {label}
      </Button>
      <FormError result={result} />
    </form>
  );
}
