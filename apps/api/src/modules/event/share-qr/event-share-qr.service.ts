/**
 * An event's share QR (TASK-174 · `EVT-13`; PRD §12 q1282).
 *
 * It encodes **only** `notification.web_base_url` + `/events/<id>` — the link
 * anybody may already share — never a token, an invitation link or a query
 * string; the attendee code's error correction (`M`) with a four-module quiet
 * zone drawn into the image. Drawn for whoever may see the event
 * (`EventAccess.loadVisible`, the same answer the event page gets), while
 * `event_share_qr` is on.
 *
 * SVG is the matrix as one path (`qrPathData`); PNG is that SVG rasterised by
 * sharp at 1024 px, nearest-neighbour so the modules stay square.
 */

import { Injectable } from '@nestjs/common';
import { ATTENDEE_QR_ECC, qrPathData } from '@jeiger/contracts';
import sharp from 'sharp';
import { encode } from 'uqr';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventRejectedError } from '../event-errors.js';

/** The quiet zone, in modules (ISO/IEC 18004 asks for four). */
export const SHARE_QR_QUIET_ZONE = 4;
export const SHARE_QR_PNG_SIZE = 1024;

export type ShareQrFormat = 'svg' | 'png';

@Injectable()
export class EventShareQrService {
  constructor(
    private readonly access: EventAccess,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
  ) {}

  /** The share URL a QR encodes. */
  async shareUrl(eventId: string): Promise<string> {
    return new URL(
      `/events/${encodeURIComponent(eventId)}`,
      await this.config.get('notification.web_base_url', {}),
    ).toString();
  }

  /** The QR, or `undefined` when there is nothing this viewer may be shown. */
  async render(
    viewerId: string | null,
    eventId: string,
    format: ShareQrFormat,
  ): Promise<Buffer | undefined> {
    if (!(await this.flags.isOn('event_share_qr'))) return undefined;
    try {
      const event = await this.access.loadVisible(viewerId, eventId);
      if (event.status === 'draft') return undefined;
    } catch (error) {
      if (error instanceof EventRejectedError) return undefined;
      throw error;
    }
    const svg = shareQrSvg(await this.shareUrl(eventId));
    if (format === 'svg') return Buffer.from(svg, 'utf8');
    return sharp(Buffer.from(svg, 'utf8'), { density: 300 })
      .resize(SHARE_QR_PNG_SIZE, SHARE_QR_PNG_SIZE, { kernel: 'nearest' })
      .png()
      .toBuffer();
  }
}

/** A standalone SVG of `text`'s QR: black modules on white, the quiet zone included. */
export function shareQrSvg(text: string): string {
  const qr = encode(text, { ecc: ATTENDEE_QR_ECC, border: 0 });
  const size = qr.size + SHARE_QR_QUIET_ZONE * 2;
  const path = qrPathData(qr.data);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${String(-SHARE_QR_QUIET_ZONE)} ` +
    `${String(-SHARE_QR_QUIET_ZONE)} ${String(size)} ${String(size)}" ` +
    `width="${String(size * 8)}" height="${String(size * 8)}" shape-rendering="crispEdges">` +
    `<rect x="${String(-SHARE_QR_QUIET_ZONE)}" y="${String(-SHARE_QR_QUIET_ZONE)}" ` +
    `width="${String(size)}" height="${String(size)}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#000000"/></svg>`
  );
}
