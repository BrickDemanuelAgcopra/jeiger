'use client';

/**
 * Remove one saved entry (`COL-1`).
 *
 * A one-button form rather than a click handler, so it posts without script and
 * so the CSRF token travels the same way every other mutation in this app
 * carries it.
 *
 * The accessible name is the entity's, not "Remove": a list of twelve entries
 * would otherwise be twelve identical buttons, and a screen-reader user
 * choosing between them would be choosing blind (WCAG 2.4.6).
 */

import { useActionState } from 'react';
import { IconButton, Icon } from '@jeiger/ui';

import { removeCollectionItem } from '@/actions/collection.actions';
import { CsrfField } from '@/components/forms/form-parts';

export interface RemoveEntryButtonProps {
  readonly csrf: string;
  readonly collectionId: string;
  readonly itemId: string;
  /** "Remove Kōya Izakaya from this collection". */
  readonly label: string;
}

export function RemoveEntryButton({
  csrf,
  collectionId,
  itemId,
  label,
}: RemoveEntryButtonProps): React.JSX.Element {
  const [result, formAction, pending] = useActionState(removeCollectionItem, undefined);

  // The row is re-rendered away by `revalidatePath`, so there is nothing to
  // hide here on success — what is worth keeping is the failure, which would
  // otherwise be a button that appeared to do nothing.
  return (
    <form action={formAction}>
      <CsrfField token={csrf} />
      <input type="hidden" name="collectionId" value={collectionId} />
      <input type="hidden" name="itemId" value={itemId} />

      <IconButton type="submit" label={label} variant="ghost" size="sm" disabled={pending}>
        <Icon name="trash-2" />
      </IconButton>

      {result?.ok === false ? (
        <span role="alert" className="sr-only">
          {result.message}
        </span>
      ) : null}
    </form>
  );
}
