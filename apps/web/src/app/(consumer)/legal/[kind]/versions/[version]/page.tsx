/**
 * `/legal/:kind/versions/:version` — any published version of a legal
 * document, the text somebody accepted (P90b · `CMS-1`; ADR-116 §5).
 *
 * Revisions are append-only, so this page always says what the version said.
 * An old version is `noindex`: a search engine should send people to the
 * current text, not to one it replaced.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { LegalDocumentArticle } from '@/components/cms/legal-document';
import { legalKindOf, legalVersionOf } from '@/lib/cms-view';
import { cmsMetadata } from '@/lib/server/cms-metadata';
import { cmsLocale, legalDocumentVersion } from '@/lib/server/cms';

interface PageProps {
  readonly params: Promise<{ kind: string; version: string }>;
}

async function read(params: PageProps['params']) {
  const { kind: kindSegment, version: versionSegment } = await params;
  const kind = legalKindOf(kindSegment);
  const version = legalVersionOf(versionSegment);
  if (kind === null || version === null) return null;
  return legalDocumentVersion(kind, version, await cmsLocale());
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const document = await read(params);
  if (document === null) return { robots: { index: false, follow: false } };
  return cmsMetadata({
    title: document.title,
    seoTitle: document.seo.title,
    description: document.seo.description,
    noindex: document.superseded,
  });
}

export default async function LegalVersionPage({ params }: PageProps): Promise<React.JSX.Element> {
  const document = await read(params);
  if (document === null) notFound();
  return <LegalDocumentArticle document={document} />;
}
