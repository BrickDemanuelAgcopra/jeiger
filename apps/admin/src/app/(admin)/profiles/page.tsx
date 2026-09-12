/**
 * Profiles (feature map §40 ▸ Profiles).
 *
 * The four nodes are three tables and one config family — `profile_fields`, `topics`, `catalog_items` and the `media.*` keys — joined by being the answer to "what may somebody put on a profile".
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Profiles' };

export default async function ProfilesPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/profiles"
      description="What a profile may contain: the field catalogue and its limits, the interest and topic taxonomy, the prompt and Opening Move catalogues, and the media rules."
    />
  );
}
