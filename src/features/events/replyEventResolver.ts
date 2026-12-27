import type { PoolClient } from 'pg';
import { torontoDate } from './eventDraftValues';

const RUSSIAN_MONTHS: Record<string, string> = {
  января: '01',
  янв: '01',
  февраля: '02',
  фев: '02',
  марта: '03',
  мар: '03',
  апреля: '04',
  апр: '04',
  мая: '05',
  май: '05',
  июня: '06',
  июн: '06',
  июля: '07',
  июл: '07',
  августа: '08',
  авг: '08',
  сентября: '09',
  сен: '09',
  сент: '09',
  октября: '10',
  окт: '10',
  ноября: '11',
  ноя: '11',
  декабря: '12',
  дек: '12',
};

export interface ReplyMessageRef {
  messageId: number;
  text?: string | null;
  fromBot: boolean;
}

export function extractReplyMessageText(
  reply: { text?: string; caption?: string } | undefined,
): string | null {
  const raw = reply?.text ?? reply?.caption;

  return raw ? raw.trim() : null;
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
    const ruMatch = text.match(/\b(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4})(?:\s*г\.?)?)?/iu);

    if (ruMatch) {
      const month = RUSSIAN_MONTHS[ruMatch[2].toLowerCase()];

      if (month) {
        const day = ruMatch[1].padStart(2, '0');
        const year = ruMatch[3] ?? torontoDate(now).slice(0, 4);

        date = `${year}-${month}-${day}`;
      }
    }
  }

  let venue: string | null = null;
  const pinMatch = text.match(/📍\s*([^\n]+)/u);

  if (pinMatch) {
    const cleaned = pinMatch[1].trim();

    if (cleaned && cleaned !== 'Площадка не указана') {
      venue = cleaned;
    }
  }

  if (!venue) {
    const dashMatch = text.match(/\s[—–-]\s([^—–\n]+?)\s[—–-]\s\d{1,2}:\d{2}/u);

    if (dashMatch) {
      const cleaned = dashMatch[1].trim();

      if (cleaned && cleaned !== 'Площадка не указана') {
        venue = cleaned;
      }
    }
  }

  return { date, venue };
}

/**
 * Resolves a replied-to message to an event ID within a single organisation using 3 ordered layers:
 * (a) DB message links (events, event_publications, event_cards, attendee_broadcasts)
 * (b) Explicit event ID in replied bot text/caption (e.g. `ID события: 5` or `#5`)
 * (c) Unique date (+ venue) match in replied bot text/caption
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

  // (a) DB message links across registration posts, announcements/admin alerts, event cards, and broadcasts.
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

  if (!reply.fromBot || !reply.text) {
    return null;
  }

  // (b) Explicit event ID parsed from the bot's own replied message, strictly scoped to this organisation.
  const explicitId = parseEventIdFromMessageText(reply.text);

  if (explicitId !== null) {
    const found = (
      await client.query<{ id: number }>(
        `SELECT id FROM events
         WHERE organisation_id = $1
           AND id = $2
           AND ($5::BOOLEAN = FALSE OR (chat_id = $3 AND topic_id = $4))
         LIMIT 1`,
        [organisationId, explicitId, chatId, topicId, restrictToChat],
      )
    ).rows[0];

    if (found) {
      return found.id;
    }
  }

  // (c) Unique date + venue fallback parsed from the bot's own replied message.
  const { date, venue } = parseDateAndVenueFromMessageText(reply.text);

  if (!date) {
    return null;
  }

  const byDate = (
    await client.query<{ id: number; venue: string | null }>(
      `SELECT id, snapshot->'snapshot'->'venue'->>'name' AS venue
       FROM events
       WHERE organisation_id = $1
         AND to_char(starts_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') = $2
         AND ($5::BOOLEAN = FALSE OR (chat_id = $3 AND topic_id = $4))`,
      [organisationId, date, chatId, topicId, restrictToChat],
    )
  ).rows;

  if (byDate.length === 1) {
    return byDate[0].id;
  }

  if (byDate.length > 1 && venue) {
    const needle = venue.toLocaleLowerCase('ru-RU');

    const matched = byDate.filter(
      (row) => row.venue && row.venue.toLocaleLowerCase('ru-RU') === needle,
    );

    if (matched.length === 1) {
      return matched[0].id;
    }

    const partial = byDate.filter(
      (row) =>
        row.venue &&
        (row.venue.toLocaleLowerCase('ru-RU').includes(needle) ||
          needle.includes(row.venue.toLocaleLowerCase('ru-RU'))),
    );

    if (partial.length === 1) {
      return partial[0].id;
    }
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
