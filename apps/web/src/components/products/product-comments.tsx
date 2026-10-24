'use client';

/**
 * `HOME-9`'s product comments on the product page (TASK-132; feature map §6
 * "Product comments").
 *
 * ## Every control is the API's answer
 *
 * Each `ProductComment` carries what this viewer may do with it (`canReply`,
 * `canDelete`, `canReport`, `canModerate`), and the page carries whether the
 * section is open at all (`open`, the `product_comments` flag) and whether this
 * viewer may write (`canComment`). Nothing here re-derives a rule: a button is
 * drawn where the API said it would accept the press.
 *
 * ## A refused comment keeps its words
 *
 * React 19 resets a `<form action>` once the action settles — a refusal
 * included — so the composer dispatches from `onSubmit` (`useKeptForm`, P88e)
 * and empties itself only when the post succeeded.
 *
 * ## A tombstone is drawn as one
 *
 * A comment its author withdrew while replies hung off it, or one a moderator
 * removed, has no body and no author on the wire; it is drawn as a sentence so
 * the replies under it keep their place.
 */

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { Route } from 'next';
import type { ProductComment, ProductCommentPage } from '@jeiger/contracts';
import { Badge, Button, Icon, Select } from '@jeiger/ui';

import {
  deleteProductComment,
  postProductComment,
  removeProductComment,
  reportProductComment,
  toggleProductCommentLike,
} from '@/actions/product-comment.actions';
import { CSRF_FIELD } from '@/lib/csrf-field';
import type { ApiReportReason } from '@/lib/server/content';
import { CsrfField, errorFor, FormError, FormSuccess } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export interface ProductCommentsProps {
  readonly csrf: string;
  readonly productId: string;
  readonly page: ProductCommentPage;
  /** Replies already read, by the id of the comment they answer. */
  readonly replies: Readonly<Record<string, readonly ProductComment[]>>;
  readonly signedIn: boolean;
  /** Where "Sign in to comment" goes, carrying this page as `next`. */
  readonly signInHref: string;
  readonly reportReasons: readonly ApiReportReason[];
  readonly locale: string;
}

const TEXTAREA =
  'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function ProductComments({
  csrf,
  productId,
  page,
  replies,
  signedIn,
  signInHref,
  reportReasons,
  locale,
}: ProductCommentsProps): React.JSX.Element | null {
  const t = useTranslations('products.comments');

  if (!page.open) return null;

  return (
    <section aria-labelledby="product-comments-heading" className="flex flex-col gap-4">
      <h2 id="product-comments-heading" className="type-h3">
        {t('heading', { n: page.total })}
      </h2>

      {page.canComment ? (
        <CommentComposer csrf={csrf} productId={productId} maxLength={page.maxLength} />
      ) : signedIn ? null : (
        <p className="text-sm text-foreground-muted">
          <Link href={signInHref as Route} className="underline underline-offset-4">
            {t('signIn')}
          </Link>
        </p>
      )}

      {page.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('empty')}</p>
      ) : (
        <ol className="flex flex-col gap-4" aria-label={t('listLabel')}>
          {page.items.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              replies={replies}
              csrf={csrf}
              productId={productId}
              maxLength={page.maxLength}
              signedIn={signedIn}
              reportReasons={reportReasons}
              locale={locale}
            />
          ))}
        </ol>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- composer */

function CommentComposer({
  csrf,
  productId,
  maxLength,
  parentId,
  onDone,
}: {
  readonly csrf: string;
  readonly productId: string;
  readonly maxLength: number;
  readonly parentId?: string | undefined;
  readonly onDone?: (() => void) | undefined;
}): React.JSX.Element {
  const t = useTranslations('products.comments');
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const { result, pending, formProps } = useKeptForm(postProductComment);
  const reply = parentId !== undefined;

  // Empty the box only once the comment was stored; a refusal keeps the words.
  useEffect(() => {
    if (result?.ok === true) {
      formRef.current?.reset();
      onDone?.();
    }
  }, [result, onDone]);

  return (
    <form ref={formRef} {...formProps} className="flex flex-col gap-2" noValidate>
      <CsrfField token={csrf} />
      <input type="hidden" name="productId" value={productId} />
      {reply ? <input type="hidden" name="parentId" value={parentId} /> : null}
      <label htmlFor={id} className="text-sm font-medium">
        {reply ? t('replyLabel') : t('composerLabel')}
      </label>
      <textarea
        id={id}
        name="body"
        rows={reply ? 2 : 3}
        maxLength={maxLength}
        required
        aria-describedby={errorFor(result, 'body') === undefined ? undefined : `${id}-error`}
        className={TEXTAREA}
      />
      {errorFor(result, 'body') === undefined ? null : (
        <p id={`${id}-error`} className="text-sm text-danger">
          {errorFor(result, 'body')}
        </p>
      )}
      <FormError result={result} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={pending}>
          {reply ? t('replySubmit') : t('submit')}
        </Button>
        {reply && onDone !== undefined ? (
          <Button type="button" size="sm" variant="ghost" onClick={onDone}>
            {t('cancel')}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------- item */

function CommentItem({
  comment,
  replies,
  csrf,
  productId,
  maxLength,
  signedIn,
  reportReasons,
  locale,
}: {
  readonly comment: ProductComment;
  readonly replies: Readonly<Record<string, readonly ProductComment[]>>;
  readonly csrf: string;
  readonly productId: string;
  readonly maxLength: number;
  readonly signedIn: boolean;
  readonly reportReasons: readonly ApiReportReason[];
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('products.comments');
  const [panel, setPanel] = useState<'reply' | 'report' | 'remove' | null>(null);
  const published = comment.status === 'published';
  const children = replies[comment.id] ?? [];

  return (
    <li id={`comment-${comment.id}`} data-slot="product-comment" className="flex flex-col gap-2">
      <article className="flex flex-col gap-1.5 rounded-card border border-border bg-surface px-4 py-3">
        <header className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">
            {comment.author?.displayName ?? (published ? t('someone') : t('tombstoneAuthor'))}
          </span>
          {comment.byOwner && published ? (
            <Badge size="sm" tone="solid">
              {t('business')}
            </Badge>
          ) : null}
          <time dateTime={comment.createdAt} className="text-foreground-muted">
            {formatDay(comment.createdAt, locale)}
          </time>
          {comment.editedAt === null ? null : (
            <span className="text-foreground-muted">{t('edited')}</span>
          )}
        </header>

        <p className="text-sm whitespace-pre-line">
          {comment.body ?? (comment.status === 'removed' ? t('removed') : t('deleted'))}
        </p>

        {published ? (
          <div className="flex flex-wrap items-center gap-1">
            <LikeButton comment={comment} csrf={csrf} signedIn={signedIn} />
            {comment.canReply ? (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={panel === 'reply'}
                onClick={() => setPanel(panel === 'reply' ? null : 'reply')}
              >
                <Icon name="reply" />
                {t('reply')}
              </Button>
            ) : null}
            {comment.canDelete ? (
              <DeleteButton comment={comment} csrf={csrf} productId={productId} />
            ) : null}
            {comment.canReport ? (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={panel === 'report'}
                onClick={() => setPanel(panel === 'report' ? null : 'report')}
              >
                <Icon name="flag" />
                {t('report')}
              </Button>
            ) : null}
            {comment.canModerate ? (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={panel === 'remove'}
                onClick={() => setPanel(panel === 'remove' ? null : 'remove')}
              >
                {t('remove')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {panel === 'reply' ? (
          <CommentComposer
            csrf={csrf}
            productId={productId}
            maxLength={maxLength}
            parentId={comment.id}
            onDone={() => setPanel(null)}
          />
        ) : null}
        {panel === 'report' ? (
          <ReportForm comment={comment} csrf={csrf} reasons={reportReasons} />
        ) : null}
        {panel === 'remove' ? (
          <RemoveForm comment={comment} csrf={csrf} productId={productId} />
        ) : null}
      </article>

      {children.length === 0 ? null : (
        <ol
          className="ml-4 flex flex-col gap-2 border-l border-border pl-4"
          aria-label={t('repliesLabel')}
        >
          {children.map((child) => (
            <CommentItem
              key={child.id}
              comment={child}
              replies={replies}
              csrf={csrf}
              productId={productId}
              maxLength={maxLength}
              signedIn={signedIn}
              reportReasons={reportReasons}
              locale={locale}
            />
          ))}
        </ol>
      )}
    </li>
  );
}

/* ------------------------------------------------------------------ actions */

function LikeButton({
  comment,
  csrf,
  signedIn,
}: {
  readonly comment: ProductComment;
  readonly csrf: string;
  readonly signedIn: boolean;
}): React.JSX.Element {
  const t = useTranslations('products.comments');
  const [liked, setLiked] = useState(comment.likedByViewer);
  const [count, setCount] = useState(comment.likeCount);
  const [pending, startTransition] = useTransition();

  const press = (): void => {
    const was = liked;
    // Optimistic, reverted on refusal; the count is the server's when it answers.
    setLiked(!was);
    setCount((n) => Math.max(0, n + (was ? -1 : 1)));
    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('commentId', comment.id);
    form.set('liked', String(was));
    startTransition(async () => {
      const outcome = await toggleProductCommentLike(undefined, form);
      if (outcome.ok) {
        setCount(outcome.data.likeCount);
        return;
      }
      setLiked(was);
      setCount(comment.likeCount);
    });
  };

  return (
    <Button
      size="sm"
      variant="ghost"
      aria-pressed={liked}
      disabled={!signedIn || pending}
      onClick={press}
      aria-label={t('likeLabel', { n: count })}
    >
      <Icon name="heart" />
      {count}
    </Button>
  );
}

function DeleteButton({
  comment,
  csrf,
  productId,
}: {
  readonly comment: ProductComment;
  readonly csrf: string;
  readonly productId: string;
}): React.JSX.Element {
  const t = useTranslations('products.comments');
  const { result, pending, formProps } = useKeptForm(deleteProductComment);
  return (
    <form {...formProps} className="inline-flex flex-col">
      <CsrfField token={csrf} />
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="commentId" value={comment.id} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        {t('delete')}
      </Button>
      <FormError result={result} />
    </form>
  );
}

function ReportForm({
  comment,
  csrf,
  reasons,
}: {
  readonly comment: ProductComment;
  readonly csrf: string;
  readonly reasons: readonly ApiReportReason[];
}): React.JSX.Element {
  const t = useTranslations('products.comments');
  const id = useId();
  const { result, pending, formProps } = useKeptForm(reportProductComment);

  if (result?.ok === true) return <FormSuccess>{t('reported')}</FormSuccess>;

  return (
    <form {...formProps} className="flex flex-col gap-2" noValidate>
      <CsrfField token={csrf} />
      <input type="hidden" name="commentId" value={comment.id} />
      <Select
        name="reason"
        label={t('reportReason')}
        options={[
          { value: '', label: t('chooseReason') },
          ...reasons.map((reason) => ({ value: reason.key, label: reason.label })),
        ]}
        defaultValue=""
      />
      {errorFor(result, 'reason') === undefined ? null : (
        <p className="text-sm text-danger">{errorFor(result, 'reason')}</p>
      )}
      <label htmlFor={id} className="text-sm font-medium">
        {t('reportNote')}
      </label>
      <textarea id={id} name="note" rows={2} maxLength={1000} className={TEXTAREA} />
      <FormError result={result} />
      <Button type="submit" size="sm" loading={pending} className="self-start">
        {t('reportSubmit')}
      </Button>
    </form>
  );
}

function RemoveForm({
  comment,
  csrf,
  productId,
}: {
  readonly comment: ProductComment;
  readonly csrf: string;
  readonly productId: string;
}): React.JSX.Element {
  const t = useTranslations('products.comments');
  const id = useId();
  const { result, pending, formProps } = useKeptForm(removeProductComment);

  return (
    <form {...formProps} className="flex flex-col gap-2" noValidate>
      <CsrfField token={csrf} />
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="commentId" value={comment.id} />
      <label htmlFor={id} className="text-sm font-medium">
        {t('removeReason')}
      </label>
      <textarea id={id} name="reason" rows={2} maxLength={1000} className={TEXTAREA} />
      {errorFor(result, 'reason') === undefined ? null : (
        <p className="text-sm text-danger">{errorFor(result, 'reason')}</p>
      )}
      <FormError result={result} />
      <Button type="submit" size="sm" variant="danger" loading={pending} className="self-start">
        {t('removeSubmit')}
      </Button>
    </form>
  );
}

/**
 * A day in UTC with explicit fields: the same string on the server and in the
 * browser (no hydration mismatch), and no `dateStyle` beside a time-zone option,
 * which `Intl.DateTimeFormat` refuses (TASK-101h).
 */
function formatDay(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso));
}
