'use client';

/**
 * Public, unlisted or private — TASK-258b (`EVT-24`, PRD §12 q1486). The three
 * radios, with what each one means, for the Meetup's first screen and the edit
 * page's own form. Native radios: they post with no script.
 */

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { EVENT_VISIBILITIES, type EventVisibility } from '@jeiger/contracts';

export function VisibilityChoice({
  initial,
  error,
}: {
  readonly initial: EventVisibility;
  readonly error?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('events.visibility');
  const idBase = useId();
  return (
    <div role="radiogroup" aria-label={t('heading')} className="flex flex-col gap-2">
      {EVENT_VISIBILITIES.map((visibility) => (
        <div key={visibility} className="flex items-start gap-3 text-sm">
          <input
            id={`${idBase}-${visibility}`}
            type="radio"
            name="visibility"
            value={visibility}
            defaultChecked={visibility === initial}
            aria-describedby={`${idBase}-${visibility}-hint`}
            className="mt-1 size-4 accent-brand"
          />
          <div className="flex flex-col">
            <label htmlFor={`${idBase}-${visibility}`} className="font-medium">
              {t(`option.${visibility}`)}
            </label>
            <p id={`${idBase}-${visibility}-hint`} className="type-caption text-foreground-muted">
              {t(`hint.${visibility}`)}
            </p>
          </div>
        </div>
      ))}
      {error === undefined ? null : (
        <p role="alert" className="type-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
