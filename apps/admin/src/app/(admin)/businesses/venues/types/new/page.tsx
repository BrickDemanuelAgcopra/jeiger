/**
 * Businesses ▸ Venues ▸ New venue type (TASK-240, PRD TAX-5, q1347).
 *
 * A sub-page of the Venues node, which already owns the subject; §40 gives a
 * venue type no node of its own. Drawn only for `permission.taxonomy.edit`,
 * the key `POST /admin/venue-types` asks; the action asks it again.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { VenueTypeForm } from '@/components/taxonomy/venue-type-form';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listCategories } from '@/lib/server/taxonomy';
import { VENUES_PATH } from '@/lib/venue-types';

export const metadata: Metadata = { title: 'New venue type' };

export default async function NewVenueTypePage(): Promise<React.JSX.Element> {
  const [session, categories] = await Promise.all([
    currentSession(),
    listCategories({ kind: 'business' }),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.taxonomy.edit');

  return (
    <>
      <PageHeader
        title="New venue type"
        description="A kind of place a venue can be — a pickleball court, a function room — with what the venue states about its facility and what an organizer chooses for one event."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={VENUES_PATH as Route}>
          Back to Venues
        </Link>
      </p>
      <Panel title="Venue type">
        {!canEdit ? (
          <p className="text-sm text-foreground-muted">
            Creating a venue type needs permission.taxonomy.edit, which you do not hold.
          </p>
        ) : categories.ok ? (
          <VenueTypeForm categories={categories.data} csrfField={<CsrfField />} />
        ) : (
          <ReadNotice reason={categories.reason} />
        )}
      </Panel>
    </>
  );
}
