/**
 * The event's share QR on its page (TASK-174 · `EVT-13`; PRD §12 q1282): the
 * code of the page's own public link — never a token — with SVG and PNG
 * downloads. Drawn only when the API answered one for this viewer.
 */

import { getTranslations } from 'next-intl/server';
import { Button, Icon } from '@jeiger/ui';

export async function EventShareQr({
  eventId,
}: {
  readonly eventId: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('events.page.shareQr');
  const base = `/api/events/${encodeURIComponent(eventId)}`;
  return (
    <figure className="flex flex-wrap items-center gap-4" data-testid="event-share-qr">
      {/* eslint-disable-next-line @next/next/no-img-element -- a same-origin SVG the API drew; nothing to optimise. */}
      <img
        src={`${base}/qr.svg`}
        alt={t('alt')}
        width={128}
        height={128}
        className="rounded-md bg-white p-1"
      />
      <figcaption className="flex flex-col gap-2">
        <span className="text-sm">{t('caption')}</span>
        <span className="flex flex-wrap gap-2">
          <Button asChild variant="secondary" size="sm">
            <a href={`${base}/qr.png`} download="event-qr.png">
              <Icon name="qr-code" />
              {t('png')}
            </a>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <a href={`${base}/qr.svg`} download="event-qr.svg">
              <Icon name="qr-code" />
              {t('svg')}
            </a>
          </Button>
        </span>
      </figcaption>
    </figure>
  );
}
