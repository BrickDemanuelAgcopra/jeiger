'use client';

/**
 * The announcements live now for this viewer (P90b · `CMS-1`; §35 row 6's
 * in-app half).
 *
 * The API decided which ones this viewer sees — window, visibility rule,
 * language — and the layout read them per request (never cached: they depend
 * on who is asking). This component only remembers which ones the viewer
 * dismissed.
 *
 * ## A dismissal is a convenience, kept in this browser
 *
 * Keyed on the announcement's `key` **and** `version`, so an edited
 * announcement shows again (`announcementDismissKey`). It lives in
 * `localStorage` through `definePreference`, which reads it with
 * `useSyncExternalStore` — the server renders every banner, the client hides
 * the dismissed ones after hydrating, and both sides agree on the first paint.
 * A private window that refuses storage still honours the dismissal for the
 * page's lifetime. Nothing about it reaches the server, which is right: it
 * decides nothing, and a dismissal that followed somebody across devices would
 * be a record of what they had read.
 */

import { useTranslations } from 'next-intl';
import type { CmsAnnouncementTone, CmsAnnouncementView } from '@jeiger/contracts';
import { buttonVariants } from '@jeiger/ui';

import { CmsLink } from '@/components/cms/cms-link';
import { announcementDismissKey } from '@/lib/cms-view';
import { definePreference, type Preference } from '@/lib/client/preference';

const dismissals = new Map<string, Preference>();

function dismissalOf(key: string, version: number): Preference {
  const storageKey = announcementDismissKey(key, version);
  let preference = dismissals.get(storageKey);
  if (preference === undefined) {
    preference = definePreference(storageKey);
    dismissals.set(storageKey, preference);
  }
  return preference;
}

const TONE_CLASSES: Readonly<Record<CmsAnnouncementTone, string>> = {
  info: 'border-info bg-info-soft',
  promotion: 'border-brand bg-brand-soft',
  warning: 'border-warning bg-warning-soft',
};

export function AnnouncementBanners({
  announcements,
}: {
  readonly announcements: readonly CmsAnnouncementView[];
}): React.JSX.Element | null {
  if (announcements.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {announcements.map((announcement) => (
        <AnnouncementBanner
          key={`${announcement.key}.${String(announcement.version)}`}
          announcement={announcement}
        />
      ))}
    </div>
  );
}

function AnnouncementBanner({
  announcement,
}: {
  readonly announcement: CmsAnnouncementView;
}): React.JSX.Element | null {
  const t = useTranslations('cms');
  const dismissal = dismissalOf(announcement.key, announcement.version);
  const dismissed = dismissal.use();
  if (announcement.dismissible && dismissed) return null;

  const headingId = `announcement-${announcement.key}`;
  return (
    <section
      aria-labelledby={headingId}
      data-announcement={announcement.key}
      className={`flex flex-wrap items-start justify-between gap-3 rounded-md border px-4 py-3 text-sm ${TONE_CLASSES[announcement.tone]}`}
    >
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="font-semibold">
          {announcement.title}
        </h2>
        <p className="whitespace-pre-line">{announcement.body}</p>
        {announcement.href === null ? null : (
          <CmsLink href={announcement.href} className="self-start underline underline-offset-4">
            {announcement.ctaLabel ?? t('announcementMore')}
          </CmsLink>
        )}
      </div>
      {announcement.dismissible ? (
        <button
          type="button"
          className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          aria-label={t('announcementDismiss', { title: announcement.title })}
          onClick={() => {
            dismissal.write(true);
          }}
        >
          {t('dismiss')}
        </button>
      ) : null}
    </section>
  );
}
