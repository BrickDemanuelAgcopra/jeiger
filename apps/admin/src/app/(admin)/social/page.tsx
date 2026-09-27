/**
 * Social (feature map §19, §40 ▸ Social; P95 · TASK-095).
 *
 * Messages, friends, followers and blocks as rules and flags — never as lists
 * of who is connected to whom (`lib/social-consoles.ts` says why). Calls are
 * `SOC-3`'s, TASK-104.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Social' };

export default async function SocialPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/social"
      description="The rules of messaging, friends, follows and blocks, and the cases filed about them. Nothing here lists anybody's conversations or connections: reading a conversation is the Support Console's audited read, with a reason."
    />
  );
}
