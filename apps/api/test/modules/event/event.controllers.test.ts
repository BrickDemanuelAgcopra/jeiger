/**
 * The four event controllers, and what they decide that no service decides for
 * them (`EVT-1`, `EVT-3`, `EVT-6`).
 *
 * - **The acting account carries its entitlement context**, built from the
 *   request, because the service's secondary gates (format, price) run `can()`
 *   with it. A controller that passed only an id would make every online event
 *   look like an anonymous one.
 * - **`GET /events/:id` gives the organizer view only to somebody who may edit**:
 *   `onlineUrl` and `state` never reach an anonymous viewer.
 * - **A participant is validated against the shared zod schema** before the
 *   service sees it, so "at least one contact" is the same rule on web, mobile
 *   and the API.
 * - **Every service refusal leaves as its status** — through
 *   `translateEventError` on each route.
 * - **P49: the meeting link reaches a viewer only through `EventOnlineAccess`**,
 *   and publishing starts a repeating event's series.
 */

import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';

import { UnavailableEventAiDrafter } from '../../../src/modules/event/ai/event-ai-drafter.js';
import { EventDraftRejectedError } from '../../../src/modules/event/drafts/event-draft.service.js';
import { EventDraftsController } from '../../../src/modules/event/drafts/event-drafts.controller.js';
import {
  AddParticipantDto,
  CalendarQueryDto,
  CreateEventDto,
} from '../../../src/modules/event/dto/event.dto.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { EventParticipantsController } from '../../../src/modules/event/event-participants.controller.js';
import { EventsController } from '../../../src/modules/event/events.controller.js';
import { MeEventsController } from '../../../src/modules/event/me-events.controller.js';
import { BUSINESS, EVENT, eventRow, ORGANIZER, OUTSIDER, PRODUCT } from './support/event-fakes.js';

const principal = (id: string) => ({ id }) as never;
const PARTICIPANT = '99999999-0000-4000-8000-000000000001';

const row = eventRow({ onlineUrl: 'https://meet.example.test/x', format: 'hybrid' });

function fakeService() {
  return {
    create: vi.fn(async () => row),
    update: vi.fn(async () => row),
    publish: vi.fn(async () => row),
    cancel: vi.fn(async () => row),
    archive: vi.fn(async () => row),
    restore: vi.fn(async () => row),
    delete: vi.fn(async () => undefined),
    copy: vi.fn(async () => row),
    themesOf: vi.fn(async () => [PRODUCT]),
    topicIdsOf: vi.fn(async () => ['t1']),
    hostsOf: vi.fn(async () => [{ userId: ORGANIZER, name: 'Ada', role: 'host' }]),
  };
}

function eventsController(options: { canEdit?: boolean; visible?: boolean } = {}) {
  const service = fakeService();
  const access = {
    loadVisible: vi.fn(async () => {
      if (options.visible === false) throw new EventRejectedError('not_found', 'No such event.');
      return row;
    }),
    canEdit: vi.fn(async () => options.canEdit ?? false),
  };
  const online = {
    accessFor: vi.fn(async (viewerId: string | null) => ({
      provider: 'zoom',
      linkHidden: true,
      reason: viewerId !== null && options.canEdit === true ? 'organizer' : 'rsvp_required',
      url: viewerId !== null && options.canEdit === true ? row.onlineUrl : null,
      password: null,
      instructions: null,
    })),
  };
  const saved = { isSaved: vi.fn(async () => true) };
  const series = { afterPublish: vi.fn(async () => undefined) };
  const content = {
    summaryFor: vi.fn(async () => ({
      album: { photoCount: 2, canContribute: false },
      reviewComposer: { shown: false, reason: 'disabled' },
    })),
  };
  // P84a: the planner is its own service beside the drafter port. The stub
  // refuses, which is what every test here expects of an AI seam.
  const planner = {
    plan: vi.fn(async () => {
      throw new EventRejectedError('ai_unavailable', 'no plan');
    }),
  };
  const controller = new EventsController(
    service as never,
    access as never,
    new UnavailableEventAiDrafter(),
    planner as never,
    online as never,
    saved as never,
    series as never,
    content as never,
    { allows: async () => true } as never,
  );
  return { controller, service, access, planner, online, saved, series, content };
}

const request = {
  user: { id: ORGANIZER, userType: 'organizer', roles: ['group.organizer'] },
  geo: { country: 'DE' },
} as never;

describe('EventsController', () => {
  it('creates with the entitlement context the secondary gates need, and answers the organizer view', async () => {
    const { controller, service } = eventsController();

    const response = await controller.create(principal(ORGANIZER), request, {
      type: 'standard',
    } as never);

    expect(service.create).toHaveBeenCalledWith(
      {
        userId: ORGANIZER,
        entitlement: {
          userId: ORGANIZER,
          audience: 'organizer',
          roles: ['group.organizer'],
          country: 'DE',
        },
      },
      { type: 'standard' },
    );
    expect(response).toMatchObject({
      id: EVENT,
      onlineUrl: 'https://meet.example.test/x',
      state: 'Draft',
      themeProductIds: [PRODUCT],
      topicIds: ['t1'],
      hosts: [{ userId: ORGANIZER, name: 'Ada', role: 'host' }],
    });
  });

  it('shows the online link only to somebody who may edit the event', async () => {
    const editor = await eventsController({ canEdit: true }).controller.read(
      { user: { id: ORGANIZER } } as never,
      { eventId: EVENT },
    );
    expect(editor).toMatchObject({ onlineUrl: 'https://meet.example.test/x' });

    const { controller, access, saved } = eventsController();
    const anonymous = await controller.read({} as never, { eventId: EVENT });
    expect(anonymous).not.toHaveProperty('onlineUrl');
    expect(anonymous).not.toHaveProperty('state');
    expect(anonymous).not.toHaveProperty('saved');
    expect(anonymous.online).toMatchObject({ reason: 'rsvp_required', url: null });
    expect(access.canEdit).not.toHaveBeenCalled();
    expect(saved.isSaved).not.toHaveBeenCalled();

    const member = await eventsController({ canEdit: false }).controller.read(
      { user: { id: OUTSIDER } } as never,
      { eventId: EVENT },
    );
    expect(member).not.toHaveProperty('onlineUrl');
    expect(member).toMatchObject({ saved: true, online: { url: null } });
    expect(editor).toMatchObject({
      online: { reason: 'organizer', url: 'https://meet.example.test/x' },
    });
  });

  it('answers 404 for an event the viewer may not see', async () => {
    await expect(
      eventsController({ visible: false }).controller.read({} as never, { eventId: EVENT }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('passes each lifecycle call through with its arguments', async () => {
    const { controller, service, series } = eventsController();
    const me = principal(ORGANIZER);
    const params = { eventId: EVENT };

    await controller.update(me, request, params, { title: 'New' } as never);
    await controller.publish(me, request, params, {});
    await controller.publish(me, request, params, { announce: true });
    await controller.cancel(me, params, { reason: 'Rain' } as never);
    await controller.archive(me, params);
    await controller.restore(me, params);
    await controller.remove(me, params);
    await controller.copy(me, request, params, { type: 'meetup' } as never);

    expect(service.update).toHaveBeenCalledWith(expect.anything(), EVENT, { title: 'New' });
    expect(service.publish.mock.calls.map((call) => (call as unknown[])[2])).toEqual([false, true]);
    expect(series.afterPublish).toHaveBeenCalledTimes(2);
    expect(service.cancel).toHaveBeenCalledWith(ORGANIZER, EVENT, 'Rain');
    expect(service.archive).toHaveBeenCalledWith(ORGANIZER, EVENT);
    expect(service.restore).toHaveBeenCalledWith(ORGANIZER, EVENT);
    expect(service.delete).toHaveBeenCalledWith(ORGANIZER, EVENT);
    expect(service.copy).toHaveBeenCalledWith(expect.anything(), EVENT, 'meetup');
  });

  it('turns a service refusal into its status', async () => {
    const { controller, service } = eventsController();
    service.cancel.mockRejectedValueOnce(new EventRejectedError('illegal_transition', 'No.'));
    await expect(
      controller.cancel(principal(ORGANIZER), { eventId: EVENT }, { reason: 'x' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 501 when the AI endpoint has the unimplemented binding behind it', async () => {
    // The live binding is `AiEventDrafter` (P84a), which refuses with 503
    // `ai_unavailable`; this asserts the *stub*, which is what a composition
    // root without an engine still gets. Both throw, which is the property
    // the quota depends on.
    const { controller } = eventsController();
    try {
      await controller.aiGenerate(principal(ORGANIZER), { prompt: 'A picnic' } as never);
      expect.unreachable();
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(501);
      expect((error as HttpException).getResponse()).toMatchObject({ pending: 'P84' });
    }
  });
});

describe('EventParticipantsController', () => {
  const view = {
    id: PARTICIPANT,
    userId: null,
    name: 'Ada',
    email: 'ada@example.test',
    phone: null,
    status: 'Invited' as const,
    createdAt: new Date('2030-01-01T00:00:00.000Z'),
  };

  function build() {
    const service = {
      add: vi.fn(async () => view),
      list: vi.fn(async () => [view]),
      remove: vi.fn(async () => undefined),
    };
    return { controller: new EventParticipantsController(service as never), service };
  }

  it('refuses a participant with no way to reach them, before the service sees it', async () => {
    const { controller, service } = build();
    try {
      await controller.add(principal(ORGANIZER), { eventId: EVENT }, { name: 'Nobody' } as never);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({ reason: 'invalid' });
    }
    expect(service.add).not.toHaveBeenCalled();
  });

  it('adds, lists and removes, answering ISO timestamps', async () => {
    const { controller, service } = build();
    const added = await controller.add(principal(ORGANIZER), { eventId: EVENT }, {
      name: 'Ada',
      email: 'ada@example.test',
    } as never);
    expect(added).toEqual({ ...view, createdAt: '2030-01-01T00:00:00.000Z' });
    expect(await controller.list(principal(ORGANIZER), { eventId: EVENT })).toHaveLength(1);

    await controller.remove(principal(ORGANIZER), { eventId: EVENT, participantId: PARTICIPANT });
    expect(service.remove).toHaveBeenCalledWith(ORGANIZER, EVENT, PARTICIPANT);
  });

  it('answers 429 when the organizer is throttled', async () => {
    const { controller, service } = build();
    service.add.mockRejectedValueOnce(
      new EventRejectedError('throttled', 'Slow down.', { retryAfterSeconds: 60 }),
    );
    try {
      await controller.add(principal(ORGANIZER), { eventId: EVENT }, {
        name: 'Ada',
        email: 'ada@example.test',
      } as never);
      expect.unreachable();
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(429);
    }
  });
});

describe('MeEventsController', () => {
  it('lists saved events like the others (P49), and pages with defaults', async () => {
    const calendar = {
      list: vi.fn(async () => ({ items: [eventRow()], total: 1 })),
    };
    const controller = new MeEventsController(calendar as never);

    const saved = await controller.list(principal(ORGANIZER), { list: 'saved' } as never);
    expect(saved.total).toBe(1);
    expect(saved).not.toHaveProperty('pending');
    expect(saved.items[0]).not.toHaveProperty('saved');

    const hosting = await controller.list(principal(ORGANIZER), { list: 'hosting' } as never);
    expect(hosting.total).toBe(1);
    expect(hosting).not.toHaveProperty('pending');
    expect(calendar.list).toHaveBeenLastCalledWith(ORGANIZER, 'hosting', 25, 0);
  });
});

describe('EventDraftsController — P43 options', () => {
  it('passes the preselected venue and match through, and answers 400 for a refused option', async () => {
    const drafts = {
      create: vi.fn(async () => {
        throw new EventDraftRejectedError('venue_ineligible', 'Not bookable.');
      }),
    };
    const controller = new EventDraftsController(drafts as never);

    await expect(
      controller.create(
        principal(ORGANIZER),
        { fromProductId: PRODUCT, type: 'meetup', venueBusinessId: BUSINESS } as never,
        { user: principal(ORGANIZER), headers: {} } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(drafts.create).toHaveBeenCalledWith(expect.objectContaining({ userId: ORGANIZER }), {
      type: 'meetup',
      fromProductId: PRODUCT,
      venueBusinessId: BUSINESS,
      matchId: undefined,
    });
  });

  it('answers the suggest_a_date flag refusal as the pipeline’s 403 (P69)', async () => {
    const controller = new EventDraftsController({
      create: vi.fn(async () => {
        throw new EventDraftRejectedError('flag', 'Off.');
      }),
    } as never);

    await expect(
      controller.create(
        principal(ORGANIZER),
        { matchId: PRODUCT, type: 'date' } as never,
        { user: principal(ORGANIZER), headers: {} } as never,
      ),
    ).rejects.toMatchObject({ status: 403, response: { reason: 'flag' } });
  });
});

describe('the DTOs', () => {
  it('refuses a kind outside the catalogue and a calendar list nobody renders', async () => {
    expect(await validate(plainToInstance(CreateEventDto, { type: 'party' }))).not.toHaveLength(0);
    expect(await validate(plainToInstance(CreateEventDto, { type: 'network' }))).toHaveLength(0);
    expect(await validate(plainToInstance(CalendarQueryDto, { list: 'maybe' }))).not.toHaveLength(
      0,
    );
    expect(await validate(plainToInstance(AddParticipantDto, { name: 'Ada' }))).toHaveLength(0);
  });
});
