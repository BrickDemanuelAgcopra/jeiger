/**
 * P49's controllers: what each decides that no service decides for it.
 *
 * - **The recurrence route validates the rule's structure with the shared zod
 *   schema** and answers a field error the form can place, before the service.
 * - **Series, online, saved, feed and integration routes** pass the caller through
 *   and map every refusal to its status (409 for a missing connection, 502 for a
 *   provider failure, 404 for a forged feed token).
 * - **The DTOs** accept a weekday as one value or a list, and a feed token only in
 *   its exact shape.
 */

import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';

import { CalendarFeedController } from '../../../src/modules/event/calendar/feed/calendar-feed.controller.js';
import {
  CalendarFeedQueryDto,
  IntegrationParamDto,
  RecurrenceRuleDto,
} from '../../../src/modules/event/dto/event-calendar.dto.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { IntegrationsController } from '../../../src/modules/event/integrations/integrations.controller.js';
import { EventOnlineController } from '../../../src/modules/event/online/event-online.controller.js';
import { EventSeriesController } from '../../../src/modules/event/recurrence/event-series.controller.js';
import { SavedEventsController } from '../../../src/modules/event/saved/saved-events.controller.js';
import { eventRow, ORGANIZER } from './support/event-fakes.js';

const principal = { id: ORGANIZER } as never;
const request = { user: { id: ORGANIZER, userType: 'organizer', roles: [] } } as never;
const params = { eventId: 'e5e5e5e5-0000-4000-8000-000000000001' };
const NOW = new Date('2030-01-01T00:00:00.000Z');

const seriesView = {
  id: 's1',
  rrule: 'FREQ=WEEKLY;BYDAY=MO,TH',
  timezone: 'Europe/Berlin',
  status: 'draft' as const,
  firstStartsAt: NOW,
  maxOccurrences: 52,
  materialisedThrough: null,
  occurrences: [
    {
      eventId: params.eventId,
      occurrenceStartsAt: NOW,
      startsAt: NOW,
      status: 'draft' as const,
      detached: false,
    },
  ],
  preview: [NOW],
};

const eventService = {
  themesOf: vi.fn(async () => []),
  topicIdsOf: vi.fn(async () => []),
  hostsOf: vi.fn(async () => []),
};

describe('EventSeriesController', () => {
  function build() {
    const series = {
      setRule: vi.fn(async () => seriesView),
      clearRule: vi.fn(async () => undefined),
      viewFor: vi.fn(async () => seriesView),
      updateSeries: vi.fn(async () => eventRow()),
      cancelSeries: vi.fn(async () => ({ cancelled: ['a'], kept: ['b'] })),
    };
    return {
      controller: new EventSeriesController(series as never, eventService as never),
      series,
    };
  }

  it('parses the rule with the shared schema and answers ISO dates', async () => {
    const { controller, series } = build();
    const body = plainToInstance(RecurrenceRuleDto, {
      frequency: 'weekly',
      byWeekday: ['TH', 'MO'],
      count: 8,
    });
    const response = await controller.setRule(principal, request, params, body);

    expect(series.setRule).toHaveBeenCalledWith(
      expect.objectContaining({ userId: ORGANIZER }),
      params.eventId,
      { frequency: 'weekly', interval: 1, byWeekday: ['TH', 'MO'], count: 8 },
    );
    expect(response).toMatchObject({
      firstStartsAt: NOW.toISOString(),
      preview: [NOW.toISOString()],
    });
  });

  it('refuses a rule whose fields do not fit its frequency, naming the field, before the service', async () => {
    const { controller, series } = build();
    const body = plainToInstance(RecurrenceRuleDto, { frequency: 'monthly', byWeekday: 'TU' });
    const error = await controller
      .setRule(principal, request, params, body)
      .catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(400);
    expect((error as HttpException).getResponse()).toMatchObject({
      reason: 'invalid',
      field: 'weekdayPosition',
    });
    expect(series.setRule).not.toHaveBeenCalled();
  });

  it('passes series edit, cancel, clear and read through', async () => {
    const { controller, series } = build();
    await controller.updateSeries(principal, request, params, { title: 'x' } as never);
    expect(await controller.cancelSeries(principal, params, { reason: 'Closed' } as never)).toEqual(
      {
        cancelled: ['a'],
        kept: ['b'],
      },
    );
    await controller.clearRule(principal, request, params);
    await controller.read({} as never, params);
    expect(series.cancelSeries).toHaveBeenCalledWith(ORGANIZER, params.eventId, 'Closed');
    expect(series.viewFor).toHaveBeenCalledWith(null, params.eventId);
  });
});

describe('EventOnlineController', () => {
  it('maps a missing connection to 409 and a provider failure to 502', async () => {
    const meetings = {
      create: vi
        .fn()
        .mockRejectedValueOnce(new EventRejectedError('integration_required', 'Connect Zoom.'))
        .mockRejectedValueOnce(new EventRejectedError('provider_failed', 'Zoom failed.'))
        .mockResolvedValueOnce(eventRow({ onlineMeetingId: '1', onlineMeetingOwnerId: ORGANIZER })),
    };
    const controller = new EventOnlineController(meetings as never, eventService as never);
    await expect(controller.createZoomMeeting(principal, request, params)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const failure = await controller
      .createZoomMeeting(principal, request, params)
      .catch((caught: unknown) => caught);
    expect((failure as HttpException).getStatus()).toBe(502);
    expect(await controller.createZoomMeeting(principal, request, params)).toMatchObject({
      hasManagedMeeting: true,
    });
  });
});

describe('SavedEventsController', () => {
  it('saves and unsaves', async () => {
    const saved = {
      save: vi.fn(async () => ({ saved: true, savedAt: NOW })),
      unsave: vi.fn(async () => undefined),
    };
    const controller = new SavedEventsController(saved as never);
    expect(await controller.save(principal, params)).toEqual({
      saved: true,
      savedAt: NOW.toISOString(),
    });
    await controller.unsave(principal, params);
    expect(saved.unsave).toHaveBeenCalledWith(ORGANIZER, params.eventId);
  });
});

describe('CalendarFeedController', () => {
  it('answers the file, a 404 for a forged token, and manages the caller’s own feed', async () => {
    const feeds = {
      eventIcs: vi.fn(async () => 'BEGIN:VCALENDAR'),
      feed: vi.fn(async () => {
        throw new EventRejectedError('not_found', 'No such calendar feed.');
      }),
      status: vi.fn(async () => ({ active: true, createdAt: NOW, lastUsedAt: null })),
      rotate: vi.fn(async () => ({
        token: 't',
        url: 'https://api.jeiger.app/api/v1/calendar/feed.ics?t=t',
      })),
      revoke: vi.fn(async () => undefined),
    };
    const controller = new CalendarFeedController(feeds as never);
    expect(await controller.eventIcs({} as never, params)).toBe('BEGIN:VCALENDAR');
    await expect(controller.feed({ t: 'x'.repeat(43) })).rejects.toBeInstanceOf(NotFoundException);
    expect(await controller.status(principal)).toEqual({
      active: true,
      createdAt: NOW.toISOString(),
      lastUsedAt: null,
    });
    expect(await controller.rotate(principal)).toEqual({
      url: 'https://api.jeiger.app/api/v1/calendar/feed.ics?t=t',
    });
    await controller.revoke(principal);
    expect(feeds.revoke).toHaveBeenCalledWith(ORGANIZER);
  });
});

describe('IntegrationsController', () => {
  it('starts, completes (filling a Google calendar at once) and disconnects', async () => {
    const connections = {
      list: vi.fn(async () => []),
      start: vi.fn(async () => ({
        authorizationUrl: 'https://zoom.us/oauth/authorize?x',
        expiresAt: NOW,
      })),
      complete: vi.fn(async () => ({
        provider: 'google_calendar',
        available: true,
        connected: true,
        status: 'active',
        connectedAt: null,
      })),
      disconnect: vi.fn(async () => true),
    };
    const syncJobs = { enqueue: vi.fn(async () => undefined) };
    const controller = new IntegrationsController(connections as never, syncJobs as never);

    expect(await controller.start(principal, { provider: 'zoom' })).toEqual({
      authorizationUrl: 'https://zoom.us/oauth/authorize?x',
      expiresAt: NOW.toISOString(),
    });
    await controller.callback(
      principal,
      { provider: 'google_calendar' },
      { code: 'c', state: 's'.repeat(43) },
    );
    expect(syncJobs.enqueue).toHaveBeenCalledWith(
      [ORGANIZER],
      expect.stringMatching(/^connected:/u),
    );
    await controller.callback(
      principal,
      { provider: 'zoom' },
      { code: 'c', state: 's'.repeat(43) },
    );
    expect(syncJobs.enqueue).toHaveBeenCalledTimes(1);
    await controller.disconnect(principal, { provider: 'zoom' });
    expect(connections.disconnect).toHaveBeenCalledWith(ORGANIZER, 'zoom');
  });
});

describe('the P49 DTOs', () => {
  it('accept a weekday as one value or a list, and refuse anything else', async () => {
    expect(
      await validate(
        plainToInstance(RecurrenceRuleDto, { frequency: 'weekly', byWeekday: ['MO'] }),
      ),
    ).toHaveLength(0);
    expect(
      await validate(plainToInstance(RecurrenceRuleDto, { frequency: 'monthly', byWeekday: 'MO' })),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(RecurrenceRuleDto, { frequency: 'weekly', byWeekday: ['XX'] }),
      ),
    ).not.toHaveLength(0);
    expect(
      await validate(plainToInstance(RecurrenceRuleDto, { frequency: 'hourly' })),
    ).not.toHaveLength(0);
  });

  it('accept a feed token only in its exact shape, and only known providers', async () => {
    expect(
      await validate(plainToInstance(CalendarFeedQueryDto, { t: 'A'.repeat(43) })),
    ).toHaveLength(0);
    expect(
      await validate(plainToInstance(CalendarFeedQueryDto, { t: 'A'.repeat(42) })),
    ).not.toHaveLength(0);
    expect(
      await validate(plainToInstance(IntegrationParamDto, { provider: 'teams' })),
    ).not.toHaveLength(0);
  });
});
