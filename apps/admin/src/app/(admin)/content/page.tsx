/**
 * Content (feature map §40 ▸ Content).
 *
 * Three of §40’s seven nodes exist today. The other four name the tasks that build them rather than showing an empty table, which on a moderation console would read as "nobody has posted anything".
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Content' };

export default async function ContentPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/content"
      description="What people posted: reviews, the photo and video moderation queue, and the editorial collection slots."
    />
  );
}
