/**
 * The Groups section landing (feature map §10, §40).
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Groups' };

export default async function GroupsSectionPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/groups"
      description="Every group on the platform, the approval queue §10 puts in front of a reviewer, and the rules the organizers work inside. Reading is permission.community.read; approving, closing and transferring are permission.community.manage."
    />
  );
}
