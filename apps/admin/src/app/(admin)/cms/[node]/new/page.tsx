/** A new document on one CMS node (P90c · TASK-090c). See `components/cms/cms-screens.tsx`. */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { CmsNewScreen } from '@/components/cms/cms-screens';
import { cmsConsoleAt } from '@/lib/cms-consoles';

export const metadata: Metadata = { title: 'CMS · New document' };

export default async function CmsNewPage({
  params,
}: {
  readonly params: Promise<{ readonly node: string }>;
}): Promise<React.JSX.Element> {
  const entry = cmsConsoleAt(`/cms/${(await params).node}`);
  if (entry === undefined) notFound();
  return <CmsNewScreen entry={entry} />;
}
