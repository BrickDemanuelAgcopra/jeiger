'use client';

/**
 * `/events/new`'s first step (P52 · `EVT-1`, `EVT-3`, `HOME-4`, `BIZ-5`): the
 * kind and a title, which is enough for `POST /events` to create a draft and
 * — from a product card — convert the draft the card made. The rest of the form
 * needs an event to hang off (the scheme list is per event), so it opens on
 * `/events/:id/edit` once this succeeds.
 *
 * Only the kinds `can()` allows are offered; a kind the viewer could upgrade
 * into is shown as a note rather than as a choice that would be refused.
 */

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, Input } from '@jeiger/ui';
import type { EventType } from '@jeiger/contracts';

import { createEvent } from '@/actions/event.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { glassPanel } from '@/components/events/panels';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export interface NewEventFormProps {
  readonly csrf: string;
  /** The kinds this viewer may create, in the order to offer them. */
  readonly kinds: readonly EventType[];
  readonly initialKind: EventType;
  /** A product-card draft, whose kind is fixed. */
  readonly draftId?: string | undefined;
  readonly venueBusinessId?: string | undefined;
}

export function NewEventForm({
  csrf,
  kinds,
  initialKind,
  draftId,
  venueBusinessId,
}: NewEventFormProps): React.JSX.Element {
  const t = useTranslations('events.new');
  // Success is a redirect to the full form, made by the action itself. A
  // refusal — the kind not on the plan — keeps the title as typed (TASK-130b).
  const { result, pending, formProps } = useKeptForm(createEvent);
  const idBase = useId();

  return (
    // TASK-117s PR-2: the page's one hero panel (glass, `shadow-float`).
    <form {...formProps} aria-label={t('formLabel')} className={glassPanel({ hero: true })}>
      <CsrfField token={csrf} />
      {draftId === undefined ? null : <input type="hidden" name="draftId" value={draftId} />}
      {venueBusinessId === undefined ? null : (
        <input type="hidden" name="venueBusinessId" value={venueBusinessId} />
      )}
      <EventFormError result={result} />

      {draftId === undefined && kinds.length > 1 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="type-caption mb-1.5 text-foreground-muted">{t('typeLabel')}</legend>
          {/*
            The kit's `RadioGroup` option look (a solid row that takes the
            brand edge and tint when chosen), over native radios, so the
            form still posts `type` with no script and nothing about the
            control's name or behaviour changes.
          */}
          {kinds.map((kind) => (
            <div
              key={kind}
              className="flex items-center gap-3 rounded-md border border-border bg-surface-muted p-3.5 transition-[background-color,border-color] duration-(--dur-fast) has-checked:border-brand has-checked:bg-brand-soft motion-reduce:transition-none"
            >
              <input
                className="size-4.5 shrink-0 accent-brand"
                id={`${idBase}-${kind}`}
                type="radio"
                name="type"
                value={kind}
                defaultChecked={kind === initialKind}
                aria-describedby={`${idBase}-${kind}-hint`}
              />
              <span className="flex flex-col">
                <label
                  htmlFor={`${idBase}-${kind}`}
                  className="type-body-sm cursor-pointer font-semibold"
                >
                  {t(`type.${kind}`)}
                </label>
                <span id={`${idBase}-${kind}-hint`} className="type-caption text-foreground-muted">
                  {t(`typeHint.${kind}`)}
                </span>
              </span>
            </div>
          ))}
        </fieldset>
      ) : (
        <>
          <input type="hidden" name="type" value={initialKind} />
          <p className="text-sm">
            <span className="text-foreground-muted">{t('typeLabel')}: </span>
            <span data-testid="event-kind">{t(`type.${initialKind}`)}</span>
          </p>
        </>
      )}

      <Input
        label={t('titleLabel')}
        name="title"
        required
        maxLength={500}
        error={errorFor(result, 'title')}
      />
      <Button
        type="submit"
        loading={pending}
        className="self-start"
        iconRight={<Icon name="arrow-right" />}
      >
        {t('create')}
      </Button>
    </form>
  );
}
