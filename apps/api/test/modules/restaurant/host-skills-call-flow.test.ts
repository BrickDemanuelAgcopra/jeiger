/**
 * P99b · `AIP-1`, `RST-1`, `RST-2`, `RST-3` — **acceptance: call-flow tests
 * through each Host skill with mocked telephony and a mocked LLM** (the P99a
 * harness); a skill refusing a guaranteed area or a closed waitlist is
 * **spoken, not dropped**.
 *
 * Two harnesses meet here. The caller's side is P99a's: `FakeTelephony`
 * renders what the caller hears, and the model is scripted **through the real
 * `AiService`**, so the turn prompt a vendor is sent is read back. The
 * restaurant's side is P81's suite harness — the real `ReservationService`,
 * `WaitlistService`, inventory and `reservationFit`, P98's real `MenuService`
 * and `OrderingService` — so a booking made on the phone is a row in the same
 * book the dashboard and the Guest Manager read. `HostSkills` registers the
 * seven skills with the call's own `ReceptionistSkillRegistry`, exactly as its
 * `onModuleInit` does in a composition root.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HOST_PHRASES,
  parseConfigValue,
  HOST_SKILLS,
  hostPhraseFor,
  spokenCode,
  spokenList,
  spokenTime,
  spokenWhen,
  type HostPhraseKey,
} from '@jeiger/contracts';

import { MenuService } from '../../../src/modules/restaurant/menus/menu.service.js';
import { OrderingRegistry } from '../../../src/modules/restaurant/ordering/ordering.port.js';
import { OrderingService } from '../../../src/modules/restaurant/ordering/ordering.service.js';
import { HostSkills } from '../../../src/modules/restaurant/host/host-skills.js';
import { spokenIn, turnJson } from '../ai/receptionist/support/receptionist-fakes.js';
import {
  CALLER,
  TURN_TEMPLATE,
  receptionistHarness,
  types,
} from '../ai/receptionist/support/receptionist-harness.js';
import { FakeMenuStore, FakeOrderingStore } from './support/fake-menu-stores.js';
import {
  BUSINESS,
  HOST,
  MAIN_AREA,
  NOW,
  OWNER,
  PATIO_AREA,
  ZONE,
  at,
  harness,
  type HarnessOptions,
} from './support/restaurant-suite-harness.js';

const STRANGER = '+14155557777';
const CARD_POLICY = {
  freeCancelMinutes: 24 * 60,
  lateCancelFeeMinorPerPerson: 1500,
  noShowFeeMinorPerPerson: 2500,
  currency: 'GBP',
  cardRequired: 'from_party' as const,
  cardRequiredFromParty: 4,
};
/** No card, and a two-day free window: tomorrow evening's booking is inside it. */
const LATE_POLICY = { ...CARD_POLICY, cardRequired: 'never' as const, freeCancelMinutes: 48 * 60 };

const DIETARY_TREE = [
  {
    key: 'dietary',
    status: 'active',
    attributes: [
      { key: 'vegan', label: 'Vegan', status: 'active', position: 0 },
      { key: 'vegetarian', label: 'Vegetarian', status: 'active', position: 1 },
      { key: 'gluten_free', label: 'Gluten free', status: 'active', position: 2 },
      { key: 'halal', label: 'Halal', status: 'retired', position: 3 },
    ],
  },
];

interface HostOptions extends HarnessOptions {
  readonly script?: string[];
  readonly languages?: string[];
  readonly takeoutLink?: string | null;
  readonly receptionistAllowed?: boolean;
}

/** The English line a skill answers with, from the shipped phrase book. */
const en = (key: HostPhraseKey, variables: Record<string, string> = {}) =>
  hostPhraseFor(DEFAULT_HOST_PHRASES, 'en-US', key, variables);

const when = (instant: Date, locale = 'en-US') => spokenWhen(locale, ZONE, instant);

function skillTurn(key: string, input: Record<string, string | number | boolean>): string {
  return turnJson({ reply: 'One moment.', action: 'skill', skill: { key, input } });
}

async function setup(options: HostOptions = {}) {
  const restaurant = harness({
    ...options,
    config: {
      'receptionist.host_phrases': DEFAULT_HOST_PHRASES,
      'ordering.providers': ['direct'],
      ...options.config,
    },
  });
  const configStore = {
    get: async (key: string) => {
      if (!(key in restaurant.config)) throw new Error(`no config for ${key}`);
      return restaurant.config[key];
    },
  };

  const menuStore = new FakeMenuStore();
  const menus = new MenuService(
    menuStore as never,
    restaurant.capabilities,
    { tree: async () => DIETARY_TREE } as never,
    { mediaIdsFor: async () => [] } as never,
    { cardsFor: async () => new Map() } as never,
  );
  const orderingStore = new FakeOrderingStore();
  const ordering = new OrderingService(
    orderingStore as never,
    new OrderingRegistry(configStore as never),
    restaurant.capabilities,
    menus,
    configStore as never,
    {} as never,
    {} as never,
  );
  if (options.takeoutLink !== null) {
    await orderingStore.insertLink({
      businessId: BUSINESS,
      provider: 'direct',
      mode: 'takeout',
      externalRef: options.takeoutLink ?? 'https://oldhall.example/order',
    });
  }

  const call = receptionistHarness({
    business: {
      id: BUSINESS,
      ownerId: OWNER,
      name: restaurant.facts.name,
      country: 'GB',
      timezone: ZONE,
    },
    now: NOW,
    turnTemplate: TURN_TEMPLATE,
    ...(options.receptionistAllowed === undefined ? {} : { allowed: options.receptionistAllowed }),
    settings: {
      faq: [],
      leadQuestions: [],
      transferNumber: null,
      appointmentUrl: null,
      languages: options.languages ?? [],
    },
    script: options.script ?? [turnJson({ reply: 'Hello.', action: 'answer' })],
  });
  const host = new HostSkills(
    call.skills,
    restaurant.reservations,
    restaurant.availability,
    restaurant.waitlist,
    menus,
    ordering,
    restaurant.capabilities,
    configStore as never,
  );
  host.onModuleInit();

  /** Ring, and say one thing the model answers with `turn`. */
  const ask = async (turn: string, from: string | null = CALLER, words = 'Hi there') => {
    const greeting = await call.ring(from);
    const id = greeting.callId as string;
    call.provider.answer(turn);
    return { id, heard: await call.say(id, words) };
  };
  return { restaurant, call, host, menus, menuStore, orderingStore, ask };
}

/** A confirmed booking already in the book, taken by the host on this number. */
async function booked(
  s: Awaited<ReturnType<typeof setup>>,
  overrides: Record<string, unknown> = {},
  phone = CALLER,
) {
  return s.restaurant.reservations.hostCreate(
    BUSINESS,
    {
      startsAt: at('19:00').toISOString(),
      partySize: 2,
      guestName: 'Ada Lovelace',
      phone,
      ...overrides,
    },
    HOST,
    NOW,
  );
}

describe('Host mode: what the model is offered (P99b)', () => {
  it('offers all seven skills with today in the listing’s zone, and never the caller’s number', async () => {
    const s = await setup();
    await s.ask(turnJson({ reply: 'We open at six.', action: 'answer' }));

    const prompt = s.call.provider.lastPrompt;
    for (const key of Object.values(HOST_SKILLS)) expect(prompt).toContain(`${key}: `);
    expect(prompt).toContain('TODAY: Monday 2026-06-15');
    expect(prompt).not.toContain(CALLER);
  });

  it('asks each skill’s own capability of the owner: no `reservations`, no book, line or wait', async () => {
    const s = await setup({ allows: { reservations: false }, takeoutLink: null });
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, { date: 'tomorrow', time: '19:00', partySize: 2, name: 'Ada' }),
    );

    const prompt = s.call.provider.lastPrompt;
    expect(prompt).not.toContain(`${HOST_SKILLS.book}: `);
    expect(prompt).not.toContain(`${HOST_SKILLS.modify}: `);
    expect(prompt).not.toContain(`${HOST_SKILLS.joinWaitlist}: `);
    expect(prompt).not.toContain(`${HOST_SKILLS.currentWait}: `);
    // A guest's cancel is never gated, and the menu is no plan's.
    expect(prompt).toContain(`${HOST_SKILLS.cancel}: `);
    expect(prompt).toContain(`${HOST_SKILLS.dietary}: `);
    // No ordering link: nothing to text.
    expect(prompt).not.toContain(`${HOST_SKILLS.orderLink}: `);

    // The model proposing it anyway is the machine's "can't do that".
    expect(spokenIn(heard)).toEqual([
      'I’m sorry, I can’t do that by phone. Is there anything else I can help with?',
    ]);
    expect(s.restaurant.store.reservations.size).toBe(0);
  });

  it('offers nothing of the restaurant’s with the `restaurant` flag off for its market', async () => {
    const s = await setup({ flagOn: false });
    await s.ask(turnJson({ reply: 'Hello.', action: 'answer' }));
    expect(s.call.provider.lastPrompt).not.toContain('host.');
  });
});

describe('booking a table by phone (P99b · RST-1)', () => {
  it('books through the book’s rules on the caller’s number, texts the confirmation and speaks the code', async () => {
    const s = await setup();
    const { id, heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, {
        date: 'tomorrow',
        time: '7pm',
        partySize: '2',
        name: 'Ada',
        requests: 'A quiet table',
      }),
    );

    const rows = [...s.restaurant.store.reservations.values()];
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row).toMatchObject({
      status: 'confirmed',
      source: 'phone',
      userId: null,
      partySize: 2,
      guestName: 'Ada',
      guestPhoneIndex: `idx:${CALLER}`,
      areaId: MAIN_AREA,
      specialRequests: 'A quiet table',
      holdExpiresAt: null,
    });
    expect(row?.startsAt).toEqual(at('19:00'));

    expect(spokenIn(heard)).toEqual([
      en('booked', {
        partySize: '2',
        when: when(at('19:00')),
        area: ' in Dining room',
        name: 'Ada',
        code: spokenCode(row?.code ?? ''),
      }),
    ]);
    expect(spokenIn(heard)[0]).toMatch(/^You’re booked for 2 on Tuesday, June 16 at 7:00/u);
    expect(types(heard)).toEqual(['gather']);

    // The confirmation goes to the number on the line, as a host's booking's does.
    expect(s.restaurant.sent()).toContainEqual(
      expect.objectContaining({
        key: 'business.reservation_confirmed',
        recipients: [{ phone: CALLER }],
      }),
    );
    expect(s.restaurant.store.locks).toContain(`venue:${BUSINESS}`);
    expect(s.restaurant.timers.scheduleReminders).toHaveBeenCalledOnce();
    expect(s.restaurant.published()).toContainEqual(
      expect.objectContaining({
        name: 'reservation.updated',
        payload: expect.objectContaining({ change: 'confirmed', source: 'phone' }),
      }),
    );
    expect((await s.call.store.callById(id))?.skills).toEqual([HOST_SKILLS.book]);
  });

  it('lands in the book the dashboard and the Guest Manager read, marked as a phone booking', async () => {
    const s = await setup();
    await s.ask(
      skillTurn(HOST_SKILLS.book, { date: '2026-06-16', time: '19:30', partySize: 3, name: 'Ada' }),
    );
    const page = await s.restaurant.reservations.listForBusiness(
      BUSINESS,
      {},
      { limit: 10, offset: 0 },
    );
    expect(page.items).toEqual([
      expect.objectContaining({ source: 'phone', guestName: 'Ada', guestPhone: CALLER }),
    ]);
  });

  it('the same booking proposed twice is the one booking, spoken the same both times', async () => {
    const s = await setup();
    const turn = skillTurn(HOST_SKILLS.book, {
      date: 'tuesday',
      time: '19:00',
      partySize: 2,
      name: 'Ada',
    });
    const { id, heard } = await s.ask(turn);
    s.call.provider.answer(turn);
    const again = await s.call.say(id, 'Yes, book it');

    expect(s.restaurant.store.reservations.size).toBe(1);
    expect(spokenIn(again)).toEqual(spokenIn(heard));
    expect(
      s.restaurant.sent().filter((sent) => sent.key === 'business.reservation_confirmed'),
    ).toHaveLength(1);
  });

  it('a full room is spoken with the nearest times that party could have', async () => {
    const s = await setup();
    // The room at 19:00: ten in the dining room, four on the patio.
    await booked(s, { partySize: 8, guestName: 'Babbage' }, STRANGER);
    await booked(s, { partySize: 2, guestName: 'Byron' }, STRANGER);
    await booked(s, { partySize: 4, areaId: PATIO_AREA, guestName: 'Somerville' }, STRANGER);

    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, { date: 'tomorrow', time: '19:00', partySize: 2, name: 'Ada' }),
    );

    // Byron's two leave at 20:30, so the dining room seats two again from then.
    const offered = ['20:30', '20:45', '21:00'].map((hhmm) => spokenTime('en-US', ZONE, at(hhmm)));
    expect(spokenIn(heard)).toEqual([
      `${en('full', { partySize: '2', when: when(at('19:00')) })} ${en('alternatives', {
        times: spokenList('en-US', offered, 'disjunction'),
      })}`,
    ]);
    expect(spokenIn(heard)[0]).toMatch(/^Sorry, we’re fully booked for 2 on /u);
    // Spoken, not dropped: the call listens on.
    expect(types(heard)).toEqual(['gather']);
    expect(
      [...s.restaurant.store.reservations.values()].filter((r) => r.source === 'phone'),
    ).toHaveLength(0);
  });

  it('a guaranteed area that is taken is refused aloud — never another area — with its own free times', async () => {
    const s = await setup();
    await booked(s, { partySize: 4, areaId: PATIO_AREA, guaranteeArea: true }, STRANGER);

    const { id, heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, {
        date: 'tomorrow',
        time: '19:00',
        partySize: 2,
        name: 'Ada',
        area: 'the patio',
        guaranteeArea: true,
      }),
    );

    const [line] = spokenIn(heard);
    expect(line).toMatch(
      new RegExp(
        `^${escape(en('areaUnavailable', { area: 'Patio', partySize: '2', when: when(at('19:00')) }))}`,
        'u',
      ),
    );
    // The patio's own next starts (the dining room is free and is not offered).
    expect(line).toContain(spokenTime('en-US', ZONE, at('21:00')));
    expect(line).not.toContain(spokenTime('en-US', ZONE, at('19:15')));
    expect(types(heard)).toEqual(['gather']);
    expect(
      [...s.restaurant.store.reservations.values()].filter((r) => r.source === 'phone'),
    ).toHaveLength(0);
    // The turn is the skill's, recorded on the call.
    expect((await s.call.store.callById(id))?.skills).toEqual([HOST_SKILLS.book]);

    // Without the insistence the same request is seated inside.
    s.call.provider.answer(
      skillTurn(HOST_SKILLS.book, {
        date: 'tomorrow',
        time: '19:00',
        partySize: 2,
        name: 'Ada',
        area: 'patio',
      }),
    );
    const inside = await s.call.say(id, 'Anywhere is fine then');
    expect(spokenIn(inside)[0]).toContain(' in Dining room');
  });

  it('speaks the area with its space from the stored row, which the schema trims (P99d)', async () => {
    // `ConfigStore.get` parses a stored row with the catalogue schema, and the
    // phrase schema trims — so the harness is given what a seeded database answers.
    const stored = parseConfigValue('receptionist.host_phrases', DEFAULT_HOST_PHRASES);
    if (!stored.success) throw new Error('the shipped phrase book no longer parses');
    const s = await setup({ config: { 'receptionist.host_phrases': stored.data } });
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, { date: 'tomorrow', time: '19:00', partySize: 2, name: 'Ada' }),
    );
    expect(spokenIn(heard)[0]).toMatch(/ at 7:00\sPM in Dining room, under Ada\./u);
  });

  it('an area the restaurant does not have is named back with the ones it does', async () => {
    const s = await setup();
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, {
        date: 'tomorrow',
        time: '19:00',
        partySize: 2,
        name: 'Ada',
        area: 'rooftop',
      }),
    );
    expect(spokenIn(heard)).toEqual([
      'We don’t have an area called rooftop. We have Dining room and Patio.',
    ]);
  });

  it('a party the policy wants a card for is told a phone cannot hold one, and nothing is booked', async () => {
    const s = await setup({ policy: CARD_POLICY });
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, { date: 'tomorrow', time: '19:00', partySize: 4, name: 'Ada' }),
    );
    expect(spokenIn(heard)).toEqual([en('cardRequired', { partySize: '4' })]);
    expect(s.restaurant.store.reservations.size).toBe(0);
  });

  it('the book’s other rules are spoken: a closed book, too soon, outside the shift, too large', async () => {
    const closed = await setup({ accepting: false });
    const turn = (input: Record<string, string | number>) =>
      skillTurn(HOST_SKILLS.book, { name: 'Ada', partySize: 2, date: 'tomorrow', ...input });
    expect(spokenIn((await closed.ask(turn({ time: '19:00' }))).heard)).toEqual([
      en('notAccepting'),
    ]);

    const s = await setup();
    expect(spokenIn((await s.ask(turn({ date: 'today', time: '9:15' }))).heard)).toEqual([
      en('tooSoon'),
    ]);
    expect(spokenIn((await s.ask(turn({ time: '15:00' }))).heard)).toEqual([
      en('notInShift', { when: when(at('15:00')) }),
    ]);
    expect(spokenIn((await s.ask(turn({ time: '19:00', partySize: 11 }))).heard)).toEqual([
      en('partyTooLarge', { partySize: '11' }),
    ]);
    expect(s.restaurant.store.reservations.size).toBe(0);
  });

  it('a number already holding the most upcoming bookings here is refused aloud', async () => {
    const s = await setup();
    await booked(s, { startsAt: at('18:00').toISOString() });
    await booked(s, { startsAt: at('18:30').toISOString() });
    await booked(s, { startsAt: at('20:00').toISOString() });
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.book, { date: 'tomorrow', time: '21:00', partySize: 2, name: 'Ada' }),
    );
    expect(spokenIn(heard)).toEqual([en('tooManyBookings')]);
    expect(s.restaurant.store.locks).toContain(`phone:${BUSINESS}:idx:${CALLER}`);
  });

  it('a withheld number cannot book, and an input the schema refuses books nothing', async () => {
    const s = await setup();
    const book = skillTurn(HOST_SKILLS.book, {
      date: 'tomorrow',
      time: '19:00',
      partySize: 2,
      name: 'Ada',
    });
    expect(spokenIn((await s.ask(book, null)).heard)).toEqual([en('needNumber')]);
    const invalid: Record<string, string | number>[] = [
      { date: 'tomorrow', time: '19:00', partySize: 'lots', name: 'Ada' },
      { date: 'tomorrow', time: '19:00', partySize: 2, name: 'Ada', callerPhone: '+1555' },
      { date: 'the 31st', time: '19:00', partySize: 2, name: 'Ada' },
      { date: 'tomorrow', time: '25:00', partySize: 2, name: 'Ada' },
    ];
    for (const input of invalid) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, like a phone.
      const { heard } = await s.ask(skillTurn(HOST_SKILLS.book, input));
      expect(spokenIn(heard)).toEqual([en('needDetails')]);
    }
    expect(s.restaurant.store.reservations.size).toBe(0);
  });

  it('answers in the call’s language: a Spanish caller hears Spanish and a Spanish date', async () => {
    const s = await setup({ languages: ['es-US'] });
    const menu = await s.call.ring();
    const id = menu.callId as string;
    await s.call.say(id, null, '2');
    s.call.provider.answer(
      skillTurn(HOST_SKILLS.book, { date: 'tomorrow', time: '19:00', partySize: 2, name: 'Ana' }),
    );
    const heard = await s.call.say(id, 'Una mesa para dos mañana a las siete');
    const code = [...s.restaurant.store.reservations.values()][0]?.code ?? '';
    expect(spokenIn(heard)).toEqual([
      hostPhraseFor(DEFAULT_HOST_PHRASES, 'es-US', 'booked', {
        partySize: '2',
        when: spokenWhen('es-US', ZONE, at('19:00')),
        area: ' en Dining room',
        name: 'Ana',
        code: spokenCode(code),
      }),
    ]);
    expect(spokenIn(heard)[0]).toMatch(/^Listo: reserva para 2 el martes, 16 de junio/u);
    expect(heard.voices['es-US']).toBe('Voice.Es');
  });
});

describe('changing and cancelling by phone (P99b · RST-1)', () => {
  it('moves a booking by its code and the number it was made on', async () => {
    const s = await setup();
    const reservation = await booked(s);
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.modify, { code: reservation.code.toLowerCase(), time: '20:30' }),
    );
    expect(spokenIn(heard)).toEqual([
      en('modified', { partySize: '2', when: when(at('20:30')), area: ' in Dining room' }),
    ]);
    expect(s.restaurant.store.reservations.get(reservation.id)?.startsAt).toEqual(at('20:30'));
    expect(s.restaurant.timers.cancelReminders).toHaveBeenCalled();
  });

  it('a code alone is not enough: the same code from another number finds nothing', async () => {
    const s = await setup();
    const reservation = await booked(s, {}, STRANGER);
    const change = await s.ask(
      skillTurn(HOST_SKILLS.modify, { code: reservation.code, partySize: 3 }),
    );
    expect(spokenIn(change.heard)).toEqual([
      en('notFound', { code: spokenCode(reservation.code) }),
    ]);
    const cancel = await s.ask(skillTurn(HOST_SKILLS.cancel, { code: reservation.code }));
    expect(spokenIn(cancel.heard)).toEqual([
      en('notFound', { code: spokenCode(reservation.code) }),
    ]);
    expect(s.restaurant.store.reservations.get(reservation.id)).toMatchObject({
      status: 'confirmed',
      partySize: 2,
    });
  });

  it('a move into a full slot is refused aloud with other times, and the booking stays put', async () => {
    const s = await setup();
    const reservation = await booked(s, { startsAt: at('21:00').toISOString() });
    await booked(s, { partySize: 8 }, STRANGER);
    await booked(s, { partySize: 2, guestName: 'Byron' }, STRANGER);
    await booked(s, { partySize: 4, areaId: PATIO_AREA }, STRANGER);
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.modify, { code: reservation.code, time: '19:00', partySize: 2 }),
    );
    expect(spokenIn(heard)[0]).toMatch(/^Sorry, we’re fully booked for 2 on .* I could offer /u);
    expect(s.restaurant.store.reservations.get(reservation.id)?.startsAt).toEqual(at('21:00'));
  });

  it('cancels by code; a second ask hears it is already cancelled; a late one hears the policy', async () => {
    const s = await setup();
    const reservation = await booked(s);
    const first = await s.ask(skillTurn(HOST_SKILLS.cancel, { code: reservation.code }));
    expect(spokenIn(first.heard)).toEqual([en('cancelled', { when: when(at('19:00')) })]);
    expect(s.restaurant.store.reservations.get(reservation.id)).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'guest',
      lateCancel: false,
    });
    const again = await s.ask(skillTurn(HOST_SKILLS.cancel, { code: reservation.code }));
    expect(spokenIn(again.heard)).toEqual([en('alreadyCancelled')]);

    const late = await setup({ policy: LATE_POLICY });
    const soon = await booked(late);
    const heard = (await late.ask(skillTurn(HOST_SKILLS.cancel, { code: soon.code }))).heard;
    expect(spokenIn(heard)).toEqual([en('cancelledLate', { when: when(at('19:00')) })]);
    expect(late.restaurant.store.reservations.get(soon.id)).toMatchObject({
      lateCancel: true,
      feeDueMinor: 3000,
    });
  });
});

describe('the waitlist and the wait by phone (P99b · RST-1)', () => {
  it('adds the party on the caller’s number, in the call’s language, and texts its status link', async () => {
    const s = await setup();
    // The estimate model is on and would answer — so "heuristic" below is a decision, not an outage.
    s.restaurant.ai.isEnabled.mockResolvedValue(true);
    s.restaurant.ai.run.mockResolvedValue({ text: '45' });
    const { heard } = await s.ask(
      skillTurn(HOST_SKILLS.joinWaitlist, { partySize: 3, name: 'Ada' }),
    );

    const parties = [...s.restaurant.store.parties.values()];
    expect(parties).toEqual([
      expect.objectContaining({
        source: 'phone',
        userId: null,
        partySize: 3,
        guestName: 'Ada',
        guestPhoneIndex: `idx:${CALLER}`,
        locale: 'en-US',
        quotedSource: 'heuristic',
      }),
    ]);
    expect(spokenIn(heard)).toEqual([
      en('waitlistJoined', {
        name: 'Ada',
        position: '1',
        minutes: String(parties[0]?.quotedWaitMinutes),
      }),
    ]);
    const joined = s.restaurant.sent().find((sent) => sent.key === 'business.waitlist_joined');
    expect(joined?.recipients).toEqual([{ phone: CALLER, locale: 'en-US' }]);
    expect(String(joined?.variables['statusUrl'])).toMatch(/^https:\/\/jeiger\.test\//u);
    // A caller on a live line is quoted the heuristic; the estimate's model is never asked.
    expect(s.restaurant.ai.run).not.toHaveBeenCalled();
  });

  it('a closed waitlist is spoken, not dropped, and the call listens on', async () => {
    const s = await setup({ waitlistOpen: false });
    const { id, heard } = await s.ask(
      skillTurn(HOST_SKILLS.joinWaitlist, { partySize: 2, name: 'Ada' }),
    );
    expect(spokenIn(heard)).toEqual(['The waitlist isn’t open right now.']);
    expect(types(heard)).toEqual(['gather']);
    expect(s.restaurant.store.parties.size).toBe(0);
    const row = await s.call.store.callById(id);
    expect(row?.skills).toEqual([HOST_SKILLS.joinWaitlist]);
    expect(row?.message).toBeNull();
  });

  it('a number already in line, and a full line, are told so', async () => {
    const s = await setup({ config: { 'waitlist.max_parties': 2 } });
    const join = skillTurn(HOST_SKILLS.joinWaitlist, { partySize: 2, name: 'Ada' });
    await s.ask(join);
    expect(spokenIn((await s.ask(join)).heard)).toEqual([en('alreadyWaiting')]);
    await s.restaurant.waitlist.hostAdd(
      BUSINESS,
      { partySize: 2, guestName: 'Walk-in', phone: null },
      HOST,
      NOW,
    );
    expect(spokenIn((await s.ask(join, STRANGER)).heard)).toEqual([en('waitlistFull')]);
  });

  it('says the current wait from the line and its heuristic — no model call per ring', async () => {
    const s = await setup();
    s.restaurant.ai.isEnabled.mockResolvedValue(true);
    s.restaurant.ai.run.mockResolvedValue({ text: '45' });
    const none = await s.ask(skillTurn(HOST_SKILLS.currentWait, {}));
    expect(spokenIn(none.heard)).toEqual([en('noWait')]);

    for (const name of ['A', 'B']) {
      // oxlint-disable-next-line no-await-in-loop -- joined in order.
      await s.restaurant.waitlist.hostAdd(
        BUSINESS,
        { partySize: 2, guestName: name, phone: null },
        HOST,
        NOW,
      );
    }
    const summary = await s.restaurant.waitlist.summary(BUSINESS, {}, NOW);
    const { heard } = await s.ask(skillTurn(HOST_SKILLS.currentWait, {}));
    expect(spokenIn(heard)).toEqual([
      en('currentWait', { parties: '2', minutes: String(summary.estimatedWaitMinutes) }),
    ]);
    expect(s.restaurant.ai.run).not.toHaveBeenCalled();

    const closed = await setup({ waitlistOpen: false });
    expect(spokenIn((await closed.ask(skillTurn(HOST_SKILLS.currentWait, {}))).heard)).toEqual([
      en('waitlistClosed'),
    ]);
  });
});

describe('dietary questions and ordering links by phone (P99b · RST-3)', () => {
  async function withMenu(options: HostOptions = {}) {
    const s = await setup(options);
    const actor = { userId: OWNER, flags: {} };
    const menu = await s.menus.createMenu(actor, BUSINESS, { name: 'Dinner', currency: 'GBP' });
    const mains = await s.menus.createSection(actor, BUSINESS, menu.id, { name: 'Mains' });
    const dishes = [
      { name: 'Mushroom risotto', dietary: ['vegetarian', 'gluten_free'] },
      { name: 'Lentil stew', dietary: ['vegan', 'vegetarian', 'halal'] },
      { name: 'Chickpea curry', dietary: ['vegan'], available: false },
      { name: 'Beef burger', dietary: [] },
      { name: 'Beef stew', dietary: [] },
    ];
    for (const dish of dishes) {
      // oxlint-disable-next-line no-await-in-loop -- menu order is creation order.
      await s.menus.createItem(actor, BUSINESS, mains.id, {
        priceMinor: 1500,
        ...dish,
        dietary: dish.dietary.filter((key) => key !== 'halal'),
      });
    }
    return s;
  }

  it('names the available dishes carrying a mark, and always asks about allergies', async () => {
    const s = await withMenu();
    const { heard } = await s.ask(skillTurn(HOST_SKILLS.dietary, { mark: 'Vegan dishes' }));
    expect(spokenIn(heard)).toEqual([
      `${en('dietaryDishes', { mark: 'Vegan', dishes: 'Lentil stew' })} ${en('allergyCaveat')}`,
    ]);
  });

  it('reads a dish’s marks from the catalogue, and refuses to guess between two dishes', async () => {
    const s = await withMenu();
    const risotto = await s.ask(skillTurn(HOST_SKILLS.dietary, { dish: 'the risotto' }));
    expect(spokenIn(risotto.heard)).toEqual([
      `Mushroom risotto is marked Vegetarian and Gluten free. ${en('allergyCaveat')}`,
    ]);
    const burger = await s.ask(skillTurn(HOST_SKILLS.dietary, { dish: 'beef burger' }));
    expect(spokenIn(burger.heard)).toEqual([
      `${en('dishNoMarks', { dish: 'Beef burger' })} ${en('allergyCaveat')}`,
    ]);
    const stew = await s.ask(skillTurn(HOST_SKILLS.dietary, { dish: 'stew' }));
    expect(spokenIn(stew.heard)).toEqual([
      `${en('dishUnknown', { dish: 'stew' })} ${en('allergyCaveat')}`,
    ]);
  });

  it('a mark the catalogue does not list is answered with the marks it does (never a retired one)', async () => {
    const s = await withMenu();
    const { heard } = await s.ask(skillTurn(HOST_SKILLS.dietary, { mark: 'halal' }));
    expect(spokenIn(heard)).toEqual([
      `${en('unknownMark', { marks: 'Vegan, Vegetarian, and Gluten free' })} ${en('allergyCaveat')}`,
    ]);
  });

  it('with no menu on file it says so rather than guessing', async () => {
    const s = await setup();
    const { heard } = await s.ask(skillTurn(HOST_SKILLS.dietary, { mark: 'vegan' }));
    expect(spokenIn(heard)).toEqual([en('noMenu')]);
  });

  it('texts the takeout link as a `phone` referral and says so', async () => {
    const s = await setup();
    const { id, heard } = await s.ask(skillTurn(HOST_SKILLS.orderLink, {}));
    expect(spokenIn(heard)).toEqual([en('orderLinkSent', { mode: 'takeout' })]);

    const referrals = [...s.orderingStore.referrals.values()];
    expect(referrals).toEqual([expect.objectContaining({ surface: 'phone', mode: 'takeout' })]);
    expect(s.call.triggers).toContainEqual(
      expect.objectContaining({
        templateKey: 'business.receptionist_link',
        recipients: [{ phone: CALLER, locale: 'en-US' }],
        variables: expect.objectContaining({ url: 'https://oldhall.example/order' }),
      }),
    );
    expect((await s.call.store.callById(id))?.links).toEqual(['takeout']);
  });

  it('a mode the restaurant has no link for is spoken, and nothing is texted', async () => {
    const s = await setup();
    const { heard } = await s.ask(skillTurn(HOST_SKILLS.orderLink, { mode: 'catering' }));
    expect(spokenIn(heard)).toEqual([en('noOrderLink', { mode: 'catering' })]);
    expect(s.orderingStore.referrals.size).toBe(0);
    expect(s.call.triggers.filter((t) => t.templateKey === 'business.receptionist_link')).toEqual(
      [],
    );
  });
});

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
