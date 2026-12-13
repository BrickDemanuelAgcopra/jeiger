/**
 * "Services offered" and "Amenities and more" on a listing — TASK-291
 * (`TAX-3`, `BIZ-2`, PRD §12 q1499).
 *
 * Draws what `listingAttributeSections` (contracts) decided — the phone draws
 * the same lines — so this only lays them out: a service list as chips, each
 * amenity family as a heading over its lines, a yes/no answer as the page's
 * own words and a select answer as its options' labels. The labels are the
 * catalogue's (Yelp's English until an administrator relabels them), rendered
 * through React, so escaped.
 */

import type { ListingAttributeLine, ListingAttributeSections } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';

export interface AttributeSectionsLabels {
  readonly amenities: string;
  readonly services: string;
  readonly yes: string;
  readonly no: string;
}

function answerText(line: ListingAttributeLine, labels: AttributeSectionsLabels): string {
  switch (line.answer.kind) {
    case 'yes':
      return labels.yes;
    case 'no':
      return labels.no;
    case 'values':
      return line.answer.values.join(', ');
  }
}

export function BusinessAttributeSections({
  sections,
  labels,
}: {
  readonly sections: ListingAttributeSections;
  readonly labels: AttributeSectionsLabels;
}): React.JSX.Element | null {
  const { amenities, services } = sections;
  if (amenities.length === 0 && services.length === 0) return null;

  return (
    <>
      {services.length === 0 ? null : (
        <section
          aria-labelledby="services-offered-heading"
          className={glassPanel('flex flex-col gap-3 p-5')}
          data-slot="services-offered"
        >
          <h2 id="services-offered-heading" className="type-h3">
            {labels.services}
          </h2>
          {services.map((line) => (
            <div key={line.key} className="flex flex-col gap-2">
              {services.length > 1 ? (
                <h3 className="type-label text-foreground-muted">{line.label}</h3>
              ) : null}
              <ul className="flex flex-wrap gap-2 text-sm" aria-label={line.label}>
                {(line.answer.kind === 'values'
                  ? line.answer.values
                  : [answerText(line, labels)]
                ).map((value) => (
                  <li key={value} className="rounded-full border border-border px-3 py-1">
                    {value}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {amenities.length === 0 ? null : (
        <section
          aria-labelledby="amenities-heading"
          className={glassPanel('flex flex-col gap-4 p-5')}
          data-slot="amenities-and-more"
        >
          <h2 id="amenities-heading" className="type-h3">
            {labels.amenities}
          </h2>
          {amenities.map((section) => (
            <div key={section.key} className="flex flex-col gap-1">
              <h3 className="type-label text-foreground-muted">{section.label}</h3>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {section.lines.map((line) => (
                  <div key={line.key} className="flex justify-between gap-3">
                    <dt>{line.label}</dt>
                    <dd className="text-right text-foreground-muted">{answerText(line, labels)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
