import type { BotContext } from '../../../types/index';
import type { AdminSession } from '../adminSessionService';
import type { DraftActor } from '../../../types/scope';
import type { EventChoices } from '../../../ai/eventIntent';
import { sanitizeNlInput } from '../../../ai/aiGuardrails';
import { conversationMemory } from '../../../ai/conversationMemory';
import type { SetupPerson } from '../../organisations/commands/aiSetup';
import { eventDrafts } from '../../events/eventDrafts';
import { eventDiscovery } from '../../events/eventDiscovery';
import { buildReplyMessageRef } from '../../events/replyEventResolver';
import { adminSessions } from '../adminSessions';
import { torontoDate, torontoTime } from '../../events/eventDraftValues';
import { extractExplicitDates } from '../../events/nlEventParser';
import { playerProfiles } from '../../profiles/playerProfiles';

export async function loadAiContext(
  ctx: BotContext,
  input: {
    session: AdminSession;
    owner: DraftActor | undefined;
    allowedOrganisations: { id: number; name: string }[];
    appAdmin: boolean;
    request: string;
    referenceTime: string;
    topicId: number;
  },
) {
  const { session, owner, allowedOrganisations, appAdmin, request, referenceTime, topicId } = input;
  const reply = ctx.message?.reply_to_message;
  const today = torontoDate(new Date(referenceTime));

  // Services authorise before loading context. Financial text/rosters are never provider context.
  const configuration = owner ? await eventDrafts.configuration(owner) : undefined;
  const upcoming = owner ? await eventDiscovery.list(owner) : [];
  const past = owner ? await eventDiscovery.list(owner, true) : [];
  const position = session.event_list;

  const searched =
    position && owner
      ? await eventDiscovery.list(owner, position.past, position.page, position.search)
      : [];

  const combined = [...searched.slice(0, 10), ...upcoming.slice(0, 10), ...past.slice(0, 10)];

  // Ensure events on an explicitly requested calendar date are present even when >10 upcoming events exist.
  if (owner) {
    const requestedDates = extractExplicitDates(request, today, 'lookup')
      .filter((entry) => entry.iso && !entry.invalid && entry.kind === 'calendar')
      .map((entry) => entry.iso!);

    for (const isoDate of [...new Set(requestedDates)].slice(0, 2)) {
      const alreadyLoaded = combined.some(
        (event) => event.starts_at && torontoDate(event.starts_at) === isoDate,
      );

      if (!alreadyLoaded) {
        const byDate = await eventDiscovery.list(owner, false, 0, isoDate);

        combined.unshift(...byDate.slice(0, 5));
      }
    }
  }

  const events = [...new Map(combined.map((event) => [event.id, event])).values()];

  const repliedId =
    reply && owner
      ? await eventDiscovery.lookup(owner, reply.message_id, buildReplyMessageRef(reply, ctx.me.id))
      : null;

  if (repliedId && owner && !events.some((row) => row.id === repliedId)) {
    events.unshift(await eventDiscovery.event(owner, repliedId));
  }

  const contextId =
    !reply &&
    owner &&
    session.panel_message_id &&
    session.panel_expires_at &&
    session.panel_expires_at.getTime() > Date.now()
      ? ((await eventDiscovery.mapping(owner, session.panel_message_id, true))?.event_id ?? null)
      : null;

  if (contextId && owner && !events.some((row) => row.id === contextId)) {
    events.unshift(await eventDiscovery.event(owner, contextId));
  }

  const venues = configuration?.venues.slice(0, 40) ?? [];
  const candidates = events.slice(0, 12);
  const defaultVenueIndex = venues.findIndex((venue) => venue.id === configuration?.defaultVenueId);

  const actorProfile = ctx.from
    ? await Promise.resolve(playerProfiles.get(ctx.from.id)).catch(() => ({ nickname: null }))
    : { nickname: null };

  const actorName = ctx.from
    ? sanitizeNlInput(`${ctx.from.first_name} ${ctx.from.last_name || ''}`)
    : '';

  const actorNickname = actorProfile?.nickname ? sanitizeNlInput(actorProfile.nickname) : null;
  const actorUsername = ctx.from?.username ? sanitizeNlInput(ctx.from.username) : null;

  const upcomingHostEventIds = candidates
    .filter((event) => !event.cancelled && !event.registration_deleted)
    .slice(0, 8)
    .map((event) => event.id);

  const hostsByEvent =
    owner && upcomingHostEventIds.length && typeof eventDiscovery.hostNames === 'function'
      ? ((await Promise.resolve(eventDiscovery.hostNames(owner, upcomingHostEventIds)).catch(
          () => new Map<number, string[]>(),
        )) ?? new Map<number, string[]>())
      : new Map<number, string[]>();

  const recentTurns =
    ctx.chat && ctx.from ? conversationMemory.getRecent(ctx.chat.id, ctx.from.id) : [];

  const knownNamesSet = new Set<string>();

  if (actorName) {
    knownNamesSet.add(actorName);
  }

  if (actorNickname) {
    knownNamesSet.add(actorNickname);
  }

  if (actorUsername) {
    knownNamesSet.add(actorUsername);
  }

  for (const list of hostsByEvent.values()) {
    for (const host of list) {
      const cleaned = sanitizeNlInput(host);

      if (cleaned) {
        knownNamesSet.add(cleaned);
      }
    }
  }

  const needsPeople = /(админ|admin|administrator|созда.*организац|create.*organi)/i.test(request);

  const knownPeople: SetupPerson[] = owner && needsPeople ? await adminSessions.people(owner) : [];
  const normalizedRequest = request.toLocaleLowerCase('en-CA');

  const people = knownPeople.filter(
    (person) =>
      (person.username &&
        normalizedRequest.includes(`@${person.username.toLocaleLowerCase('en-CA')}`)) ||
      (person.display_name &&
        normalizedRequest.includes(person.display_name.toLocaleLowerCase('en-CA'))) ||
      new RegExp(`(^|\\D)${person.user_id}(\\D|$)`).test(request),
  );

  const forwarded =
    ctx.message?.forward_origin?.type === 'user'
      ? ctx.message.forward_origin.sender_user
      : undefined;
  const person = reply?.from && !reply.from.is_bot ? reply.from : forwarded;

  if (
    needsPeople &&
    person &&
    !person.is_bot &&
    !people.some((row) => row.user_id === String(person.id))
  ) {
    people.unshift({
      user_id: String(person.id),
      display_name: `${person.first_name} ${person.last_name || ''}`.trim(),
      username: person.username || null,
      admin: false,
    });
  }

  const connectTarget = session.form?.ai?.connectTarget;

  const choices: EventChoices = {
    ...(actorName
      ? {
          actor: {
            name: actorName,
            nickname: actorNickname,
            username: actorUsername,
          },
        }
      : {}),
    ...(recentTurns.length ? { recentTurns } : {}),
    organisations: allowedOrganisations
      .slice(0, 40)
      .map((org, i) => ({ ref: `O${i + 1}`, name: org.name })),
    people: people.slice(0, 50).map((person, i) => ({
      ref: `U${i + 1}`,
      name: person.display_name,
      username: person.username,
      admin: person.admin,
    })),
    currentChat: {
      name:
        connectTarget?.title ??
        (ctx.chat && 'title' in ctx.chat ? ctx.chat.title || 'Текущий чат' : 'Личный чат'),
      topic: connectTarget ? connectTarget.topicId > 0 : topicId > 0,
    },
    appAdmin,
    destinations: (configuration?.destinations ?? []).slice(0, 40).map((destination, i) => ({
      ref: `D${i + 1}`,
      name: destination.chat_title
        ? `${destination.chat_title} — ${destination.name}`
        : destination.name,
      purposes: destination.purposes,
      isPrivate: destination.is_private,
    })),
    today,
    now: referenceTime,
    ...(defaultVenueIndex >= 0 ? { defaultVenueRef: `V${defaultVenueIndex + 1}` } : {}),
    venues: venues.map((venue, i) => ({
      ref: `V${i + 1}`,
      name: venue.name,
      aliases: venue.aliases,
    })),
    events: candidates.map((event, i) => {
      const hosts = (hostsByEvent.get(event.id) ?? [])
        .map((host) => sanitizeNlInput(host))
        .filter(Boolean);

      return {
        ref: `E${i + 1}`,
        venue: event.venue,
        date: event.starts_at ? torontoDate(event.starts_at) : null,
        startTime: event.starts_at ? torontoTime(event.starts_at) : null,
        endTime: event.ends_at ? torontoTime(event.ends_at) : null,
        startsAt: event.starts_at?.toISOString() ?? null,
        endsAt: event.ends_at?.toISOString() ?? null,
        ...(event.cancelled ? { cancelled: true } : {}),
        ...(hosts.length ? { hosts } : {}),
      };
    }),
    contextEventRef: contextId
      ? `E${candidates.findIndex((row) => row.id === contextId) + 1}`
      : null,
    repliedEventRef: repliedId
      ? `E${candidates.findIndex((row) => row.id === repliedId) + 1}`
      : null,
  };

  return {
    owner,
    configuration,
    venues,
    candidates,
    people,
    connectTarget,
    choices,
    knownNames: [...knownNamesSet],
    allowedOrganisations,
    appAdmin,
    topicId,
  };
}

export type AiContext = Awaited<ReturnType<typeof loadAiContext>>;
