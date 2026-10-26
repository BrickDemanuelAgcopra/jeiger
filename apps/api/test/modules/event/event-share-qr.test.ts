/**
 * The event's share QR (TASK-174 · `EVT-13`; PRD §12 q1282): it encodes the
 * configured site's `/events/<id>` and nothing else, for whoever may see a
 * non-draft event while `event_share_qr` is on.
 */

import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import {
  EventShareQrService,
  SHARE_QR_PNG_SIZE,
  shareQrSvg,
} from '../../../src/modules/event/share-qr/event-share-qr.service.js';

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

function service(options: { on?: boolean; status?: string; refuse?: boolean } = {}) {
  const loadVisible = vi.fn(async () => {
    if (options.refuse === true) throw new EventRejectedError('not_found', 'No such event.');
    return { status: options.status ?? 'published' };
  });
  return {
    loadVisible,
    qr: new EventShareQrService(
      { loadVisible } as never,
      { isOn: async () => options.on ?? true } as never,
      { get: async () => 'https://jeiger.com' } as never,
    ),
  };
}

describe('EventShareQrService', () => {
  it('encodes the event’s public link and nothing else', async () => {
    const { qr } = service();
    expect(await qr.shareUrl(EVENT)).toBe(`https://jeiger.com/events/${EVENT}`);
    const svg = (await qr.render(null, EVENT, 'svg'))?.toString('utf8');
    expect(svg).toBe(shareQrSvg(`https://jeiger.com/events/${EVENT}`));
    // A different payload is a different code — the comparison above means something.
    expect(svg).not.toBe(shareQrSvg(`https://jeiger.com/events/${EVENT}?t=x`));
  });

  it('draws a square 1024 px PNG with a white quiet zone', async () => {
    const png = await service().qr.render(null, EVENT, 'png');
    expect(png?.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height]).toEqual([SHARE_QR_PNG_SIZE, SHARE_QR_PNG_SIZE]);
    const { data } = await sharp(png)
      .extract({ left: 0, top: 0, width: 4, height: 4 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data].every((byte) => byte === 255)).toBe(true);
  });

  it('asks about the viewer, and draws nothing for a draft, a refusal or while off', async () => {
    const asked = service();
    await asked.qr.render('viewer-1', EVENT, 'svg');
    expect(asked.loadVisible).toHaveBeenCalledWith('viewer-1', EVENT);
    expect(await service({ status: 'draft' }).qr.render(null, EVENT, 'svg')).toBeUndefined();
    expect(await service({ refuse: true }).qr.render(null, EVENT, 'svg')).toBeUndefined();
    expect(await service({ on: false }).qr.render(null, EVENT, 'svg')).toBeUndefined();
  });
});
