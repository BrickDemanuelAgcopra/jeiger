/**
 * CMS ▸ Homepage, Landing Pages, Featured Content, Help/FAQ, Legal, Navigation
 * and SEO (feature map §35, §40; P90c · TASK-090c). Each node is one row of
 * `CMS_CONSOLES`; this route resolves the row and draws its list, and an
 * unknown segment is the not-found page rather than an invented console.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { CmsListScreen } from '@/components/cms/cms-screens';
import { cmsConsoleAt } from '@/lib/cms-consoles';

type Params = Promise<{ readonly node: string }>;

export async function generateMetadata({ params }: { readonly params: Params }): Promise<Metadata> {
  const entry = cmsConsoleAt(`/cms/${(await params).node}`);
  return { title: entry === undefined ? 'Not found' : `CMS · ${entry.label}` };
}

export default async function CmsNodePage({
  params,
  searchParams,
}: {
  readonly params: Params;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const entry = cmsConsoleAt(`/cms/${(await params).node}`);
  if (entry === undefined) notFound();
  return <CmsListScreen entry={entry} params={await searchParams} />;
}
