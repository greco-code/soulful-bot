import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import {
  AttendanceService,
  type AttendanceAction,
  type AttendanceRequest,
  type AttendanceResult,
  type AttendanceStatus,
} from '../../src/features/attendance/attendanceService';

const port = Number(process.env.TEST_PG_PORT);

if (
  !/^soulful-test-[a-f0-9-]+$/.test(process.env.TEST_PG_CONTAINER || '') ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535
) {
  throw new Error('Run through yarn test:integration');
}

const pool = new Pool({
  host: '127.0.0.1',
  port,
  user: 'soulful_test',
  password: 'disposable-test-only',
  database: 'soulful_test',
  ssl: false,
});
const service = new AttendanceService(pool);
const organisations = new OrganisationService(pool);

type Person = { user_id: string | null; guest_of_user_id: string | null; name: string };

type Change = Person & { change_type: 'added' | 'removed' };

// An in-memory roster model: no SQL, production helpers or inferred database results.
class Roster {
  people: Person[] = [];

  history: Change[] = [];

  constructor(readonly capacity: number) {}

  apply(actorId: number, action: AttendanceAction): AttendanceResult {
    const before = this.people.length;
    const account = String(actorId);
    const owner = this.people.find((person) => person.user_id === account);
    const name = 'name' in action ? action.name.trim() : '';
    let status: AttendanceStatus = 'changed';
    let addition: Person | undefined;
    let removals: Person[] = [];
    let matchedName: string | undefined;

    switch (action.kind) {
      case 'register':
        if (owner) {
          status = 'already_registered';
        } else {
          addition = { name, user_id: account, guest_of_user_id: null };
        }

        break;
      case 'add_guest':
        if (!owner) {
          status = 'not_registered';
        } else {
          addition = { name: `${owner.name} (+1)`, user_id: null, guest_of_user_id: account };
        }

        break;
      case 'unregister':
        if (!owner) {
          status = 'not_registered';
        } else {
          removals = this.people.filter(
            (person) => person.user_id === account || person.guest_of_user_id === account,
          );
        }

        break;

      case 'remove_guest': {
        const guest = this.people.filter((person) => person.guest_of_user_id === account).at(-1);

        if (!owner) {
          status = 'not_registered';
        } else if (!guest) {
          status = 'no_guest';
        } else {
          removals = [guest];
        }

        break;
      }

      case 'manual_add':
        if (this.people.some((person) => person.name === name)) {
          status = 'already_present';
        } else {
          addition = { name, user_id: null, guest_of_user_id: null };
        }

        break;

      case 'manual_remove': {
        const matches = this.people.filter((person) => person.name === name);

        if (!matches.length) {
          status = 'not_present';
        } else if (matches.length > 1) {
          status = 'ambiguous';
        } else {
          const selected = matches[0];

          matchedName = selected.name;
          removals = this.people.filter(
            (person) =>
              person === selected ||
              (selected.user_id !== null && person.guest_of_user_id === selected.user_id),
          );
        }

        break;
      }
    }

    if (addition && before === this.capacity) {
      status = 'full';
      addition = undefined;
    }

    this.people = this.people.filter((person) => !removals.includes(person));
    this.history.push(
      ...removals.map((person) => ({ ...person, change_type: 'removed' as const })),
    );

    if (addition) {
      this.people.push(addition);
      this.history.push({ ...addition, change_type: 'added' });
    }

    return {
      status,
      before,
      after: this.people.length,
      maxAttendees: this.capacity,
      replayed: false,
      ...(matchedName ? { matchedName } : {}),
    };
  }
}

function random(seed: number): (size: number) => number {
  let state = seed;

  return (size) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

    return Math.floor((state / 4294967296) * size);
  };
}

let base: AttendanceRequest;
let foreignOrganisation: number;

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  const organisationId = await organisations.create(1, 'Sequence club', 10);

  foreignOrganisation = await organisations.create(1, 'Other club', 20);
  await organisations.bind(10, organisationId, -1001, 5, 'Players', ['registrations'], false);

  const event = (
    await pool.query<{ id: number }>(
      `INSERT INTO events(organisation_id,chat_id,topic_id,message_id,description,max_attendees)
       VALUES($1,-1001,5,77,'Sequence event',3) RETURNING id`,
      [organisationId],
    )
  ).rows[0];

  base = {
    organisationId,
    eventId: event.id,
    actorId: 100,
    requestKey: 'sequence',
    source: { chatId: -1001, topicId: 5, messageId: 77 },
    action: { kind: 'register', name: 'Player' },
  };
});
afterAll(() => pool.end());

it.each([1, 17, 42, 101, 1009, 65537])(
  'preserves roster, history, capacity, isolation and replay invariants across generated sequence seed %s',
  async (seed) => {
    const next = random(seed);
    const capacity = 1 + next(7);
    const model = new Roster(capacity);
    const originals: { request: AttendanceRequest; result: AttendanceResult }[] = [];
    const names = ['  玩家 😀  ', 'Жора', 'Zoë', "O'Brien <&>", 'x'.repeat(100)];

    const kinds: AttendanceAction['kind'][] = [
      'register',
      'unregister',
      'add_guest',
      'remove_guest',
      'manual_add',
      'manual_remove',
    ];

    await service.setCapacity({ ...base, actorId: 10 }, capacity);

    for (let index = 0; index < 60; index++) {
      const kind = kinds[next(kinds.length)];
      const name = names[next(names.length)];

      const action: AttendanceAction =
        kind === 'unregister' || kind === 'remove_guest'
          ? { kind }
          : kind === 'manual_add_guests'
            ? { kind, name, guests: 1 }
            : { kind, name };

      const request: AttendanceRequest = {
        ...base,
        actorId: kind.startsWith('manual_') ? 10 : 100 + next(4),
        requestKey: `${seed}:${index}`,
        action,
      };

      if (index % 11 === 10) {
        const original = originals[next(originals.length)];

        expect(await new AttendanceService(pool).change(original.request)).toEqual({
          ...original.result,
          replayed: true,
        });
      } else if (index % 13 === 12) {
        await expect(
          service.change({
            ...request,
            organisationId: index % 2 ? foreignOrganisation : base.organisationId,
            source: { ...base.source, topicId: index % 2 ? 5 : 6 },
          }),
        ).rejects.toThrow();
      } else {
        const expected = model.apply(request.actorId, action);
        const result = await service.change(request);

        expect({ seed, index, action, result }).toEqual({ seed, index, action, result: expected });
        originals.push({ request, result: expected });
      }

      const actual = (
        await pool.query<Person>(
          'SELECT user_id,guest_of_user_id,name FROM attendees WHERE event_id=$1 ORDER BY id',
          [base.eventId],
        )
      ).rows;

      expect(actual).toEqual(model.people);
      expect(actual.length).toBeLessThanOrEqual(capacity);
      const accounts = actual.flatMap((person) => (person.user_id ? [person.user_id] : []));

      expect(new Set(accounts).size).toBe(accounts.length);

      for (const guest of actual.filter((person) => person.guest_of_user_id)) {
        expect(accounts).toContain(guest.guest_of_user_id);
      }

      expect(
        (
          await pool.query<Change>(
            'SELECT user_id,guest_of_user_id,name,change_type FROM attendance_history WHERE event_id=$1 ORDER BY id',
            [base.eventId],
          )
        ).rows,
      ).toEqual(model.history);
      expect(
        Number((await pool.query('SELECT count(*) FROM attendance_operations')).rows[0].count),
      ).toBe(originals.length);
    }
  },
);
