/**
 * P49's third acceptance criterion: **the `.ics` validates with an iCal parser**
 * (`EVT-9`).
 *
 * Every document here is parsed by `ical.js` (Mozilla's RFC 5545 implementation)
 * and read back through its component model, so the assertions are about what a
 * calendar client would see, not about the bytes. The byte-level rules the writer
 * exists for are pinned as well: CRLF only, no line over 75 octets, a fold never
 * inside a multi-byte character, and the four TEXT escapes.
 */

import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';

import {
  escapeText,
  foldLine,
  formatUtc,
  writeIcs,
  type IcsEvent,
} from '../../../src/modules/event/calendar/ics/ics-writer.js';

const EVENT: IcsEvent = {
  uid: 'eeeeeeee-0000-4000-8000-000000000001@jeiger.app',
  startsAt: new Date('2026-10-31T18:00:00Z'),
  endsAt: new Date('2026-10-31T20:00:00Z'),
  updatedAt: new Date('2026-09-14T08:30:00Z'),
  summary: 'Bake-off; round 2, finals',
  description: 'Bring an apron.\nDoors at 18:45 — ask for "Café Zoë".',
  location: 'Kastanienallee 1, Berlin',
  url: 'https://jeiger.app/events/eeeeeeee-0000-4000-8000-000000000001',
  status: 'CONFIRMED',
};

function parse(text: string) {
  const component = new ICAL.Component(ICAL.parse(text));
  return {
    calendar: component,
    events: component.getAllSubcomponents('vevent').map((vevent) => new ICAL.Event(vevent)),
  };
}

describe('the .ics document (EVT-9 acceptance: validates with an iCal parser)', () => {
  it('parses as a VCALENDAR with the required properties', () => {
    const text = writeIcs({
      productId: '-//JEIGER//Events//EN',
      name: 'My JEIGER events',
      generatedAt: new Date('2026-09-14T09:00:00Z'),
      events: [EVENT],
    });
    const { calendar, events } = parse(text);

    expect(calendar.name).toBe('vcalendar');
    expect(calendar.getFirstPropertyValue('version')).toBe('2.0');
    expect(calendar.getFirstPropertyValue('prodid')).toBe('-//JEIGER//Events//EN');
    expect(calendar.getFirstPropertyValue('x-wr-calname')).toBe('My JEIGER events');
    expect(events).toHaveLength(1);

    const [event] = events;
    expect(event?.uid).toBe(EVENT.uid);
    expect(event?.summary).toBe('Bake-off; round 2, finals');
    expect(event?.description).toBe('Bring an apron.\nDoors at 18:45 — ask for "Café Zoë".');
    expect(event?.location).toBe('Kastanienallee 1, Berlin');
    expect(event?.startDate.toJSDate().toISOString()).toBe('2026-10-31T18:00:00.000Z');
    expect(event?.endDate.toJSDate().toISOString()).toBe('2026-10-31T20:00:00.000Z');
    expect(event?.startDate.zone.tzid).toBe('UTC');
    expect(event?.sequence).toBeGreaterThan(0);

    const vevent = event?.component;
    expect(vevent?.getFirstPropertyValue('dtstamp')?.toString()).toBe('2026-09-14T09:00:00Z');
    expect(vevent?.getFirstPropertyValue('status')).toBe('CONFIRMED');
    expect(vevent?.getFirstPropertyValue('url')).toBe(EVENT.url);
  });

  it('marks a cancelled event and a transparent one', () => {
    const text = writeIcs({
      productId: '-//JEIGER//Events//EN',
      generatedAt: new Date(),
      events: [
        { ...EVENT, status: 'CANCELLED' },
        { ...EVENT, uid: 'second@jeiger.app', status: 'TENTATIVE', transparent: true },
      ],
    });
    const { events } = parse(text);
    expect(events.map((event) => event.component.getFirstPropertyValue('status'))).toEqual([
      'CANCELLED',
      'TENTATIVE',
    ]);
    expect(events[1]?.component.getFirstPropertyValue('transp')).toBe('TRANSPARENT');
  });

  it('parses an empty feed', () => {
    const { calendar, events } = parse(
      writeIcs({ productId: '-//JEIGER//Events//EN', generatedAt: new Date(), events: [] }),
    );
    expect(calendar.getFirstPropertyValue('version')).toBe('2.0');
    expect(events).toEqual([]);
  });

  it('round-trips a very long, multi-byte description through folding', () => {
    const description = `${'Zoë 🎂 naïve café — '.repeat(40)}end`;
    const text = writeIcs({
      productId: '-//JEIGER//Events//EN',
      generatedAt: new Date(),
      events: [{ ...EVENT, description }],
    });
    expect(parse(text).events[0]?.description).toBe(description);

    const encoder = new TextEncoder();
    const lines = text.split('\r\n');
    expect(lines.at(-1)).toBe('');
    for (const line of lines) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
      // No lone surrogate or broken sequence: every line is valid UTF-8 on its own.
      expect(new TextDecoder('utf-8', { fatal: true }).decode(encoder.encode(line))).toBe(line);
    }
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('leaves out a URL that is not http(s)', () => {
    const text = writeIcs({
      productId: '-//JEIGER//Events//EN',
      generatedAt: new Date(),
      events: [{ ...EVENT, url: 'javascript:alert(1)' }],
    });
    expect(text).not.toContain('javascript');
    expect(parse(text).events[0]?.component.getFirstPropertyValue('url')).toBeNull();
  });

  it('cannot be broken out of by a newline in a field', () => {
    const text = writeIcs({
      productId: '-//JEIGER//Events//EN',
      generatedAt: new Date(),
      events: [{ ...EVENT, summary: 'Hi\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:injected' }],
    });
    const { events } = parse(text);
    expect(events).toHaveLength(1);
    expect(events[0]?.summary).toBe('Hi\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:injected');
  });
});

describe('the primitives', () => {
  it('escapes the four TEXT specials and drops control characters', () => {
    expect(escapeText('a\\b;c,d\ne\r\nf')).toBe('a\\\\b\\;c\\,d\\ne\\nf');
  });

  it('writes UTC basic format', () => {
    expect(formatUtc(new Date('2027-03-14T07:30:05.999Z'))).toBe('20270314T073005Z');
  });

  it('folds at 75 octets with a leading space', () => {
    const folded = foldLine(`DESCRIPTION:${'x'.repeat(200)}`);
    const lines = folded.split('\r\n');
    expect(lines[0]).toHaveLength(75);
    expect(lines.slice(1).every((line) => line.startsWith(' ') && line.length <= 75)).toBe(true);
    expect(lines.map((line, index) => (index === 0 ? line : line.slice(1))).join('')).toBe(
      `DESCRIPTION:${'x'.repeat(200)}`,
    );
  });
});
