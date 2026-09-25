'use client';

/**
 * "We've updated our terms" — the consent prompt (P90b · `CMS-1`; ADR-116 §5).
 *
 * Drawn from `GET /me/legal`'s `needsAcceptance`: a version an editor marked
 * `requiresAcceptance` was published after this account last accepted. It
 * **informs and blocks nothing** (PRD §12 q728) — a region above the page, not
 * a modal over it — because nothing says an account that has not accepted
 * loses access, and a dialog that trapped focus would be exactly that.
 *
 * One form per document, carrying the version the person was shown; the
 * action refuses a version that stopped being current in the meantime.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import type { LegalDocumentKind } from '@jeiger/contracts';

import { acceptLegalDocument } from '@/actions/legal.actions';
import { CsrfField, FormError, SubmitButton } from '@/components/forms/form-parts';
import { CmsLink } from '@/components/cms/cms-link';
import { LEGAL_ACCEPT_FIELDS, legalPath } from '@/lib/cms-view';

export interface LegalConsentItem {
  readonly kind: LegalDocumentKind;
  readonly version: number;
  /** The document's own title, or `null` if it could not be read — the kind's label then. */
  readonly title: string | null;
  readonly changeSummary: string | null;
}

export function LegalConsent({
  items,
  csrf,
}: {
  readonly items: readonly LegalConsentItem[];
  readonly csrf: string;
}): React.JSX.Element | null {
  const t = useTranslations('cms');
  if (items.length === 0) return null;

  return (
    <section
      aria-labelledby="legal-consent-heading"
      className="flex flex-col gap-3 rounded-md border border-warning bg-warning-soft px-4 py-3 text-sm"
    >
      <h2 id="legal-consent-heading" className="font-semibold">
        {t('consentHeading')}
      </h2>
      <ul className="flex flex-col gap-3">
        {items.map((item) => (
          <li key={item.kind}>
            <ConsentRow item={item} csrf={csrf} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ConsentRow({
  item,
  csrf,
}: {
  readonly item: LegalConsentItem;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('cms');
  const [result, action] = useActionState(acceptLegalDocument, undefined);
  const title = item.title ?? t(`legalKind.${item.kind}`);

  return (
    <form action={action} className="flex flex-col gap-2" data-legal-consent={item.kind}>
      <CsrfField token={csrf} />
      <input type="hidden" name={LEGAL_ACCEPT_FIELDS.kind} value={item.kind} />
      <input type="hidden" name={LEGAL_ACCEPT_FIELDS.version} value={item.version} />
      <p>
        {t('consentBody', { title })}{' '}
        <CmsLink href={legalPath(item.kind)} className="underline underline-offset-4">
          {t('consentRead', { title })}
        </CmsLink>
      </p>
      {item.changeSummary === null ? null : (
        <p className="whitespace-pre-line text-foreground-muted">{item.changeSummary}</p>
      )}
      <FormError result={result} />
      <SubmitButton className="self-start" pendingLabel={t('consentPending')}>
        {t('consentAccept', { title })}
      </SubmitButton>
    </form>
  );
}
