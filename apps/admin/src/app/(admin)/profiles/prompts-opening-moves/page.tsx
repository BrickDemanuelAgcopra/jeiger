/**
 * Profiles ▸ Prompts & Opening Moves (`PROF-3`, `TAX-4`, feature map §35, §40).
 *
 * The profile-facing content catalogues: the prompts somebody answers, the
 * photo prompts, the interests and qualities they pick from, the causes they
 * care about, the question game, and `PROF-3`'s Opening Moves — which are the
 * one catalogue with a *mandatory* consumer, in Canada.
 *
 * The screen offers only the catalogues a profile draws from. Report reasons
 * and the two review-feedback taxonomies are the same table and the same
 * editor, and they live under Trust & Safety and Content, where somebody
 * looking for them would go.
 */

import type { Metadata } from 'next';
import { isContentCatalog, type ContentCatalog } from '@jeiger/contracts';

import { PageHeader } from '@/components/panel';
import { CatalogScreen } from '@/components/profiles/catalog-screen';

export const metadata: Metadata = { title: 'Prompts & Opening Moves' };

/** The profile-facing subset of `CONTENT_CATALOGS`. */
const PROFILE_CATALOGS = [
  'prompts',
  'photo_prompts',
  'opening_moves',
  'interests',
  'qualities',
  'causes',
  'looking_to',
  'question_game',
] as const satisfies readonly ContentCatalog[];

export default async function PromptsOpeningMovesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const asked = one(params['catalog']);
  const catalog: ContentCatalog =
    asked !== undefined && isContentCatalog(asked) && PROFILE_CATALOGS.includes(asked as never)
      ? asked
      : PROFILE_CATALOGS[0];

  return (
    <>
      <PageHeader
        title="Prompts & Opening Moves"
        description="The copy somebody picks from when they fill in a profile. Every catalogue ships empty — a key is stable because stored answers reference it, and a translation is a second row with the same key."
      />
      <CatalogScreen
        catalog={catalog}
        locale={one(params['locale']) ?? 'en'}
        offered={PROFILE_CATALOGS}
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
