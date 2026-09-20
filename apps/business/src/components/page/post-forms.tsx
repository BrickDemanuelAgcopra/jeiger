'use client';

/**
 * Writing a post, and the small decisions on one already written
 * (P82b · `PAGE-1`; feature map §25 row 2).
 *
 * ## The buttons come from the transition table, not from a list here
 *
 * `postActionsFrom(status)` is the same function the API applies under the row
 * lock, so a screen can never offer a transition the service would refuse —
 * the P81b rule. `published → publish` is refused and `expired → schedule` is
 * allowed, and neither fact is written down twice.
 *
 * `postPublishable` is asked beside it, because publication has **two**
 * independent gates: where the post is in its life, and what a moderator said.
 * A scheduled post whose review is still pending gets a sentence rather than a
 * button that would 409 — and the sentence is the honest one, because that
 * post really will go live by itself once somebody approves it.
 *
 * ## The schedule is a wall clock in the listing's timezone
 *
 * `datetime-local` gives parts, not an instant, and the Server Action resolves
 * them in the listing's IANA zone (`business-page-form.ts`). The hint names the
 * zone, because "18:00" means nothing without it and a business whose staff sit
 * in another country would otherwise post at breakfast.
 *
 * ## Editing is a query parameter, not a modal
 *
 * `?post=<id>` re-renders this editor filled in. It survives a refresh, it is a
 * link somebody can send to a colleague, and it needs no client state that a
 * redirect could unmount (the P52 rule).
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import {
  BUSINESS_POST_KINDS,
  postActionsFrom,
  postPublishable,
  type BusinessAction,
  type OwnerBusinessPost,
} from '@jeiger/contracts';
import { Checkbox, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  createPostAction,
  publishPostAction,
  removePostAction,
  updatePostAction,
} from '@/actions/business-page.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import {
  CtaFields,
  PhotoChecklist,
  fieldError,
  type PhotoOption,
} from '@/components/page/page-fields';

const TEXTAREA =
  'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export interface PostEditorCopy {
  readonly ctaOptions: Readonly<Record<string, string>>;
  /** What `publishAtHint` names — the listing's IANA zone, or UTC. */
  readonly timezone: string;
}

export function PostEditor({
  businessId,
  csrfField,
  photos,
  products,
  post,
  copy,
  localPublishAt,
  localExpiresAt,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly photos: readonly PhotoOption[];
  readonly products: readonly { readonly id: string; readonly name: string }[];
  /** The post being edited, or `undefined` for a new one. */
  readonly post?: OwnerBusinessPost;
  readonly copy: PostEditorCopy;
  /** `publishAt` as the listing's own wall clock, resolved on the server. */
  readonly localPublishAt: string;
  readonly localExpiresAt: string;
}): React.JSX.Element {
  const t = useTranslations('posts');
  const action = post === undefined ? createPostAction : updatePostAction;
  const [state, formAction] = useActionState<ActionResult<OwnerBusinessPost> | undefined, FormData>(
    action,
    IDLE,
  );
  const errors = state === undefined || state.ok ? undefined : state.fieldErrors;

  return (
    /*
     * Keyed on the post, so following "Edit" on a second row rebuilds the
     * uncontrolled inputs instead of keeping the first row's text. Not keyed on
     * anything this form's own save changes — that would throw away what
     * somebody just typed (the P52 rule).
     */
    <form key={post?.id ?? 'new'} action={formAction} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="timezone" value={copy.timezone} />
      {post === undefined ? null : <input type="hidden" name="postId" value={post.id} />}

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          name="kind"
          label={t('kind')}
          defaultValue={post?.kind ?? 'update'}
          options={BUSINESS_POST_KINDS.map((kind) => ({ value: kind, label: t(`kinds.${kind}`) }))}
        />
        <Input
          name="title"
          label={t('postTitle')}
          required
          maxLength={120}
          defaultValue={post?.title ?? ''}
          {...errorProp(fieldError(errors, 'title'))}
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="post-body" className="type-label">
          {t('body')}
        </label>
        <textarea
          id="post-body"
          name="body"
          rows={6}
          maxLength={5_000}
          defaultValue={post?.body ?? ''}
          className={TEXTAREA}
        />
      </div>

      <PhotoChecklist
        name="mediaIds"
        legend={t('photos')}
        hint={t('photosHint')}
        emptyMessage={t('photosEmpty')}
        photos={photos}
        selected={post?.mediaIds ?? []}
      />

      {products.length === 0 ? null : (
        <Select
          name="productId"
          label={t('product')}
          defaultValue={post?.productId ?? ''}
          options={[
            { value: '', label: t('productNone') },
            ...products.map((product) => ({ value: product.id, label: product.name })),
          ]}
        />
      )}

      <CtaFields
        action={(post?.cta?.action ?? null) as BusinessAction | null}
        label={post?.cta?.label ?? null}
        copy={{
          action: t('ctaAction'),
          none: t('ctaNone'),
          label: t('ctaLabel'),
          hint: t('ctaHint'),
          options: copy.ctaOptions,
        }}
        {...(errors === undefined ? {} : { errors })}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          type="datetime-local"
          name="publishAt"
          label={t('publishAt')}
          hint={t('publishAtHint', { timezone: copy.timezone })}
          defaultValue={localPublishAt}
          {...errorProp(fieldError(errors, 'publishAt'))}
        />
        <Input
          type="datetime-local"
          name="expiresAt"
          label={t('expiresAt')}
          defaultValue={localExpiresAt}
          {...errorProp(fieldError(errors, 'expiresAt'))}
        />
      </div>

      <Checkbox
        name="promoteFollowers"
        label={t('promoteFollowers')}
        defaultChecked={post?.promoteFollowers ?? false}
      />

      <Submit>{post === undefined ? t('save') : t('update')}</Submit>
      <FormMessage state={state} success={t('saved')} />
    </form>
  );
}

/**
 * What can still be done to one post.
 *
 * Every control is derived from the shipped transition table and the same
 * `postPublishable` the service asks, so this list cannot drift from what the
 * API accepts.
 */
export function PostRowActions({
  businessId,
  csrfField,
  post,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly post: OwnerBusinessPost;
}): React.JSX.Element {
  const t = useTranslations('posts');
  const allowed = postActionsFrom(post.status);
  const publishable = postPublishable(post.status, post.reviewStatus);

  return (
    <div className="flex flex-wrap items-start gap-3">
      {allowed.includes('publish') && publishable.ok ? (
        <ActionForm
          action={publishPostAction}
          csrfField={csrfField}
          hidden={{ businessId, postId: post.id }}
          success={t('published')}
          label={t('publishNow')}
          className="contents"
        >
          <Submit size="sm">{t('publishNow')}</Submit>
        </ActionForm>
      ) : null}

      {/* Not a disabled button: "why is this greyed out?" has an answer, and
          the answer is that a moderator has it. A scheduled post in review
          goes live by itself once approved, so nothing is lost by waiting. */}
      {allowed.includes('publish') && !publishable.ok && publishable.reason === 'review' ? (
        <p className="text-sm text-foreground-muted">
          {post.reviewStatus === 'rejected' ? t('rejected') : t('inReview')}
        </p>
      ) : null}

      {allowed.includes('remove') ? (
        <ActionForm
          action={removePostAction}
          csrfField={csrfField}
          hidden={{ businessId, postId: post.id }}
          success={t('removed')}
          label={t('remove')}
          className="flex flex-wrap items-end gap-2"
        >
          <Input name="reason" label={t('removeReason')} maxLength={500} />
          <Submit size="sm" variant="danger">
            {t('remove')}
          </Submit>
        </ActionForm>
      ) : null}
    </div>
  );
}

/** `{ error }` or `{}` — `exactOptionalPropertyTypes` refuses an explicit `undefined`. */
function errorProp(message: string | undefined): { readonly error?: string } {
  return message === undefined ? {} : { error: message };
}
