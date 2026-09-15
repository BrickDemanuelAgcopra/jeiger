'use client';

/**
 * Creating a group and editing its details, privacy and membership questions
 * (`GRP-1`, `GRP-2`; feature map §10 "Create/edit", "Set", "up to 5 membership
 * questions").
 *
 * ## The rules are the API's, and the form does not restate them
 *
 * The custom URL is checked against `group.slug_rules`, links against
 * `group.allowed_domains`, and the number of questions against
 * `group.membership_questions_max` — all config rows the API resolves at the
 * group's own region. A form that hard-coded "5" would be wrong the day an
 * administrator changes it, so it offers {@link QUESTION_ROWS} rows and lets the
 * API's field error say where the limit is.
 *
 * ## Private is permanent
 *
 * §10 calls the change to private permanent, the API refuses the way back and
 * so does a database CHECK. The privacy form therefore asks for a confirmation
 * the Server Action requires before it sends anything.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Checkbox, Input, Select } from '@jeiger/ui';
import {
  GROUP_HIDDEN_SECTIONS,
  GROUP_MEMBERSHIP_POLICIES,
  type Group,
  type GroupMembershipQuestion,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  createGroupAction,
  setPrivacyAction,
  setQuestionsAction,
  updateGroupAction,
} from '@/actions/group.actions';
import { FormMessage } from '@/components/form-message';
import { ActionForm, Submit } from '@/components/groups/action-form';

/** How many question rows the form offers. The API decides how many may be filled. */
export const QUESTION_ROWS = 5;

const LINK_ROWS = [0, 1, 2] as const;

const TEXTAREA =
  'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

/** Name, URL, description, policy, photo requirement and links — shared by create and edit. */
function DetailFields({
  state,
  group,
}: {
  readonly state: ActionResult<unknown> | undefined;
  readonly group?: Group;
}): React.JSX.Element {
  const t = useTranslations('groups.fields');

  return (
    <>
      <Input
        name="name"
        label={t('name')}
        required
        maxLength={200}
        defaultValue={group?.name ?? ''}
        error={fieldError(state, 'name')}
      />
      <Input
        name="slug"
        label={t('slug')}
        mono
        maxLength={200}
        required={group !== undefined}
        defaultValue={group?.slug ?? ''}
        hint={t('slugHint')}
        error={fieldError(state, 'slug')}
      />
      <div className="space-y-1.5">
        <label htmlFor="group-description" className="type-label">
          {t('description')}
        </label>
        <textarea
          id="group-description"
          name="description"
          rows={5}
          maxLength={100_000}
          defaultValue={group?.description ?? ''}
          className={TEXTAREA}
        />
      </div>
      <Select
        name="membershipPolicy"
        label={t('membershipPolicy')}
        defaultValue={group?.membershipPolicy ?? 'approval'}
        options={GROUP_MEMBERSHIP_POLICIES.map((policy) => ({
          value: policy,
          label: t(`policies.${policy}`),
        }))}
      />
      <Checkbox
        name="photoRequired"
        label={t('photoRequired')}
        defaultChecked={group?.photoRequired ?? false}
      />
      <fieldset className="space-y-2">
        <legend className="type-label">{t('links')}</legend>
        <p className="text-sm text-foreground-muted">{t('linksHint')}</p>
        {LINK_ROWS.map((row) => (
          <div key={row} className="grid gap-2 sm:grid-cols-2">
            <Input
              name={`socialLabel${row}`}
              label={t('linkLabel', { number: row + 1 })}
              maxLength={60}
              defaultValue={group?.socialLinks[row]?.label ?? ''}
            />
            <Input
              name={`socialUrl${row}`}
              label={t('linkUrl', { number: row + 1 })}
              type="url"
              maxLength={2_000}
              defaultValue={group?.socialLinks[row]?.url ?? ''}
              error={fieldError(state, `socialLinks.${row}.url`)}
            />
          </div>
        ))}
      </fieldset>
    </>
  );
}

export function CreateGroupForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups');
  const [state, action] = useActionState<ActionResult<never> | undefined, FormData>(
    createGroupAction,
    IDLE,
  );

  return (
    <form action={action} className="max-w-2xl space-y-4">
      {csrfField}
      <DetailFields state={state} />
      <Input
        name="currency"
        label={t('fields.currency')}
        mono
        maxLength={3}
        hint={t('fields.currencyHint')}
        error={fieldError(state, 'currency')}
      />
      <FormMessage state={state} />
      <Submit>{t('create.submit')}</Submit>
    </form>
  );
}

export function EditGroupForm({
  group,
  csrfField,
}: {
  readonly group: Group;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups');
  const [state, action] = useActionState<ActionResult<null> | undefined, FormData>(
    updateGroupAction,
    IDLE,
  );

  return (
    <form action={action} className="max-w-2xl space-y-4">
      {csrfField}
      <input type="hidden" name="groupId" value={group.id} />
      <DetailFields state={state} group={group} />
      <FormMessage state={state} success={t('saved')} />
      <Submit>{t('save')}</Submit>
    </form>
  );
}

export function PrivacyForm({
  group,
  csrfField,
  mayChange,
}: {
  readonly group: Group;
  readonly csrfField: React.ReactNode;
  /** `permission.group.privacy` — the Primary Organizer's alone. */
  readonly mayChange: boolean;
}): React.JSX.Element {
  const t = useTranslations('groups.privacy');

  if (!mayChange) {
    return <p className="text-sm text-foreground-muted">{t('ownerOnly')}</p>;
  }

  return (
    <ActionForm
      action={setPrivacyAction}
      csrfField={csrfField}
      hidden={{ groupId: group.id, currentVisibility: group.visibility }}
      success={t('saved')}
      className="max-w-2xl space-y-4"
    >
      <Select
        name="visibility"
        label={t('visibility')}
        defaultValue={group.visibility}
        disabled={group.privacyLocked}
        options={[
          { value: 'public', label: t('public') },
          { value: 'private', label: t('private') },
        ]}
      />
      {/* A disabled select is not submitted; the locked value still has to be. */}
      {group.privacyLocked ? <input type="hidden" name="visibility" value="private" /> : null}
      {group.privacyLocked ? (
        <p className="text-sm text-foreground-muted">{t('locked')}</p>
      ) : (
        <Checkbox name="confirmPermanent" label={t('confirmPermanent')} />
      )}

      <fieldset className="space-y-2">
        <legend className="type-label">{t('hide')}</legend>
        <p className="text-sm text-foreground-muted">{t('hideHint')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {GROUP_HIDDEN_SECTIONS.map((section) => (
            <Checkbox
              key={section}
              name="hidden"
              value={section}
              label={t(`sections.${section}`)}
              defaultChecked={group.hiddenSections?.includes(section) ?? false}
            />
          ))}
        </div>
      </fieldset>
      <Submit>{t('submit')}</Submit>
    </ActionForm>
  );
}

export function QuestionsForm({
  groupId,
  questions,
  csrfField,
}: {
  readonly groupId: string;
  readonly questions: readonly GroupMembershipQuestion[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.questions');
  const rows = Math.max(QUESTION_ROWS, questions.length);

  return (
    <ActionForm
      action={setQuestionsAction}
      csrfField={csrfField}
      hidden={{ groupId }}
      success={t('saved')}
      className="max-w-2xl space-y-4"
    >
      <p className="text-sm text-foreground-muted">{t('hint')}</p>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="space-y-2 rounded-md border border-border p-3">
          <Input
            name={`prompt${row}`}
            label={t('prompt', { number: row + 1 })}
            maxLength={300}
            defaultValue={questions[row]?.prompt ?? ''}
          />
          <Checkbox
            name={`required${row}`}
            label={t('required')}
            defaultChecked={questions[row]?.required ?? false}
          />
        </div>
      ))}
      <Submit>{t('submit')}</Submit>
    </ActionForm>
  );
}
