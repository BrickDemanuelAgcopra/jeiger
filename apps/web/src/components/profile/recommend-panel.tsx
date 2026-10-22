'use client';

/**
 * "Recommend to a friend" — the sharer's control (`PROF-6`, feature map §2
 * row 22; P87e, over P87d's API; ADR-109).
 *
 * ## The link is shown once
 *
 * `POST /profiles/:userId/recommendations` is the only answer that ever
 * carries the URL — the row keeps a SHA-256 — so the panel shows it from the
 * create's own result, says it will not be shown again, and never re-reads it.
 * `ShareDatePanel` established the shape at P72; the difference is that a
 * recommendation is **single-use**, so a second friend needs a second press
 * and both links keep working (PRD §12 q674).
 *
 * ## Two surfaces of one link
 *
 * The API answers `url` (`https://…/r?t=…`, which universal-links into the
 * app) and `appUrl` (`jeiger://r?t=…`). The web offers the first: it is the
 * one that works in a message to somebody who has not installed anything, and
 * it opens the app for somebody who has. The `appUrl` is what the phone hands
 * its share sheet, which is `apps/mobile`'s business rather than this one's.
 *
 * Nothing here decides **whether** the profile may be recommended: the
 * subject's own `allowProfileSharing` is the API's answer, and it arrives as
 * `sharing_off` — worded rather than hidden, because the sharer can already
 * see the profile and a 404 would teach them nothing.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { ProfileRecommendationCreated } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { IDLE, type ActionResult } from '@/actions/action-result';
import { recommendProfile } from '@/actions/recommendation.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { isKnownRefusal } from '@/lib/refusal-copy';
import { RECOMMEND_REFUSALS, SENT_RECOMMENDATIONS_PATH } from '@/lib/recommendation-view';

export function RecommendPanel({
  csrf,
  userId,
  displayName,
  mine,
}: {
  readonly csrf: string;
  /** Whose profile this is. The subject, not the sharer. */
  readonly userId: string;
  readonly displayName: string;
  /**
   * Whether this is the viewer's own profile.
   *
   * §2's Consumer column is "Share", which in the source product is how you
   * hand out your own, and the sharing switch is the **subject's** either way
   * — so sharing yourself is your own switch (PRD §12 q677). Only the wording
   * differs: "Ada decides whether their profile may be shared" is a strange
   * thing to tell Ada.
   */
  readonly mine: boolean;
}): React.JSX.Element {
  const t = useTranslations('profile.recommend');
  const [created, action, minting] = useActionState<
    ActionResult<ProfileRecommendationCreated> | undefined,
    FormData
  >(recommendProfile, IDLE);
  const [copied, setCopied] = useState(false);

  const link = created?.ok === true ? created.data.url : null;

  return (
    <section className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')} data-testid="recommend-panel">
      {link === null ? (
        <form action={action} className="flex flex-col gap-2">
          <CsrfField token={csrf} />
          <input type="hidden" name="userId" value={userId} />
          <Button
            type="submit"
            variant="secondary"
            loading={minting}
            data-testid="recommend-button"
          >
            {t('button')}
          </Button>
          <p className="type-caption text-foreground-muted">
            {mine ? t('hintMine') : t('hint', { name: displayName })}
          </p>
          <Refusal result={created} />
        </form>
      ) : (
        <div className="flex flex-col gap-2" data-testid="recommend-link">
          <p className="type-body-sm text-foreground">
            {mine ? t('readyMine') : t('ready', { name: displayName })}
          </p>
          {/*
            Read-only rather than a paragraph of text: it selects on focus, it
            can be copied with the keyboard, and it does not wrap a 43-character
            token across three lines. It is not a form field — nothing here
            submits it.
          */}
          <input
            type="text"
            readOnly
            value={link}
            aria-label={t('linkLabel')}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-md border border-border bg-surface-muted px-3 py-2 font-mono text-xs"
            data-testid="recommend-url"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(link)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false));
              }}
              data-testid="recommend-copy"
            >
              {t('copy')}
            </Button>
            {copied ? (
              <output className="type-caption text-foreground-muted">{t('copied')}</output>
            ) : null}
          </div>
          <p className="type-caption text-foreground-muted">{t('once')}</p>
          <a
            href={SENT_RECOMMENDATIONS_PATH}
            className="type-caption text-link underline underline-offset-2"
          >
            {t('sentLink')}
          </a>
        </div>
      )}
    </section>
  );
}

/** The API's reason, worded where this app knows it; its own sentence otherwise. */
function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('profile.recommend');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(RECOMMEND_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
    >
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}
