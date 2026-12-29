/**
 * The services controllers and their error mapping.
 *
 * The controllers are thin; what is asserted is that each forwards the
 * principal, the request's country and flag context, the path's ids and a
 * default page, and that a `ServicesRejectedError` becomes the HTTP status
 * `mapServicesError` promises for its reason.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { AdminServicesController } from '../../../src/modules/services/admin-services.controller.js';
import { BusinessServicesController } from '../../../src/modules/services/business-services.controller.js';
import {
  MeAppointmentsController,
  MeServiceProjectsController,
} from '../../../src/modules/services/me-services.controller.js';
import { ServicesController, callerOf } from '../../../src/modules/services/services.controller.js';
import {
  ServicesRejectedError,
  answer,
  mapServicesError,
} from '../../../src/modules/services/services.errors.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';

import { stub } from '../rsvp/support/stub.js';

const USER = '22222222-2222-4222-8222-222222222222';
const BUSINESS = '33333333-3333-4333-8333-333333333333';
const PROJECT = '44444444-4444-4444-8444-444444444444';
const LEAD = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-09-01T12:00:00Z');

const principal = { id: USER } as never;
const request = { geo: { country: 'GB' } } as never;
const DEFAULT_PAGE = expect.objectContaining({ offset: 0 });

describe('mapServicesError', () => {
  const cases: [string, unknown][] = [
    ['not_found', NotFoundException],
    ['not_nearby', NotFoundException],
    ['disabled', ForbiddenException],
    ['category_not_eligible', ForbiddenException],
    ['photo_not_owned', ForbiddenException],
    ['not_accepting', ForbiddenException],
    ['not_eligible', ForbiddenException],
    ['appointments_off', ForbiddenException],
    ['invalid', BadRequestException],
    ['invalid_answers', BadRequestException],
    ['nothing_to_send', BadRequestException],
    ['slot_refused', BadRequestException],
    ['unconfigured', ServiceUnavailableException],
    ['no_timezone', ServiceUnavailableException],
    ['invalid_transition', ConflictException],
  ];

  it.each(cases)('maps %s', (reason, type) => {
    const mapped = mapServicesError(
      new ServicesRejectedError(reason as never, 'Nope.', { field: 'x' }),
    );
    expect(mapped).toBeInstanceOf(type as never);
    expect((mapped as { getResponse(): unknown }).getResponse()).toMatchObject({
      reason,
      message: 'Nope.',
      field: 'x',
    });
  });

  it('passes anything else through, and answer rethrows it mapped', async () => {
    const error = new Error('boom');
    expect(mapServicesError(error)).toBe(error);
    await expect(answer(async () => 7)).resolves.toBe(7);
    await expect(
      answer(async () => {
        throw new ServicesRejectedError('not_found', 'x');
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('callerOf', () => {
  it('reads the country from the edge, or none', () => {
    expect(callerOf(principal, request)).toMatchObject({ userId: USER, country: 'GB' });
    expect(callerOf(principal, {} as never).country).toBeNull();
  });
});

describe('MeServiceProjectsController and MeAppointmentsController', () => {
  it('forwards every consumer route', async () => {
    const projects = stub();
    const controller = new MeServiceProjectsController(projects as never);
    await controller.list(principal, {} as never);
    await controller.list(principal, { status: 'open', limit: 5, offset: 5 } as never);
    expect(projects['list']?.mock.calls).toEqual([
      [USER, undefined, DEFAULT_PAGE],
      [USER, 'open', { limit: 5, offset: 5 }],
    ]);
    await controller.create(principal, request, {} as never);
    await controller.get(principal, PROJECT);
    await controller.update(principal, request, PROJECT, {} as never);
    await controller.send(principal, request, PROJECT, {} as never);
    await controller.leads(principal, PROJECT);
    await controller.compare(principal, PROJECT);
    await controller.updates(principal, PROJECT);
    await controller.hire(principal, request, PROJECT, { leadId: LEAD } as never);
    await controller.close(principal, request, PROJECT, { note: 'Done' } as never);
    await controller.cancel(principal, request, PROJECT);
    await controller.broadcast(principal, request, PROJECT, { message: 'Hi' } as never);
    const caller = expect.objectContaining({ userId: USER, country: 'GB' });
    expect(projects['hire']).toHaveBeenCalledWith(caller, PROJECT, LEAD);
    expect(projects['close']).toHaveBeenCalledWith(caller, PROJECT, 'Done');
    expect(projects['broadcast']).toHaveBeenCalledWith(caller, PROJECT, 'Hi');

    projects['get']?.mockRejectedValueOnce(new ServicesRejectedError('not_found', 'No.'));
    await expect(controller.get(principal, PROJECT)).rejects.toBeInstanceOf(NotFoundException);

    const appointments = stub();
    const mine = new MeAppointmentsController(appointments as never);
    await mine.list(principal, {} as never);
    await mine.get(principal, 'a');
    await mine.cancel(principal, 'a');
    expect(appointments['forUser']).toHaveBeenCalledWith(USER, DEFAULT_PAGE);
    expect(appointments['cancelOwn']).toHaveBeenCalledWith(USER, 'a');
  });
});

describe('BusinessServicesController', () => {
  it('forwards settings, leads, Nearby Jobs, metrics and appointments', async () => {
    const settings = stub({ get: null, put: null, pause: null });
    const leads = stub({ nearby: [] });
    const appointments = stub();
    const controller = new BusinessServicesController(
      settings as never,
      leads as never,
      appointments as never,
      stub() as never,
    );
    expect(await controller.getSettings(BUSINESS)).toMatchObject({
      businessId: BUSINESS,
      updatedAt: null,
    });
    await controller.putSettings(BUSINESS, principal, {} as never);
    await controller.pause(BUSINESS, principal);
    expect(settings['put']).toHaveBeenCalledWith(BUSINESS, {}, USER);

    await controller.listLeads(BUSINESS, {} as never);
    await controller.getLead(BUSINESS, LEAD, principal);
    await controller.quote(BUSINESS, LEAD, principal, {} as never);
    await controller.decline(BUSINESS, LEAD, principal, { reason: 'Busy' } as never);
    await controller.markWon(BUSINESS, LEAD, principal);
    expect(await controller.nearby(BUSINESS, {} as never)).toEqual({ items: [] });
    await controller.claim(BUSINESS, PROJECT, principal);
    await controller.metrics(BUSINESS);
    expect(leads['decline']).toHaveBeenCalledWith(BUSINESS, LEAD, 'Busy', USER);
    expect(leads['claim']).toHaveBeenCalledWith(BUSINESS, PROJECT, USER);

    await controller.listAppointments(BUSINESS, { status: 'requested' } as never);
    await controller.decide(BUSINESS, 'a', principal, { decision: 'confirm' } as never);
    expect(appointments['decide']).toHaveBeenCalledWith(BUSINESS, 'a', 'confirm', USER);
  });
});

describe('AdminServicesController', () => {
  const questionnaire = {
    id: 'q',
    categoryId: 'c',
    version: 2,
    active: true,
    questions: [],
    updatedAt: NOW,
  };

  it('reads and writes questionnaires, projects, leads and appointments', async () => {
    const questionnaires = stub({ list: [questionnaire], get: null, put: questionnaire });
    const projects = stub();
    const leads = stub();
    const store = stub({
      adminAppointments: {
        items: [
          {
            id: 'a',
            businessId: BUSINESS,
            userId: USER,
            leadId: null,
            startsAt: NOW,
            endsAt: NOW,
            status: 'requested',
            note: null,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        total: 1,
      },
    });
    const controller = new AdminServicesController(
      questionnaires as never,
      projects as never,
      leads as never,
      store as never,
      stub() as never,
      stub() as never,
    );
    expect((await controller.listQuestionnaires()).items[0]).toMatchObject({ version: 2 });
    expect(await controller.getQuestionnaire('c')).toEqual({ questionnaire: null });
    questionnaires['get']?.mockResolvedValueOnce(questionnaire);
    expect((await controller.getQuestionnaire('c')).questionnaire).toMatchObject({ id: 'q' });
    expect(await controller.putQuestionnaire('c', principal, {} as never)).toMatchObject({
      id: 'q',
    });

    await controller.listProjects({ status: 'open', categoryId: 'c' } as never);
    await controller.getProject(PROJECT);
    await controller.listLeads({ businessId: BUSINESS } as never);
    await controller.metrics(BUSINESS);
    expect(projects['adminList']).toHaveBeenCalledWith(
      { status: 'open', categoryId: 'c' },
      DEFAULT_PAGE,
    );

    const page = await controller.listAppointments({} as never);
    expect(page.items[0]).toMatchObject({ id: 'a', startsAt: NOW.toISOString() });
    await controller.listAppointments({ businessId: BUSINESS } as never);
    expect(store['adminAppointments']?.mock.calls[1]?.[0]).toEqual({
      status: undefined,
      businessId: BUSINESS,
    });
  });

  it('explains the rules, reading an unset guarantee row as null and rethrowing anything else', async () => {
    const values: Record<string, unknown> = {
      'services.lead_rules': { a: 1 },
      'services.metrics_rules': { b: 1 },
      'services.appointment_rules': { c: 1 },
      'quote.expiry_days': 30,
      'services.suggest_prompt_key': 'services.suggest',
    };
    let guarantee: unknown = new ConfigValueUnavailableError('services.guarantee_rules');
    const config = {
      get: async (key: string) => {
        if (key === 'services.guarantee_rules') {
          if (guarantee instanceof Error) throw guarantee;
          return guarantee;
        }
        return values[key];
      },
    };
    const controller = new AdminServicesController(
      stub() as never,
      stub() as never,
      stub() as never,
      stub() as never,
      config as never,
      stub() as never,
    );
    expect(await controller.rules({} as never)).toMatchObject({
      guaranteeRules: null,
      quoteExpiryDays: 30,
      featureKey: 'raq',
    });
    guarantee = { minResponseRate: 0.9 };
    expect((await controller.rules({ region: 'GB' } as never)).guaranteeRules).toEqual({
      minResponseRate: 0.9,
    });
    guarantee = new Error('database down');
    await expect(controller.rules({} as never)).rejects.toThrow('database down');
  });
});

describe('ServicesController', () => {
  it('answers the questionnaire, suggests, and forwards appointment routes', async () => {
    const questionnaires = stub({
      forCategory: { categoryId: 'c', sourceCategoryId: null, version: 1, questions: [] },
    });
    const suggestions = stub();
    const appointments = stub();
    const controller = new ServicesController(
      questionnaires as never,
      suggestions as never,
      appointments as never,
    );
    expect(await controller.questionnaire({ categoryId: 'c' } as never)).toEqual({
      categoryId: 'c',
      sourceCategoryId: null,
      version: 1,
      questions: [],
    });
    await controller.suggest(principal, request, { description: 'Paint my kitchen' } as never);
    expect(suggestions['suggest']).toHaveBeenCalledWith(
      'Paint my kitchen',
      expect.objectContaining({ userId: USER }),
    );
    await expect(
      controller.suggest(principal, request, { description: 'x' } as never),
    ).rejects.toBeInstanceOf(ServicesRejectedError);

    await controller.appointmentOptions(BUSINESS, request);
    await controller.requestAppointment(BUSINESS, principal, request, {} as never);
    expect(appointments['request']).toHaveBeenCalledWith(USER, BUSINESS, {}, expect.anything());
  });
});
