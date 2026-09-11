'use client';

import { useActionState, useId } from 'react';
import { useTranslations } from 'next-intl';
import { Button, CompletionMeter, Input } from '@jeiger/ui';
import type { ProfileCompletion, ProfileView } from '@jeiger/contracts';

import { updateProfile } from '@/actions/profile.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';

export interface ProfileEditorProps {
  readonly profile: ProfileView;
  readonly completion: ProfileCompletion;
  readonly csrf: string;
}

/**
 * The unified profile's own columns — `PROF-1`, feature map §2.
 *
 * Display name, bio, home location and language. Not the catalogue answers,
 * which go one at a time through `/me/profile/fields/:key`, and not Date Mode,
 * which is `/me/mode/dating` and whose `AUTH-2` precondition a profile edit
 * must not be able to route around.
 *
 * ## The meter updates because the server recomputed it
 *
 * `PATCH /me/profile` answers with the whole profile including its `completion`,
 * so the percentage after a save is the server's own number rather than one
 * this component derived. That is what makes "edit profile → completion %
 * updates" a property of the system and not of the form.
 *
 * ## Clearing a field is a different intention from leaving it alone
 *
 * `null` clears and omitted leaves alone, and a form submits both as an empty
 * string. The `clear` checkboxes are how the form says which it meant — see
 * `updateProfile`.
 */
export function ProfileEditor({
  profile,
  completion,
  csrf,
}: ProfileEditorProps): React.JSX.Element {
  const t = useTranslations('profile.editor');
  const nameId = useId();
  const bioId = useId();
  const languageId = useId();

  const [result, formAction, pending] = useActionState(updateProfile, undefined);

  // The saved profile when there is one, otherwise what the page was rendered
  // with. Not component state seeded from a prop: that would go stale the
  // moment the server revalidated the page underneath it.
  const current = result?.ok === true ? result.data : profile;
  const shown = result?.ok === true ? result.data.completion : completion;

  return (
    <div className="flex flex-col gap-6">
      <CompletionMeter
        value={shown.pct}
        label={t('completion')}
        missing={shown.missingRequired}
        missingLabel={t('missing')}
      />

      <form action={formAction} className="flex flex-col gap-4">
        <CsrfField token={csrf} />

        <Input
          id={nameId}
          name="displayName"
          label={t('displayName')}
          defaultValue={current.displayName ?? ''}
          hint={t('displayNameHint')}
          autoComplete="nickname"
          {...(errorFor(result, 'displayName') === undefined
            ? {}
            : { error: errorFor(result, 'displayName') })}
        />

        <div className="flex flex-col gap-1.5">
          <label htmlFor={bioId} className="type-caption text-foreground">
            {t('bio')}
          </label>
          <textarea
            id={bioId}
            name="bio"
            rows={4}
            defaultValue={current.bio ?? ''}
            className="rounded-lg border border-border bg-surface px-3 py-2 type-body-sm text-foreground"
          />
          {errorFor(result, 'bio') === undefined ? null : (
            <p className="type-caption text-danger">{errorFor(result, 'bio')}</p>
          )}
        </div>

        <Input
          id={languageId}
          name="language"
          label={t('language')}
          defaultValue={current.language ?? ''}
          hint={t('languageHint')}
          autoComplete="language"
          {...(errorFor(result, 'language') === undefined
            ? {}
            : { error: errorFor(result, 'language') })}
        />

        {/*
          The home location is an id, not a name: `GEO-1` owns the hierarchy and
          `homeLocationId` is a foreign key. A picker that searched locations is
          P32's admin surface; until there is a consumer one, this shows what is
          set and offers to clear it — which is honest, and does not invent a
          search endpoint.
        */}
        <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-3">
          <legend className="type-caption text-foreground">{t('homeLocation')}</legend>
          <p className="type-body-sm text-foreground-muted">
            {current.homeLocationId === null ? t('homeLocationUnset') : t('homeLocationSet')}
          </p>
          {current.homeLocationId === null ? null : (
            <label className="flex items-center gap-2 type-body-sm text-foreground-muted">
              <input type="checkbox" name="clear" value="homeLocationId" />
              {t('homeLocationClear')}
            </label>
          )}
        </fieldset>

        <FormError result={result} />

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? t('saving') : t('save')}
          </Button>
          {result?.ok === true ? (
            <output aria-live="polite" className="type-body-sm text-success">
              {t('saved')}
            </output>
          ) : null}
        </div>
      </form>
    </div>
  );
}
