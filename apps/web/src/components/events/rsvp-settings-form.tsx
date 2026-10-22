'use client';

/**
 * The limits an organizer sets (`RSVP-1`, `RSVP-2`; P86c · TASK-086c; feature
 * map §14 row 1 Business/Organizer "Set limits", row 2's organizer toggle).
 *
 * ## Why it did not exist until now
 *
 * `PUT /events/:id/rsvp-settings` has been there since P56 and **nothing ever
 * called it**. Capacity, the RSVP window, the plus-one limit and
 * `waitlistEnabled` could only be written with `psql`, which means the queue
 * P86a built was unreachable from any browser: `waitlist_enabled` ships
 * `false`, and the only switch that turns it on was on no screen. That is the
 * "run the flow in a browser" rule finding its fourth instance (P81b, P82b,
 * P83d, P85f) — and it is why this form is here rather than in a later task.
 *
 * ## It also opens them, because nothing else can
 *
 * `GET …/rsvp-settings` is a **404 until RSVPs have been opened**, and `PUT`
 * is the only thing that opens them — so a form that rendered only where the
 * read answered could never be reached on a new event. `settings` is therefore
 * `null` for an event that has never had any, the boxes start empty, and the
 * button says *Open RSVPs*. Whether to draw the section at all is
 * `eventTypeTakesRsvps`, which the page already knows: a 404 cannot tell
 * "never opened" from "this kind is attended by invitation", and the contract
 * can.
 *
 * ## Two rules the form does not apply
 *
 * **Capacity is bounded by `attendees.max`**, a plan limit, and the route
 * carries `@Requires('attendees.max')` with the resolved figure as the bound.
 * That is a limit on a *setting* rather than on a count (P48's rule), and this
 * form does not read it: a refusal comes back with the plan's own reason and
 * `upgradePath`, which is a sentence the page shows rather than a maximum it
 * invents.
 *
 * **A capacity below the current headcount is refused**
 * (`capacity_below_headcount`), because the headcount is a sum under the API's
 * row lock across three books — Yes answers, live waitlist offers and live
 * checkout holds — and a number this form computed would be stale the moment
 * somebody else answered.
 *
 * The registration questions §14 also names are deliberately not here: they
 * are a repeating sub-form with their own option lists, and `RsvpSettingsView`
 * already carries them, so a form that saved without sending them would
 * silently delete an organizer's questions. They are sent back untouched.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { RsvpSettingsView } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { saveRsvpSettings } from '@/actions/attendance.actions';
import { EventFields } from '@/components/events/event-fields';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

/** `datetime-local` wants `YYYY-MM-DDTHH:mm`; an absent window is an empty box. */
function localValue(iso: string | undefined): string {
  return iso === undefined ? '' : iso.slice(0, 16);
}

export function RsvpSettingsForm({
  csrf,
  eventId,
  settings,
}: {
  readonly csrf: string;
  readonly eventId: string;
  /** `null` where RSVPs have never been opened — see the header. */
  readonly settings: RsvpSettingsView | null;
}): React.JSX.Element {
  const t = useTranslations('events.rsvpSettings');
  const router = useRouter();
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(saveRsvpSettings, { resetOnSuccess: true });

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form {...formActionForm} className="flex flex-col gap-3" data-testid="rsvp-settings-form">
      <EventFields csrf={csrf} eventId={eventId} />
      {/*
       * The questions, untouched. `RsvpSettingsWriteSchema` takes the whole
       * settings object, so leaving them out would be an organizer's
       * registration form deleted by a form that never showed it.
       */}
      <input type="hidden" name="questions" value={JSON.stringify(settings?.questions ?? [])} />

      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="capacity"
          type="number"
          min={1}
          label={t('capacity')}
          hint={t('capacityHint')}
          defaultValue={settings?.capacity ?? ''}
          error={errorFor(result, 'capacity')}
          data-testid="rsvp-capacity"
        />
        <Input
          name="maxGuests"
          type="number"
          min={0}
          max={100}
          label={t('maxGuests')}
          defaultValue={settings?.maxGuests ?? 0}
          error={errorFor(result, 'maxGuests')}
          data-testid="rsvp-max-guests"
        />
        <Input
          name="opensAt"
          type="datetime-local"
          label={t('opensAt')}
          defaultValue={localValue(settings?.opensAt)}
          error={errorFor(result, 'opensAt')}
        />
        <Input
          name="closesAt"
          type="datetime-local"
          label={t('closesAt')}
          defaultValue={localValue(settings?.closesAt)}
          error={errorFor(result, 'closesAt')}
        />
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="waitlistEnabled"
          value="true"
          defaultChecked={settings?.waitlistEnabled ?? false}
          data-testid="rsvp-waitlist-enabled"
        />
        {t('waitlist')}
      </label>
      <p className="text-xs text-foreground-muted">{t('waitlistHint')}</p>

      {settings === null ? (
        <p className="text-xs text-foreground-muted" data-testid="rsvp-headcount">
          {t('notOpen')}
        </p>
      ) : (
        <p className="text-xs text-foreground-muted" data-testid="rsvp-headcount">
          {t('headcount', { n: settings.headcount, queue: settings.waitlistCount })}
        </p>
      )}

      <Button
        type="submit"
        size="sm"
        loading={pending}
        className="self-start"
        data-testid="rsvp-settings-save"
      >
        {settings === null ? t('open') : t('save')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

/**
 * The API's refusal, with the two this form has a sentence for.
 *
 * A `plan` denial keeps the API's message, which names the limit and the
 * upgrade path — a wording invented here would be this app deciding what a
 * plan sells.
 */
function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.rsvpSettings.refused');
  if (result === undefined || result.ok) return null;
  const known = ['capacity_below_headcount', 'event_not_rsvpable', 'illegal_transition'];
  if (result.code === undefined || !known.includes(result.code)) {
    return <FormError result={result} />;
  }
  return (
    <p role="alert" className="text-sm text-danger" data-testid="rsvp-settings-refusal">
      {t(result.code)}
    </p>
  );
}
