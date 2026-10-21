'use client';

/**
 * Creating a collection (`COL-1`, feature map §18).
 *
 * Three fields and a submit, behind a disclosure so the list of existing
 * collections is what the page leads with. The disclosure is a real
 * `aria-expanded` button rather than a `<details>`, because the form inside
 * needs to be re-rendered by `useActionState` and a native `<details>` would
 * collapse on every navigation the action triggers.
 *
 * `private` is the default, and deliberately: a collection somebody has not
 * decided to share yet is not public. Feature map §18 lists "public/private"
 * as a choice and the safe end of a privacy choice is where it starts.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, Input, Select } from '@jeiger/ui';
import { COLLECTION_VISIBILITIES } from '@jeiger/contracts';

import { createCollection } from '@/actions/collection.actions';
import { CsrfField, errorFor, FormError } from '@/components/forms/form-parts';
import { glassPanel } from '@/lib/glass';

export interface CreateCollectionFormProps {
  readonly csrf: string;
}

export function CreateCollectionForm({ csrf }: CreateCollectionFormProps): React.JSX.Element {
  const t = useTranslations('collections.create');
  const [open, setOpen] = useState(false);

  /*
   * The collapse happens in the action, not in an effect on its result.
   *
   * An effect would be a second render triggered by the first — the cascade
   * `set-state-in-effect` is about — and it is unnecessary here because the
   * thing that caused the change is an event this component already owns.
   * `revalidatePath` re-renders the list above with the new collection in it,
   * so leaving the form open would show an empty duplicate of something now
   * visible.
   */
  const [result, formAction, pending] = useActionState(
    async (previous: Awaited<ReturnType<typeof createCollection>> | undefined, form: FormData) => {
      const outcome = await createCollection(previous, form);
      if (outcome.ok) setOpen(false);
      return outcome;
    },
    undefined,
  );

  if (!open) {
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="self-start"
        aria-expanded={false}
        onClick={() => setOpen(true)}
      >
        <Icon name="plus" className="size-4" />
        {t('open')}
      </Button>
    );
  }

  return (
    <form action={formAction} className={glassPanel('flex max-w-md flex-col gap-3 p-4')}>
      <CsrfField token={csrf} />

      <FormError result={result} />

      <Input label={t('nameLabel')} name="name" required error={errorFor(result, 'name')} />
      <Input label={t('descriptionLabel')} name="description" />
      <Select
        label={t('visibilityLabel')}
        name="visibility"
        // Private by default. See the header.
        defaultValue="private"
        options={COLLECTION_VISIBILITIES.map((value) => ({
          value,
          label: t(`visibility.${value}`),
        }))}
      />

      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={pending}>
          {t('submit')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
