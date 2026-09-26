/** One CMS document: its editor and its revisions (P90c · TASK-090c). */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { CmsDocumentScreen } from '@/components/cms/cms-screens';
import { cmsConsoleAt } from '@/lib/cms-consoles';

export const metadata: Metadata = { title: 'CMS · Document' };

export default async function CmsDocumentPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly node: string; readonly documentId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { node, documentId } = await params;
  const entry = cmsConsoleAt(`/cms/${node}`);
  if (entry === undefined) notFound();
  return <CmsDocumentScreen entry={entry} id={documentId} params={await searchParams} />;
}
