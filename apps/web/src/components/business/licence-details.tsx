/**
 * The licence behind a Verified License badge (TASK-327 · `PAGE-2`).
 *
 * A badge is a claim; these are the facts a reader can check it by with the
 * issuer. A `<details>`, so it is one tap away, costs nothing until opened and
 * works with no script. Drawn only when the API answered a licence — a badge
 * with nothing behind it draws nothing here rather than an empty box.
 */

import type { PublicLicence } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';

export function LicenceDetails({
  licence,
  labels,
  expiresOn,
}: {
  readonly licence: PublicLicence;
  readonly labels: {
    readonly heading: string;
    readonly trade: string;
    readonly issuingAuthority: string;
    readonly region: string;
    readonly number: string;
    readonly expires: string;
    readonly note: string;
  };
  /** The expiry as the page's locale writes a day, or `undefined` for none. */
  readonly expiresOn: string | undefined;
}): React.JSX.Element {
  const rows: readonly (readonly [string, string | null | undefined])[] = [
    [labels.trade, licence.trade],
    [labels.issuingAuthority, licence.issuingAuthority],
    [labels.region, licence.region],
    [labels.number, licence.number],
    [labels.expires, expiresOn],
  ];
  return (
    <details id="licence" className={glassPanel('p-5')} data-slot="licence-details">
      <summary className="type-h3 cursor-pointer">{labels.heading}</summary>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {rows.flatMap(([term, value]) =>
          value == null || value.length === 0
            ? []
            : [
                <div key={term}>
                  <dt className="text-foreground-muted">{term}</dt>
                  <dd>{value}</dd>
                </div>,
              ],
        )}
      </dl>
      <p className="mt-3 text-xs text-foreground-muted">{labels.note}</p>
    </details>
  );
}
