/**
 * `/legal/:kind` — the current terms, privacy policy, community guidelines or
 * safety policy (P90b · `CMS-1`; feature map §35 row 3; ADR-116 §5).
 *
 * Public (`lib/routes.ts`): a policy that could only be read after agreeing to
 * it would not be much of one. Read through a `"use cache"` scope tagged
 * `cms:legal:<kind>`, so a publish is here as soon as the push arrives — and
 * the push expires it outright (`{ expire: 0 }`) rather than serving the old
 * text once more, because the next reader may be about to accept it.
 *
 * An unknown kind is `notFound()` without asking the API; a known kind that
 * was never published is a sentence.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { LegalDocumentArticle, LegalNotPublished } from '@/components/cms/legal-document';
import { legalKindOf } from '@/lib/cms-view';
import { cmsMetadata } from '@/lib/server/cms-metadata';
import { cmsLocale, legalDocument } from '@/lib/server/cms';

interface PageProps {
  readonly params: Promise<{ kind: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const kind = legalKindOf((await params).kind);
  const document = kind === null ? null : await legalDocument(kind, await cmsLocale());
  if (document === null) return { robots: { index: false, follow: false } };
  return cmsMetadata({
    title: document.title,
    seoTitle: document.seo.title,
    description: document.seo.description,
  });
}

export default async function LegalPage({ params }: PageProps): Promise<React.JSX.Element> {
  const kind = legalKindOf((await params).kind);
  if (kind === null) notFound();
  const document = await legalDocument(kind, await cmsLocale());
  return document === null ? <LegalNotPublished /> : <LegalDocumentArticle document={document} />;
}
