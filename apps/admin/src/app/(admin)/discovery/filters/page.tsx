/**
 * Discovery ▸ Filters (`SRCH-3`; feature map §5 rows "Filters, business":
 * "Filter definitions mapped to attributes" and "Filters, events/groups":
 * "Filter config"; P95 · TASK-095).
 *
 * A business filter **is** a taxonomy attribute with a `filterMapping`, so its
 * editor is Businesses ▸ Categories/Services/Amenities/Attributes and a second
 * editor here would be a second definition of one filter. What is left to
 * Discovery is the radius and the event time-of-day bands.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { DISCOVERY_CONSOLES } from '@/lib/discovery-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Filters' };

export default async function FiltersPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);

  return (
    <>
      <PageHeader
        title="Filters"
        description="Which filters a search offers, how far a place filter reaches, and what morning, afternoon and evening mean for events."
      />
      <Panel title="Where a filter is defined">
        <p className="text-sm text-foreground-muted">
          Every business filter — amenities, price, cuisine, accessibility — is an attribute with a
          filter mapping, defined once at{' '}
          <EditorLink href="/businesses/categories-services-amenities-attributes">
            Businesses ▸ Categories/Services/Amenities/Attributes
          </EditorLink>{' '}
          and offered by <Key>GET /search/filters</Key> for whatever the search narrowed to. The
          rows below are the rest: the default and largest radius a search may ask for, and the
          event time-of-day bands, each per region.
        </p>
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={DISCOVERY_CONSOLES.filters.keys}
        emptyMessage="The filter rows are not in the catalogue this API serves."
      />
    </>
  );
}
