'use client';

/**
 * What every event form carries, and the frame each form section sits in
 * (P52). One place, so a section cannot forget the CSRF token or the event id.
 */

import { glassPanel } from '@/components/events/panels';
import { CsrfField } from '@/components/forms/form-parts';

export function EventFields({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  return (
    <>
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
    </>
  );
}

export function Section({
  id,
  title,
  description,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section
      aria-labelledby={`${id}-heading`}
      id={id}
      // The kit's floating glass panel (TASK-117s PR-2); `scroll-mt` keeps a
      // `#section` jump clear of the sticky header.
      className={glassPanel({ className: 'scroll-mt-24 gap-4' })}
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-heading`} className="type-h3">
          {title}
        </h2>
        {description === undefined ? null : (
          <p className="text-sm text-foreground-muted">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

/** The textarea look the rest of the app uses (`discussion-forms.tsx`). */
/**
 * The id of the details form's address box (TASK-134): the venue picker's
 * empty search links to it, so finding no venue never dead-ends the form.
 */
export const EVENT_ADDRESS_ID = 'event-address';

export const TEXTAREA_CLASS =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
