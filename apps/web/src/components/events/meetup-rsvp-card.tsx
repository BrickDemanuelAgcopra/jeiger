'use client';

/**
 * Answering a Meetup on its page (TASK-173 · `RSVP-6`–`RSVP-9`; PRD §12
 * q1262, q1264, q1274, q1275).
 *
 * Who sees what:
 *
 * - **signed in** — Going / Maybe / Can't Go, +1s, the guest questions;
 * - **a visitor who answered before in this browser** (their guest pass is the
 *   page's `HttpOnly` cookie) — the same, sent with the pass;
 * - **a visitor with the share link** — their name and email, then the code
 *   from the email together with the answer; no account is made;
 * - otherwise — a sign-in link.
 *
 * Above the form: the caller's own status (going, waiting — with their place
 * in the queue — or waiting for the hosts), and who else is coming, unless the
 * hosts hid the list or the count.
 *
 * Every form dispatches from `onSubmit` ({@link useKeptForm}), so a refusal —
 * a wrong code, a missing +1 name — keeps what was typed.
 */

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input } from '@jeiger/ui';
import {
  meetupGuestMayCheckIn,
  type MeetupAnswer,
  type MeetupPublicGuests,
  type MyMeetupGuest,
} from '@jeiger/contracts';

import {
  answerMeetup,
  answerMeetupWithPass,
  requestMeetupCode,
  verifyMeetupCode,
} from '@/actions/meetup-rsvp.actions';
import { EventFields } from '@/components/events/event-fields';
import { MeetupAttendeeCode } from '@/components/events/meetup-check-in';
import { glassPanel } from '@/components/events/panels';
import {
  AnswersField,
  RegistrationAnswersProvider,
  RegistrationQuestions,
  useAnswerRefusal,
} from '@/components/events/registration-questions';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

type Mode = 'signed_in' | 'pass' | 'visitor' | 'sign_in';

/** TASK-174: an emailed invitee has a guest row before they answer; their first answer is a send. */
const UNANSWERED: ReadonlySet<string> = new Set([
  'invited',
  'sent',
  'send_error',
  'delivery_error',
]);

export function MeetupRsvpCard({
  csrf,
  eventId,
  view,
  mine,
  mode,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly view: MeetupPublicGuests;
  readonly mine: MyMeetupGuest | null;
  readonly mode: Mode;
}): React.JSX.Element {
  const t = useTranslations('events.meetupRsvp');
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={glassPanel({ className: 'gap-4' })}
      data-testid="meetup-rsvp"
    >
      <h2 id={headingId} className="type-h3">
        {t('heading')}
      </h2>
      {mine === null ? null : <MyStatus mine={mine} />}
      {/* TASK-223 (q1343): a guest who is going has a code for the door. */}
      {mine !== null &&
      (mode === 'signed_in' || mode === 'pass') &&
      meetupGuestMayCheckIn(mine.status) ? (
        <MeetupAttendeeCode csrf={csrf} eventId={eventId} />
      ) : null}
      <RegistrationAnswersProvider
        questions={view.questions}
        restrictedQuestionIds={view.restrictedQuestionIds}
        saved={[]}
      >
        {mode === 'signed_in' || mode === 'pass' ? (
          <AnswerForm
            csrf={csrf}
            eventId={eventId}
            view={view}
            mine={mine}
            viaPass={mode === 'pass'}
          />
        ) : mode === 'visitor' ? (
          <VisitorForm csrf={csrf} eventId={eventId} view={view} />
        ) : (
          <p className="text-sm">
            <Link
              href={`/login?next=${encodeURIComponent(`/events/${eventId}`)}`}
              className="underline underline-offset-4"
            >
              {t('signIn')}
            </Link>
          </p>
        )}
      </RegistrationAnswersProvider>
      <WhoIsComing view={view} />
    </section>
  );
}

function MyStatus({ mine }: { readonly mine: MyMeetupGuest }): React.JSX.Element {
  const t = useTranslations('events.meetupRsvp');
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="meetup-rsvp-status">
      <Badge size="sm">{t(`status.${mine.status}`)}</Badge>
      {mine.waitlistPosition === null ? null : (
        <span>{t('waitlistPosition', { position: mine.waitlistPosition })}</span>
      )}
      {mine.plusOnes > 0 ? <span>{t('bringing', { count: mine.plusOnes })}</span> : null}
    </p>
  );
}

/** Going / Maybe / Can't Go, +1s with their names, and the questions. */
function AnswerFields({
  view,
  initial,
  result,
}: {
  readonly view: MeetupPublicGuests;
  readonly initial: MyMeetupGuest | null;
  readonly result: Parameters<typeof errorFor>[0];
}): React.JSX.Element {
  const t = useTranslations('events.meetupRsvp');
  const id = useId();
  const [answer, setAnswer] = useState<MeetupAnswer>(
    initial?.status === 'maybe' ? 'maybe' : initial?.status === 'declined' ? 'declined' : 'going',
  );
  const [plusOnes, setPlusOnes] = useState(initial?.plusOnes ?? 0);
  const answers: readonly MeetupAnswer[] = view.allowMaybe
    ? ['going', 'maybe', 'declined']
    : ['going', 'declined'];
  return (
    <>
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t('answerLegend')}</legend>
        {answers.map((value) => (
          <label
            key={value}
            className={`cursor-pointer rounded-md border px-3 py-2 text-sm ${answer === value ? 'border-brand ring-2 ring-brand' : 'border-border'}`}
          >
            <input
              type="radio"
              name="answer"
              value={value}
              className="sr-only"
              checked={answer === value}
              onChange={() => setAnswer(value)}
            />
            {t(`answer.${value}`)}
          </label>
        ))}
      </fieldset>
      {answer === 'declined' || view.plusOnesMax === 0 ? (
        <input type="hidden" name="plusOnes" value="0" />
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-plus`} className="text-sm">
            {t('plusOnesLabel', { max: view.plusOnesMax })}
          </label>
          <select
            id={`${id}-plus`}
            name="plusOnes"
            className="w-24 rounded-md border border-border bg-transparent p-2"
            value={plusOnes}
            onChange={(event) => setPlusOnes(Number(event.target.value))}
          >
            {Array.from({ length: view.plusOnesMax + 1 }, (_, count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
          {Array.from({ length: plusOnes }, (_, index) => (
            <Input
              key={index}
              name="plusOneName"
              label={t('plusOneNameLabel', { number: index + 1 })}
              required={view.plusOneNamesRequired}
              maxLength={80}
            />
          ))}
          {errorFor(result, 'plusOnes') === undefined ? null : (
            <p className="text-xs text-danger">{errorFor(result, 'plusOnes')}</p>
          )}
          {errorFor(result, 'plusOneNames') === undefined ? null : (
            <p className="text-xs text-danger">{errorFor(result, 'plusOneNames')}</p>
          )}
        </div>
      )}
      {answer === 'declined' ? null : <RegistrationQuestions />}
      <AnswersField />
    </>
  );
}

function AnswerForm({
  csrf,
  eventId,
  view,
  mine,
  viaPass,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly view: MeetupPublicGuests;
  readonly mine: MyMeetupGuest | null;
  readonly viaPass: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.meetupRsvp');
  const router = useRouter();
  const { result, pending, formProps } = useKeptForm(viaPass ? answerMeetupWithPass : answerMeetup);
  useAnswerRefusal(result);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  return (
    <form {...formProps} className="flex flex-col gap-3" aria-label={t('formLabel')}>
      <EventFields csrf={csrf} eventId={eventId} />
      <AnswerFields view={view} initial={mine} result={result} />
      <FormError result={result} />
      <div>
        <Button type="submit" loading={pending}>
          {mine === null || UNANSWERED.has(mine.status) ? t('send') : t('change')}
        </Button>
      </div>
    </form>
  );
}

/** Step one: who you are and where to send the code. Step two: the code and the answer. */
function VisitorForm({
  csrf,
  eventId,
  view,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly view: MeetupPublicGuests;
}): React.JSX.Element {
  const t = useTranslations('events.meetupRsvp');
  const router = useRouter();
  const { result: asked, pending: asking, formProps: askProps } = useKeptForm(requestMeetupCode);
  const {
    result: verified,
    pending: verifying,
    formProps: verifyProps,
  } = useKeptForm(verifyMeetupCode);
  useAnswerRefusal(verified);
  useEffect(() => {
    if (verified?.ok === true) router.refresh();
  }, [verified, router]);

  if (!view.shareLinkRsvp) {
    return (
      <p className="text-sm">
        <Link
          href={`/login?next=${encodeURIComponent(`/events/${eventId}`)}`}
          className="underline underline-offset-4"
        >
          {t('signIn')}
        </Link>
      </p>
    );
  }
  if (asked?.ok !== true) {
    return (
      <form {...askProps} className="flex flex-col gap-3" aria-label={t('codeFormLabel')}>
        <EventFields csrf={csrf} eventId={eventId} />
        <p className="text-sm text-foreground-muted">{t('visitorHint')}</p>
        <Input
          name="name"
          label={t('nameLabel')}
          required
          maxLength={80}
          autoComplete="name"
          error={errorFor(asked, 'name')}
        />
        <Input
          name="email"
          type="email"
          label={t('emailLabel')}
          required
          maxLength={254}
          autoComplete="email"
          error={errorFor(asked, 'email')}
        />
        <FormError result={asked} />
        <div>
          <Button type="submit" loading={asking}>
            {t('sendCode')}
          </Button>
        </div>
      </form>
    );
  }
  return (
    <form {...verifyProps} className="flex flex-col gap-3" aria-label={t('formLabel')}>
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="email" value={asked.data.email} />
      <input type="hidden" name="name" value={asked.data.name} />
      <p className="text-sm">{t('codeSent', { email: asked.data.email })}</p>
      <Input
        name="code"
        label={t('codeLabel')}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        required
        error={errorFor(verified, 'code')}
      />
      <AnswerFields view={view} initial={null} result={verified} />
      <FormError result={verified} />
      <div>
        <Button type="submit" loading={verifying}>
          {t('send')}
        </Button>
      </div>
    </form>
  );
}

/** Names as keyed rows: two guests may share a name, so the key counts repeats. */
function keyedNames(names: readonly string[]): { key: string; name: string }[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return { key: `${name}#${n}`, name };
  });
}

function WhoIsComing({ view }: { readonly view: MeetupPublicGuests }): React.JSX.Element | null {
  const t = useTranslations('events.meetupRsvp');
  if (view.listHidden && view.countHidden) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="meetup-guests-public">
      {view.goingCount === null ? null : (
        <p className="text-sm font-semibold">
          {t('goingCount', { count: view.goingCount })}
          {view.maybeCount === null || view.maybeCount === 0
            ? ''
            : ` · ${t('maybeCount', { count: view.maybeCount })}`}
        </p>
      )}
      {view.listHidden || view.going.length === 0 ? null : (
        <ul className="flex flex-wrap gap-2" aria-label={t('goingListLabel')}>
          {keyedNames(view.going).map(({ key, name }) => (
            <li key={key}>
              <Badge size="sm">{name}</Badge>
            </li>
          ))}
        </ul>
      )}
      {view.listHidden || view.maybe.length === 0 ? null : (
        <ul className="flex flex-wrap gap-2" aria-label={t('maybeListLabel')}>
          {keyedNames(view.maybe).map(({ key, name }) => (
            <li key={key}>
              <Badge size="sm" tone="neutral">
                {name}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
