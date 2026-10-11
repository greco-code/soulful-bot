import { createHash } from 'node:crypto';
import { DraftInputError } from './eventDraftValues';
import type { Pool, PoolClient } from 'pg';

export const purposes = ['registrations', 'announcements', 'admin', 'notifications'] as const;

export type Purpose = (typeof purposes)[number];

export interface Destination {
  id: number;
  organisation_id: number;
  chat_id: string;
  topic_id: number;
  name: string;
  chat_title?: string | null;
  purposes: Purpose[];
  is_private: boolean;
}

export interface EventScope {
  organisationId: number;
  chatId: number;
  topicId: number;
}

export function positiveId(value: string): number {
  const id = Number(value);

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) {
    throw new Error('Некорректный ID');
  }

  return id;
}

function nameValue(value: string): string {
  const name = value.trim();

  if (!name || name.length > 100) {
    throw new Error('Название должно содержать от 1 до 100 символов');
  }

  return name;
}

export class OrganisationService {
  constructor(private readonly pool: Pool) {}

  async bootstrapAppAdmin(userId: number): Promise<void> {
    positiveId(String(userId));
    await this.pool.query('INSERT INTO app_admins (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [
      userId,
    ]);
  }

  async isAppAdmin(userId: number): Promise<boolean> {
    return !!(await this.pool.query('SELECT 1 FROM app_admins WHERE user_id=$1', [userId]))
      .rowCount;
  }

  async canManage(userId: number, organisationId: number): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM organisations WHERE id = $2 AND (
      EXISTS (SELECT 1 FROM app_admins WHERE user_id = $1) OR
      EXISTS (SELECT 1 FROM organisation_admins WHERE organisation_id = $2 AND user_id = $1))`,
      [userId, organisationId],
    );

    return result.rowCount === 1;
  }

  private async transaction<T>(action: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const result = await action(client);

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async requireManager(client: PoolClient, actor: number, org: number): Promise<number> {
    // All organisation mutations share this lock, including admin removal.
    const exists = await client.query<{ settings_revision: number }>(
      'SELECT settings_revision FROM organisations WHERE id = $1 FOR UPDATE',
      [org],
    );

    const app = await client.query('SELECT user_id FROM app_admins WHERE user_id = $1 FOR SHARE', [
      actor,
    ]);

    const member = await client.query(
      'SELECT 1 FROM organisation_admins WHERE organisation_id = $1 AND user_id = $2',
      [org, actor],
    );

    if (!exists.rowCount || (!app.rowCount && !member.rowCount)) {
      throw new Error('Нет доступа');
    }

    return exists.rows[0].settings_revision;
  }

  async create(
    actor: number,
    name: string,
    initialAdmin: number,
    creationKey?: string,
  ): Promise<number> {
    name = nameValue(name);
    positiveId(String(initialAdmin));

    return this.transaction(async (client) => {
      const admin = await client.query(
        'SELECT user_id FROM app_admins WHERE user_id = $1 FOR SHARE',
        [actor],
      );

      if (!admin.rowCount) {
        throw new Error('Нет доступа');
      }

      const fingerprint = createHash('sha256')
        .update(JSON.stringify([actor, name, initialAdmin]))
        .digest('hex');

      if (creationKey) {
        if (!/^[a-f0-9-]{36}$/.test(creationKey)) {
          throw new DraftInputError('Форма организации недоступна.');
        }

        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          `org-create:${creationKey}`,
        ]);

        const previous = (
          await client.query<{ id: number; creation_fingerprint: string }>(
            'SELECT id,creation_fingerprint FROM organisations WHERE creation_key=$1',
            [creationKey],
          )
        ).rows[0];

        if (previous) {
          if (previous.creation_fingerprint !== fingerprint) {
            throw new DraftInputError(
              'Форма уже использована. Выберите созданную организацию через /menu.',
            );
          }

          return previous.id;
        }
      }

      const { rows } = await client.query<{ id: number }>(
        'INSERT INTO organisations (name,creation_key,creation_fingerprint) VALUES ($1,$2,$3) RETURNING id',
        [name, creationKey ?? null, creationKey ? fingerprint : null],
      );

      await client.query(
        'INSERT INTO organisation_admins (organisation_id, user_id) VALUES ($1, $2)',
        [rows[0].id, initialAdmin],
      );

      return rows[0].id;
    });
  }

  async list(actor: number): Promise<{ id: number; name: string }[]> {
    const { rows } = await this.pool.query(
      `SELECT id, name FROM organisations WHERE
      EXISTS (SELECT 1 FROM app_admins WHERE user_id = $1) OR
      EXISTS (SELECT 1 FROM organisation_admins WHERE organisation_id = organisations.id AND user_id = $1)
      ORDER BY id`,
      [actor],
    );

    return rows;
  }

  async setAdmin(
    actor: number,
    org: number,
    user: number,
    enabled: boolean,
    expectedRevision?: number,
  ): Promise<void> {
    positiveId(String(user));
    await this.transaction(async (client) => {
      const revision = await this.requireManager(client, actor, org);

      if (expectedRevision !== undefined && expectedRevision !== revision) {
        throw new DraftInputError(
          'Настройки организации изменились. Запросите новый предпросмотр.',
        );
      }

      if (enabled) {
        await client.query(
          'INSERT INTO organisation_admins (organisation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [org, user],
        );
      } else {
        const count = await client.query(
          'SELECT count(*)::INTEGER AS count FROM organisation_admins WHERE organisation_id = $1',
          [org],
        );

        const target = await client.query(
          'SELECT 1 FROM organisation_admins WHERE organisation_id = $1 AND user_id = $2',
          [org, user],
        );

        if (target.rowCount && count.rows[0].count <= 1) {
          throw new Error('Нельзя удалить последнего администратора организации');
        }

        await client.query(
          'DELETE FROM organisation_admins WHERE organisation_id = $1 AND user_id = $2',
          [org, user],
        );
      }

      await client.query(
        'UPDATE organisations SET settings_revision=settings_revision+1 WHERE id=$1',
        [org],
      );
    });
  }

  async admins(actor: number, org: number): Promise<string[]> {
    return this.transaction(async (client) => {
      await this.requireManager(client, actor, org);

      return (
        await client.query<{ user_id: string }>(
          'SELECT user_id FROM organisation_admins WHERE organisation_id = $1 ORDER BY user_id',
          [org],
        )
      ).rows.map((row) => row.user_id);
    });
  }

  async bind(
    actor: number,
    org: number,
    chatId: number,
    topicId: number,
    name: string,
    selected: Purpose[],
    isPrivate: boolean,
    expectedRevision?: number,
  ): Promise<void> {
    name = nameValue(name);

    if (
      !Number.isSafeInteger(chatId) ||
      chatId === 0 ||
      !Number.isInteger(topicId) ||
      topicId < 0 ||
      !selected.length ||
      selected.some((value) => !purposes.includes(value))
    ) {
      throw new Error('Некорректное назначение чата');
    }

    if (selected.includes('notifications') && !isPrivate) {
      throw new Error('Уведомления требуют приватного назначения');
    }

    await this.transaction(async (client) => {
      const revision = await this.requireManager(client, actor, org);

      if (expectedRevision !== undefined && expectedRevision !== revision) {
        throw new DraftInputError(
          'Настройки организации изменились. Запросите новый предпросмотр.',
        );
      }

      // Never transfer another organisation's binding through an upsert.
      const result = await client.query(
        `INSERT INTO destinations (organisation_id, chat_id, topic_id, name, purposes, is_private)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (chat_id, topic_id) DO UPDATE
        SET name = EXCLUDED.name, purposes = EXCLUDED.purposes, is_private = EXCLUDED.is_private
        WHERE destinations.organisation_id = EXCLUDED.organisation_id RETURNING id`,
        [org, chatId, topicId, name, [...new Set(selected)], isPrivate],
      );

      if (!result.rowCount) {
        throw new Error('Чат или тема уже назначены другой организации');
      }

      await client.query(
        'UPDATE organisations SET settings_revision=settings_revision+1 WHERE id=$1',
        [org],
      );
    });
  }

  async destinations(actor: number, org: number): Promise<Destination[]> {
    return this.transaction(async (client) => {
      await this.requireManager(client, actor, org);

      return (
        await client.query<Destination>(
          'SELECT * FROM destinations WHERE organisation_id = $1 ORDER BY id',
          [org],
        )
      ).rows;
    });
  }

  async unbind(
    actor: number,
    org: number,
    destinationId: number,
    expectedRevision?: number,
  ): Promise<void> {
    await this.transaction(async (client) => {
      const revision = await this.requireManager(client, actor, org);

      if (expectedRevision !== undefined && expectedRevision !== revision) {
        throw new DraftInputError(
          'Настройки организации изменились. Запросите новый предпросмотр.',
        );
      }

      const result = await client
        .query('DELETE FROM destinations WHERE organisation_id = $1 AND id = $2 RETURNING id', [
          org,
          destinationId,
        ])
        .catch((error: unknown) => {
          if (error && typeof error === 'object' && 'code' in error && error.code === '23503') {
            throw new DraftInputError(
              'Назначение используется сохранёнными событиями или публикациями. Удаление отменено.',
            );
          }

          throw error;
        });

      if (!result.rowCount) {
        throw new Error('Назначение не найдено');
      }

      await client.query(
        'UPDATE organisations SET settings_revision=settings_revision+1 WHERE id=$1',
        [org],
      );
    });
  }

  async recordChatTitle(chatId: number, topicId: number, title: string): Promise<void> {
    await this.pool.query(
      `UPDATE destinations SET chat_title=$3 WHERE chat_id=$1 AND topic_id=$2 AND chat_title IS DISTINCT FROM $3`,
      [chatId, topicId, title.slice(0, 256)],
    );
  }

  async resolve(chatId: number, topicId: number): Promise<Destination | null> {
    const { rows } = await this.pool.query<Destination>(
      'SELECT * FROM destinations WHERE chat_id = $1 AND topic_id = $2',
      [chatId, topicId],
    );

    return rows[0] || null;
  }
}
