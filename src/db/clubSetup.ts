import type { Pool } from 'pg';
import { createHash } from 'node:crypto';
import { parseSettings } from '../features/events/eventDraftValues';
import { assertMigrationsCurrent } from './migrations';
import { withTransaction } from './transaction';

const creationKey = 'soulful-mafclub-release-v1';
const george = 462255780;
const admins = [george, 241464217, 5017425358, 8535279915];

const defaults = parseSettings({
  startTime: '17:00',
  endTime: '22:00',
  price: 20,
  currency: 'CAD',
  min: 11,
  max: 25,
  template: 'Записываемся!',
  payment:
    'Ну и friendly reminder: игровой номерок за столом можно получить только после оплаты игрового вечера в размере ${{price}} {{currency}} (e-transfer)\n\nEmail для перевода:\n\nsoulfulmafiaclubtoronto@gmail.com',
});

const venues = [
  {
    name: '50 High Park Ave',
    startTime: '17:00',
    endTime: '22:00',
    parking: 'Паркинг в билдинге (пишите @alinka12110 )',
  },
  {
    name: '90 Stadium Road',
    startTime: '18:00',
    endTime: '23:00',
    parking: 'Паркинг в билдинге (пишите @George_vesper )',
  },
];

// One-time preset, not a synchroniser: later edits and revoked roles must survive reruns.
// No Telegram clients, application startup imports or delivery work are created here.
export async function setupClub(pool: Pool): Promise<number> {
  return withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(734218, 2)');
    await assertMigrationsCurrent(client);

    const existing = await client.query<{ id: number }>(
      'SELECT id FROM organisations WHERE creation_key=$1',
      [creationKey],
    );

    if (existing.rows[0]) {
      return existing.rows[0].id;
    }

    const populated = await client.query<{ populated: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM organisations) OR EXISTS (SELECT 1 FROM events)
       OR EXISTS (SELECT 1 FROM admins) OR EXISTS (SELECT 1 FROM app_admins) AS populated`,
    );

    if (populated.rows[0].populated) {
      throw new Error('Club setup requires an empty database or a previously completed setup');
    }

    const fingerprint = createHash('sha256')
      .update(JSON.stringify([defaults, admins, venues]))
      .digest('hex');

    const { rows } = await client.query<{ id: number }>(
      'INSERT INTO organisations(name,creation_key,creation_fingerprint,event_defaults) VALUES ($1,$2,$3,$4) RETURNING id',
      ['Soulful Mafclub', creationKey, fingerprint, defaults],
    );
    const id = rows[0].id;

    await client.query('INSERT INTO app_admins(user_id) VALUES ($1)', [george]);

    for (const admin of admins) {
      await client.query(
        'INSERT INTO organisation_admins(organisation_id,user_id) VALUES ($1,$2)',
        [id, admin],
      );
    }

    for (const venue of venues) {
      const saved = await client.query<{ id: number }>(
        'INSERT INTO venues(organisation_id,name,address,parking,contact,defaults) VALUES ($1,$2,$2,$3,$4,$5) RETURNING id',
        [id, venue.name, venue.parking, '', { startTime: venue.startTime, endTime: venue.endTime }],
      );

      if (venue.name === '50 High Park Ave') {
        await client.query('UPDATE organisations SET default_venue_id=$1 WHERE id=$2', [
          saved.rows[0].id,
          id,
        ]);
      }
    }

    return id;
  });
}
