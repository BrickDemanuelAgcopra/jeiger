'use client';

/**
 * Join, ask to join, wait, or leave (`GRP-2`, feature map §10 "Join, answer").
 *
 * ## The state comes from the server, and the control follows it
 *
 * `joinStateOf` has already decided which of seven states this viewer is in;
 * this component draws one control per state and nothing else. After a
 * successful join the page is revalidated and the next render arrives in the
 * new state, so there is no optimistic flip here that could disagree with what
 * the API decided — which matters because *the group* decides whether a join is
 * `active` or `pending`.
 *
 * ## Questions are answered in the same form
 *
 * Up to `group.membership_questions_max` of them, rendered in the organizer's
 * order. A required one is `required` on the control, and the API's own field
 * error arrives on it if a script submits it blank anyway.
 */

import Link from 'next/link';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { GroupMembershipPolicy, GroupMembershipQuestion } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { joinGroup, leaveGroup } from '@/actions/group.actions';
import { CsrfField, errorFor, FormError, FormSuccess } from '@/components/forms/form-parts';
import { ANSWER_FIELD_PREFIX, joinLabelKey, type JoinState } from '@/lib/group-view';

export interface JoinPanelProps {
  readonly csrf: string;
  readonly groupId: string;
  readonly slug: string;
  readonly state: JoinState;
  readonly policy: GroupMembershipPolicy;
  readonly photoRequired: boolean;
  readonly questions: readonly GroupMembershipQuestion[];
  /** Where "Sign in" returns to. */
  readonly returnTo: string;
}

export function JoinPanel(props: JoinPanelProps): React.JSX.Element | null {
  const t = useTranslations('groups.join');

  switch (props.state) {
    case 'sign_in':
      return (
        <section
          aria-labelledby="join-heading"
          className={glassPanel('flex flex-col items-start gap-2 p-5 sm:p-6')}
        >
          <h2 id="join-heading" className="type-title">
            {t('heading')}
          </h2>
          <p className="text-sm text-foreground-muted">{t('signInFirst')}</p>
          <Button asChild>
            <Link href={`/login?next=${encodeURIComponent(props.returnTo)}`}>{t('signIn')}</Link>
          </Button>
        </section>
      );
    case 'organizer':
      return <FormSuccess>{t('youOrganize')}</FormSuccess>;
    case 'pending':
      return <FormSuccess>{t('pending')}</FormSuccess>;
    case 'banned':
      return <FormSuccess>{t('banned')}</FormSuccess>;
    case 'closed':
      return <FormSuccess>{t('closed')}</FormSuccess>;
    case 'member':
      return <LeaveForm {...props} />;
    case 'can_join':
      return <JoinForm {...props} />;
  }
}

function JoinForm({
  csrf,
  groupId,
  slug,
  policy,
  photoRequired,
  questions,
}: JoinPanelProps): React.JSX.Element {
  const t = useTranslations('groups.join');
  const [result, formAction, pending] = useActionState(joinGroup, undefined);

  if (result?.ok === true) {
    return (
      <FormSuccess>{result.data.status === 'active' ? t('joined') : t('pending')}</FormSuccess>
    );
  }

  return (
    <section
      aria-labelledby="join-heading"
      className={glassPanel('flex max-w-xl flex-col gap-4 p-5 sm:p-6')}
    >
      <h2 id="join-heading" className="type-title">
        {t('heading')}
      </h2>
      {policy === 'approval' ? (
        <p className="text-sm text-foreground-muted">{t('approvalExplained')}</p>
      ) : null}
      {photoRequired ? <p className="text-sm text-foreground-muted">{t('photoRequired')}</p> : null}

      <form action={formAction} className="flex flex-col gap-4">
        <CsrfField token={csrf} />
        <input type="hidden" name="groupId" value={groupId} />
        <input type="hidden" name="slug" value={slug} />

        <FormError result={result} />

        {questions.map((question) => {
          const id = `question-${question.id}`;
          const error = errorFor(result, `answers.${question.id}`);
          return (
            <div key={question.id} className="flex flex-col gap-1.5">
              <label htmlFor={id} className="text-sm font-medium">
                {question.prompt}
                {question.required ? (
                  <span className="text-foreground-subtle"> {t('required')}</span>
                ) : null}
              </label>
              <textarea
                id={id}
                name={`${ANSWER_FIELD_PREFIX}${question.id}`}
                required={question.required}
                rows={3}
                maxLength={4_000}
                aria-invalid={error === undefined ? undefined : true}
                className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {error === undefined ? null : (
                <p className="text-xs text-danger" aria-live="polite">
                  {error}
                </p>
              )}
            </div>
          );
        })}

        <Button type="submit" loading={pending} className="self-start">
          {t(joinLabelKey(policy))}
        </Button>
      </form>
    </section>
  );
}

function LeaveForm({ csrf, groupId, slug }: JoinPanelProps): React.JSX.Element {
  const t = useTranslations('groups.join');
  const [result, formAction, pending] = useActionState(leaveGroup, undefined);

  return (
    <form action={formAction} className="flex flex-wrap items-center gap-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="slug" value={slug} />
      <p className="text-sm text-foreground">{t('youBelong')}</p>
      <Button type="submit" variant="secondary" size="sm" loading={pending}>
        {t('leave')}
      </Button>
      <FormError result={result} />
    </form>
  );
}
