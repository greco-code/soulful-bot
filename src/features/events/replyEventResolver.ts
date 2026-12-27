import type { PoolClient } from 'pg';
import type { InlineKeyboardMarkup, MessageEntity } from 'grammy/types';
import { torontoDate } from './eventDraftValues';

const RUSSIAN_MONTHS: Record<string, string> = {
  января: '01',
  январь: '01',
  янв: '01',
  февраля: '02',
  февраль: '02',
  фев: '02',
  марта: '03',
  март: '03',
  мар: '03',
  апреля: '04',
  апрель: '04',
  апр: '04',
  мая: '05',
  май: '05',
  июня: '06',
  июнь: '06',
  июн: '06',
  июля: '07',
  июль: '07',
  июл: '07',
  августа: '08',
  август: '08',
  авг: '08',
  сентября: '09',
  сентябрь: '09',
  сен: '09',
  сент: '09',
  октября: '10',
  октябрь: '10',
  окт: '10',
  ноября: '11',
  ноябрь: '11',
  ноя: '11',
  нояб: '11',
  декабря: '12',
  декабрь: '12',
  дек: '12',
};

const CALLBACK_EVENT_ID_PATTERNS: readonly RegExp[] = [
  /^p:a:(?:r|u|uk|g|d|f):([1-9]\d{0,9})(?::|$)/,
  /^p:c:([1-9]\d{0,9})(?::|$)/,
  /^ev:(?:card|status|retry|roster|addp|rmp|rmc|rmok|bcast|history|edit|notifications|pins|cancel|cancelok|gpick|gadd):([1-9]\d{0,9})(?::|$)/,
  /^ui:[a-z0-9]+:(?:toggle|notifydest|nd|notifications|inherit|pin|pinreset|pinevent):([1-9]\d{0,9})(?::|$)/i,
  /^(?:add|remove|addGuest|removeGuest):([1-9]\d{0,9})$/,
];

const TELEGRAM_POST_LINK_RE =
  /(?:https?:\/\/)?(?:t\.me|telegram\.me)\/c\/([1-9]\d*)\/([1-9]\d*)(?:\/([1-9]\d*))?(?=[/?#\s.,;:!?)\]]|$)/gi;

const RU_DATE_RE =
  /(?:^|[^\d])(\d{1,2})\s+([а-яё]+)\.?(?:\s+(\d{4})(?:\s*г\.?)?)?(?=$|[^\p{L}\d])/giu;

export interface ReplyMessageSource {
  message_id: number;
  text?: string;
  caption?: string;
  entities?: MessageEntity[];
  caption_entities?: MessageEntity[];
  reply_markup?: InlineKeyboardMarkup;
  from?: { id: number };
}

export interface ReplyMessageRef {
  messageId: number;
  text?: string | null;
  entities?: readonly MessageEntity[];
  replyMarkup?: InlineKeyboardMarkup | null;
  fromBot: boolean;
}

export interface TelegramPostLink {
  chatId: string;
  topicId: number | null;
  messageId: number;
}

export function extractReplyMessageText(
  reply: { text?: string; caption?: string } | undefined,
): string | null {
  const raw = reply?.text ?? reply?.caption;

  return raw ? raw.trim() : null;
}

export function extractReplyMessageEntities(
  reply: { entities?: MessageEntity[]; caption_entities?: MessageEntity[] } | undefined,
): MessageEntity[] {
  return [...(reply?.entities ?? []), ...(reply?.caption_entities ?? [])];
}

export function buildReplyMessageRef(reply: ReplyMessageSource, botId: number): ReplyMessageRef {
  const raw = reply.text ?? reply.caption;

  return {
    messageId: reply.message_id,
    text: raw && raw.trim() ? raw : null,
    entities: extractReplyMessageEntities(reply),
    replyMarkup: reply.reply_markup ?? null,
    fromBot: reply.from?.id === botId,
  };
}

export function parseEventIdFromMessageText(text: string): number | null {
  const patterns = [
    /ID\s+события\s*[:#№]\s*([1-9]\d{0,9})\b/iu,
    /(?:событи[ея]|игр[аыу])\s*[#№]\s*([1-9]\d{0,9})\b/iu,
    /\bevent\s*(?:id\s*[:#]|#)\s*([1-9]\d{0,9})\b/iu,
    /(?:^|\s)#([1-9]\d{0,9})(?:\s|$|[.,!?;:])/u,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match) {
      const parsed = Number(match[1]);

      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }

  return null;
}

export function parseEventIdFromReplyMarkup(
  replyMarkup: InlineKeyboardMarkup | null | undefined,
): number | null {
  const rows = replyMarkup?.inline_keyboard;

  if (!Array.isArray(rows) || !rows.length) {
    return null;
  }

  const ids = new Set<number>();

  for (const row of rows) {
    if (!Array.isArray(row)) {
      continue;
    }

    for (const btn of row) {
      const data =
        'callback_data' in btn && typeof btn.callback_data === 'string' ? btn.callback_data : '';

      if (!data) {
        continue;
      }

      for (const pattern of CALLBACK_EVENT_ID_PATTERNS) {
        const match = data.match(pattern);

        if (match) {
          const parsed = Number(match[1]);

          if (Number.isSafeInteger(parsed) && parsed > 0) {
            ids.add(parsed);
          }

          break;
        }
      }
    }
  }

  return ids.size === 1 ? [...ids][0] : null;
}

function collectTelegramPostLinksFromString(
  raw: string,
  seen: Set<string>,
  out: TelegramPostLink[],
): void {
  for (const match of raw.matchAll(TELEGRAM_POST_LINK_RE)) {
    const internalChatId = match[1];
    const hasTopic = Boolean(match[3]);
    const topicId = hasTopic ? Number(match[2]) : null;
    const messageId = Number(hasTopic ? match[3] : match[2]);

    if (
      !Number.isSafeInteger(messageId) ||
      messageId <= 0 ||
      (topicId !== null && (!Number.isSafeInteger(topicId) || topicId <= 0))
    ) {
      continue;
    }

    const chatId = `-100${internalChatId}`;
    const key = `${chatId}:${topicId ?? ''}:${messageId}`;

    if (!seen.has(key)) {
      seen.add(key);
      out.push({ chatId, topicId, messageId });
    }
  }
}

export function extractTelegramPostLinks(input: {
  text?: string | null;
  entities?: readonly MessageEntity[];
  replyMarkup?: InlineKeyboardMarkup | null;
}): TelegramPostLink[] {
  const seen = new Set<string>();
  const out: TelegramPostLink[] = [];

  if (input.entities) {
    for (const entity of input.entities) {
      if (entity.type === 'text_link' && typeof entity.url === 'string') {
        collectTelegramPostLinksFromString(entity.url, seen, out);
      } else if (entity.type === 'url' && input.text) {
        const snippet = input.text.slice(entity.offset, entity.offset + entity.length);

        collectTelegramPostLinksFromString(snippet, seen, out);
      }
    }
  }

  if (input.text) {
    collectTelegramPostLinksFromString(input.text, seen, out);
  }

  if (input.replyMarkup?.inline_keyboard) {
    for (const row of input.replyMarkup.inline_keyboard) {
      if (!Array.isArray(row)) {
        continue;
      }

      for (const btn of row) {
        if ('url' in btn && typeof btn.url === 'string') {
          collectTelegramPostLinksFromString(btn.url, seen, out);
        }
      }
    }
  }

  return out;
}

function cleanVenueCandidate(raw: string): string | null {
  const cleaned = raw.replace(/^(?:адрес|локация|площадка)\s*:\s*/iu, '').trim();

  if (!cleaned || cleaned === 'Площадка не указана') {
    return null;
  }

  return cleaned;
}

export function parseDateAndVenueFromMessageText(
  text: string,
  now = new Date(Date.now()),
): { date: string | null; venue: string | null } {
  let date: string | null = null;

  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);

  if (isoMatch) {
    date = isoMatch[1];
  }

  if (!date) {
    const dmyMatch = text.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/);

    if (dmyMatch) {
      date = `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
    }
  }

  if (!date) {
    for (const match of text.matchAll(RU_DATE_RE)) {
      const dayNum = Number(match[1]);
      const month = RUSSIAN_MONTHS[match[2].toLowerCase()];

      if (month && dayNum >= 1 && dayNum <= 31) {
        const day = String(dayNum).padStart(2, '0');
        const year = match[3] ?? torontoDate(now).slice(0, 4);

        date = `${year}-${month}-${day}`;
        break;
      }
    }
  }

  let venue: string | null = null;
  const pinMatch = text.match(/📍\s*([^\n]+)/u);

  if (pinMatch) {
    venue = cleanVenueCandidate(pinMatch[1]);
  }

  if (!venue) {
    const dashMatch = text.match(/\s[—–-]\s([^—–\n]+?)\s[—–-]\s\d{1,2}:\d{2}/u);

    if (dashMatch) {
      venue = cleanVenueCandidate(dashMatch[1]);
    }
  }

  if (!venue) {
    const labelMatch = text.match(/(?:^|\n)\s*(?:Локация|Адрес|Площадка)\s*:\s*([^\n]+)/iu);

    if (labelMatch) {
      venue = cleanVenueCandidate(labelMatch[1]);
    }
  }

  return { date, venue };
}

function parseStartTimeFromMessageText(text: string): string | null {
  const match = text.match(/(?:🕐\s*|[—–-]\s*)(\d{1,2}):(\d{2})(?:\s*[—–-]\s*\d{1,2}:\d{2})?/u);

  if (!match) {
    return null;
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

interface EventScopeCheck {
  organisationId: number;
  chatId: number;
  topicId: number;
  restrictToChat: boolean;
}

async function verifyEventInScope(
  client: PoolClient,
  scope: EventScopeCheck,
  eventId: number,
): Promise<number | null> {
  const found = (
    await client.query<{ id: number }>(
      `SELECT id FROM events
       WHERE organisation_id = $1
         AND id = $2
         AND ($5::BOOLEAN = FALSE OR (chat_id = $3 AND topic_id = $4))
       LIMIT 1`,
      [scope.organisationId, eventId, scope.chatId, scope.topicId, scope.restrictToChat],
    )
  ).rows[0];

  return found?.id ?? null;
}

interface DateVenueRow {
  id: number;
  cancelled: boolean;
  registration_deleted: boolean;
  start_time: string | null;
  snapshot_venue_name: string | null;
  snapshot_venue_address: string | null;
  snapshot_venue_aliases: unknown;
  venue_name: string | null;
  venue_address: string | null;
  venue_aliases: string[] | null;
}

function rowVenueTokens(row: DateVenueRow): string[] {
  const raw: string[] = [];

  for (const value of [
    row.snapshot_venue_name,
    row.snapshot_venue_address,
    row.venue_name,
    row.venue_address,
  ]) {
    if (typeof value === 'string' && value.trim()) {
      raw.push(value.trim().toLocaleLowerCase('ru-RU'));
    }
  }

  if (Array.isArray(row.snapshot_venue_aliases)) {
    for (const alias of row.snapshot_venue_aliases) {
      if (typeof alias === 'string' && alias.trim()) {
        raw.push(alias.trim().toLocaleLowerCase('ru-RU'));
      }
    }
  }

  if (Array.isArray(row.venue_aliases)) {
    for (const alias of row.venue_aliases) {
      if (typeof alias === 'string' && alias.trim()) {
        raw.push(alias.trim().toLocaleLowerCase('ru-RU'));
      }
    }
  }

  return [...new Set(raw)];
}

function pickUniqueCandidate(rows: DateVenueRow[], startTime: string | null): number | null {
  if (rows.length === 1) {
    return rows[0].id;
  }

  if (rows.length === 0) {
    return null;
  }

  const active = rows.filter((row) => !row.cancelled && !row.registration_deleted);

  if (active.length === 1) {
    return active[0].id;
  }

  if (startTime) {
    const pool = active.length > 0 ? active : rows;
    const byTime = pool.filter((row) => row.start_time === startTime);

    if (byTime.length === 1) {
      return byTime[0].id;
    }
  }

  return null;
}

/**
 * Resolves a replied-to message to an event ID within a single organisation using 5 ordered layers:
 * (1) DB message links (events, event_publications, event_cards, attendee_broadcasts)
 * (2) Explicit event ID in replied bot text/caption (e.g. `ID события: 5` or `#5`)
 * (3) Inline keyboard callback_data from the bot's own event card/post
 * (4) Telegram post links (`t.me/c/<chatId>/[<topicId>/]<msgId>`) in text, caption, entities, or URL buttons
 * (5) Russian/ISO/DMY date + venue (name, address, aliases) match in replied bot text/caption
 */
export async function resolveRepliedEventId(
  client: PoolClient,
  scope: {
    organisationId: number;
    chatId: number;
    topicId: number;
    restrictToChat?: boolean;
  },
  reply: ReplyMessageRef,
): Promise<number | null> {
  const { organisationId, chatId, topicId, restrictToChat = false } = scope;
  const checkScope: EventScopeCheck = { organisationId, chatId, topicId, restrictToChat };

  // (1) DB message links across registration posts, announcements/admin alerts, event cards, and broadcasts.
  const linked = (
    await client.query<{ id: number }>(
      `SELECT e.id
       FROM events e
       WHERE e.organisation_id = $1
         AND ($5::BOOLEAN = FALSE OR (e.chat_id = $2 AND e.topic_id = $3))
         AND (
           (e.chat_id = $2 AND e.topic_id = $3 AND e.message_id = $4)
           OR EXISTS (
             SELECT 1 FROM event_publications p
             WHERE p.organisation_id = $1
               AND p.chat_id = $2
               AND p.topic_id = $3
               AND p.message_id = $4
               AND p.event_id = e.id
           )
           OR EXISTS (
             SELECT 1 FROM event_cards c
             LEFT JOIN admin_drafts d
               ON d.id = c.draft_id
              AND d.organisation_id = c.organisation_id
              AND d.confirmed_at IS NOT NULL
             WHERE c.organisation_id = $1
               AND c.chat_id = $2
               AND c.topic_id = $3
               AND c.message_id = $4
               AND COALESCE(c.event_id, d.event_id) = e.id
           )
           OR EXISTS (
             SELECT 1 FROM attendee_broadcasts b
             WHERE b.organisation_id = $1
               AND b.chat_id = $2
               AND b.topic_id = $3
               AND b.message_id = $4
               AND b.event_id = e.id
           )
         )
       LIMIT 1`,
      [organisationId, chatId, topicId, reply.messageId, restrictToChat],
    )
  ).rows[0];

  if (linked) {
    return linked.id;
  }

  if (!reply.fromBot) {
    return null;
  }

  // (2) Explicit event ID parsed from the bot's own replied message, strictly scoped to this organisation.
  if (reply.text) {
    const explicitId = parseEventIdFromMessageText(reply.text);

    if (explicitId !== null) {
      const verified = await verifyEventInScope(client, checkScope, explicitId);

      if (verified !== null) {
        return verified;
      }
    }
  }

  // (3) Inline keyboard callback_data from the bot's own Player/Admin event card or registration post.
  const markupEventId = parseEventIdFromReplyMarkup(reply.replyMarkup);

  if (markupEventId !== null) {
    const verified = await verifyEventInScope(client, checkScope, markupEventId);

    if (verified !== null) {
      return verified;
    }
  }

  // (4) Telegram post links (`t.me/c/<chatId>/[<topicId>/]<msgId>`) in text, caption, entities, or URL buttons.
  const links = extractTelegramPostLinks({
    text: reply.text,
    entities: reply.entities,
    replyMarkup: reply.replyMarkup,
  });

  if (links.length > 0) {
    const resolvedFromLinks = new Set<number>();

    for (const link of links) {
      const byLink = (
        await client.query<{ id: number }>(
          `SELECT e.id
           FROM events e
           WHERE e.organisation_id = $1
             AND ($7::BOOLEAN = FALSE OR (e.chat_id = $5 AND e.topic_id = $6))
             AND (
               (e.chat_id = $2::BIGINT AND e.message_id = $3::BIGINT AND ($4::INTEGER IS NULL OR e.topic_id = $4))
               OR EXISTS (
                 SELECT 1 FROM event_publications p
                 WHERE p.organisation_id = $1
                   AND p.chat_id = $2::BIGINT
                   AND p.message_id = $3::BIGINT
                   AND ($4::INTEGER IS NULL OR p.topic_id = $4)
                   AND p.event_id = e.id
               )
               OR EXISTS (
                 SELECT 1 FROM attendee_broadcasts b
                 WHERE b.organisation_id = $1
                   AND b.chat_id = $2::BIGINT
                   AND b.message_id = $3::BIGINT
                   AND ($4::INTEGER IS NULL OR b.topic_id = $4)
                   AND b.event_id = e.id
               )
             )
           LIMIT 2`,
          [
            organisationId,
            link.chatId,
            link.messageId,
            link.topicId,
            chatId,
            topicId,
            restrictToChat,
          ],
        )
      ).rows;

      for (const row of byLink) {
        resolvedFromLinks.add(row.id);
      }
    }

    if (resolvedFromLinks.size === 1) {
      return [...resolvedFromLinks][0];
    }
  }

  // (5) Unique date + venue (name, address, aliases) fallback parsed from the bot's own replied message.
  if (!reply.text) {
    return null;
  }

  const { date, venue } = parseDateAndVenueFromMessageText(reply.text);

  if (!date) {
    return null;
  }

  const startTime = parseStartTimeFromMessageText(reply.text);

  const byDate = (
    await client.query<DateVenueRow>(
      `SELECT
         e.id,
         COALESCE((e.snapshot->>'cancelled')::boolean, false) AS cancelled,
         e.registration_deleted,
         to_char(e.starts_at AT TIME ZONE 'America/Toronto', 'HH24:MI') AS start_time,
         e.snapshot->'snapshot'->'venue'->>'name' AS snapshot_venue_name,
         e.snapshot->'snapshot'->'venue'->>'address' AS snapshot_venue_address,
         e.snapshot->'snapshot'->'venue'->'aliases' AS snapshot_venue_aliases,
         v.name AS venue_name,
         v.address AS venue_address,
         v.aliases AS venue_aliases
       FROM events e
       LEFT JOIN venues v
         ON v.organisation_id = e.organisation_id
        AND lower(v.name) = lower(e.snapshot->'snapshot'->'venue'->>'name')
       WHERE e.organisation_id = $1
         AND to_char(e.starts_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') = $2
         AND ($5::BOOLEAN = FALSE OR (e.chat_id = $3 AND e.topic_id = $4))`,
      [organisationId, date, chatId, topicId, restrictToChat],
    )
  ).rows;

  if (!byDate.length) {
    return null;
  }

  if (!venue) {
    return pickUniqueCandidate(byDate, startTime);
  }

  const needle = venue.toLocaleLowerCase('ru-RU');

  const exact = byDate.filter((row) => rowVenueTokens(row).some((token) => token === needle));
  const exactWinner = pickUniqueCandidate(exact, startTime);

  if (exactWinner !== null) {
    return exactWinner;
  }

  const partial = byDate.filter((row) =>
    rowVenueTokens(row).some((token) => token.includes(needle) || needle.includes(token)),
  );
  const partialWinner = pickUniqueCandidate(partial, startTime);

  if (partialWinner !== null) {
    return partialWinner;
  }

  if (byDate.length === 1 && rowVenueTokens(byDate[0]).length === 0) {
    return byDate[0].id;
  }

  return null;
}

const CANCEL_EXCLUDED_WORDS =
  /\b(?:запис[ьи]|брон[ьи]|гост[ьяей]|участник|игрок|ник\b|никнейм|черновик|уведомлен|анонс|закреп|админ|чат)/iu;

/**
 * Matches unambiguous Russian/English natural-language requests to cancel an event.
 * Returns `{ matched: true, explicitEventId?: number }` when clearly asking to cancel an event,
 * while strictly ignoring attendance unregister ("отмени запись") or guest removal requests.
 */
export function matchDirectCancelEventRequest(
  rawText: string,
  hasRepliedEvent: boolean,
): { matched: boolean; explicitEventId: number | null } {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || CANCEL_EXCLUDED_WORDS.test(cleaned)) {
    return { matched: false, explicitEventId: null };
  }

  const explicitTarget = cleaned.match(
    /^(?:(?:пожалуйста|пж|pls|please)[,\s]+)?(?:отмен(?:и|ить|ите)|удал(?:и|ить|ите)|аннулир(?:уй|овать)|cancel|delete)\s+(?:(?:эт(?:о|у)|данн(?:ое|ую))\s+)?(?:событи[ея]|игр[уы]|встреч[уы]|мероприяти[ея]|event|game)(?:\s+(?:(?:id\s*[:#]?|[#№])\s*)?([1-9]\d{0,9}))?(?:\s+(?:пожалуйста|пж|pls|please))?[!.\s]*$/iu,
  );

  if (explicitTarget) {
    const id = explicitTarget[1] ? Number(explicitTarget[1]) : null;

    return {
      matched: true,
      explicitEventId: id && Number.isSafeInteger(id) ? id : null,
    };
  }

  if (hasRepliedEvent) {
    const shortReply = cleaned.match(
      /^(?:(?:пожалуйста|пж|pls|please)[,\s]+)?(?:отмен(?:и|ить|ите)|удал(?:и|ить|ите)|cancel|delete)(?:\s+(?:эт[оу]|его|е[её]|this|it))?(?:\s+(?:пожалуйста|пж|pls|please))?[!.\s]*$/iu,
    );

    if (shortReply) {
      return { matched: true, explicitEventId: null };
    }
  }

  return { matched: false, explicitEventId: null };
}
