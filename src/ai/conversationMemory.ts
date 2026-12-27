import { containsSensitiveLeak, sanitizeNlInput } from './aiGuardrails';

export interface ConversationTurn {
  user: string;
  botAction: string;
  eventRefHint?: string | null;
}

interface StoredTurn extends ConversationTurn {
  at: number;
}

const MAX_TURNS = 6;
const TURN_TTL_MS = 20 * 60_000;
const MAX_USER_CHARS = 160;
const MAX_ACTION_CHARS = 120;
const MAX_KEYS = 500;

function clip(value: string, maxChars: number): string {
  const cleaned = sanitizeNlInput(value).replace(/\s+/g, ' ');

  if ([...cleaned].length <= maxChars) {
    return cleaned;
  }

  return `${[...cleaned].slice(0, maxChars - 1).join('')}…`;
}

export class ConversationMemory {
  private readonly store = new Map<string, StoredTurn[]>();

  private key(chatId: number, userId: number): string {
    return `${chatId}:${userId}`;
  }

  private prune(chatId: number, userId: number, nowMs: number): StoredTurn[] {
    const k = this.key(chatId, userId);
    const existing = this.store.get(k);

    if (!existing) {
      return [];
    }

    const fresh = existing.filter((turn) => nowMs - turn.at <= TURN_TTL_MS);

    if (!fresh.length) {
      this.store.delete(k);

      return [];
    }

    if (fresh.length !== existing.length) {
      this.store.set(k, fresh);
    }

    return fresh;
  }

  getRecent(chatId: number, userId: number, nowMs = Date.now()): ConversationTurn[] {
    return this.prune(chatId, userId, nowMs).map(({ user, botAction, eventRefHint }) => ({
      user,
      botAction,
      ...(eventRefHint ? { eventRefHint } : {}),
    }));
  }

  record(chatId: number, userId: number, turn: ConversationTurn, nowMs = Date.now()): void {
    const userText = clip(turn.user, MAX_USER_CHARS);
    const botAction = clip(turn.botAction, MAX_ACTION_CHARS);

    if (
      !userText ||
      !botAction ||
      containsSensitiveLeak(userText) ||
      containsSensitiveLeak(botAction)
    ) {
      return;
    }

    const k = this.key(chatId, userId);
    const current = this.prune(chatId, userId, nowMs);

    current.push({
      user: userText,
      botAction,
      ...(turn.eventRefHint ? { eventRefHint: clip(turn.eventRefHint, 40) } : {}),
      at: nowMs,
    });

    while (current.length > MAX_TURNS) {
      current.shift();
    }

    // Refresh insertion order for simple bounded LRU eviction.
    this.store.delete(k);
    this.store.set(k, current);

    if (this.store.size > MAX_KEYS) {
      const oldest = this.store.keys().next().value;

      if (oldest !== undefined) {
        this.store.delete(oldest);
      }
    }
  }

  clear(chatId?: number, userId?: number): void {
    if (chatId === undefined || userId === undefined) {
      this.store.clear();

      return;
    }

    this.store.delete(this.key(chatId, userId));
  }
}

export const conversationMemory = new ConversationMemory();
