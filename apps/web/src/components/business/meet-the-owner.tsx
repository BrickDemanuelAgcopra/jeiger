/**
 * "Meet the owner" on a business page (TASK-325 · `PAGE-2`; feature map §7).
 *
 * Part of the Branded profile, so the page draws it only while the listing's
 * plan includes branding — the page decides that from `upgrades.branding`, the
 * API's answer on the **owner's** plan. The owner's words are rendered as text
 * (React escapes them); the photograph is one of the listing's own, resolved
 * like every other picture and not drawn at all while it is unapproved or
 * marked sensitive.
 */

import type { ResolvedImage } from '@/lib/server/media';
import { glassPanel } from '@/lib/glass';

export function MeetTheOwner({
  heading,
  owner,
  photo,
}: {
  readonly heading: string;
  readonly owner: {
    readonly name: string;
    readonly role?: string | null | undefined;
    readonly bio?: string | null | undefined;
  };
  readonly photo: ResolvedImage | undefined;
}): React.JSX.Element {
  return (
    <section
      aria-labelledby="owner-heading"
      className={glassPanel('flex flex-col gap-3 p-5')}
      data-slot="meet-the-owner"
    >
      <h2 id="owner-heading" className="type-h3">
        {heading}
      </h2>
      <div className="flex items-start gap-4">
        {photo === undefined || photo.sensitive ? null : (
          <img
            src={photo.url}
            srcSet={photo.srcSet}
            sizes="64px"
            alt=""
            width={64}
            height={64}
            loading="lazy"
            decoding="async"
            className="size-16 shrink-0 rounded-full object-cover"
          />
        )}
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium">{owner.name}</p>
          {owner.role == null || owner.role.length === 0 ? null : (
            <p className="text-sm text-foreground-muted">{owner.role}</p>
          )}
          {owner.bio == null || owner.bio.length === 0 ? null : (
            <p className="whitespace-pre-line text-sm">{owner.bio}</p>
          )}
        </div>
      </div>
    </section>
  );
}
