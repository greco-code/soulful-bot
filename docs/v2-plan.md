# Soulful Bot v2 implementation roadmap

Status: agreed scope; implementation in progress (see the implementation checklist). Updated 2026-10-08.

## Summary and source of truth

Build v2 separately while the existing production bot continues working. Support multiple organisations, configurable chats/topics, saved venues and templates, attendance history, configurable notifications, and AI-assisted administration.

This file is the canonical requirements and architecture plan. The Codex plan card is a snapshot of this text. Update this file first when requirements change, then regenerate the card from it. Track execution in [v2-implementation.md](v2-implementation.md), completing one numbered step per run.

## Product behaviour

- **Organisations and roles:** App admins create organisations and appoint initial organisation admins. App admins and authorised organisation admins configure their destinations; organisation admins manage their club's admins, settings, venues, and events. Every operation enforces organisation boundaries.
- **Destinations:** Register chats and optional topics with friendly names and purposes: registrations, announcements, admin interaction, or notifications. A destination may serve multiple purposes; there is no fixed number of chats. Support different topics in one group and multiple announcement/notification destinations. Verify bindings and required bot permissions. Public-group topics are not private; private history and notifications require an explicitly designated private destination.
- **Venues and templates:** Save venue names/aliases, addresses, parking instructions, and contacts. Save usual hours, price/currency, payment instructions, minimum/maximum attendance, and message templates. Resolve values from explicit event input, then venue defaults, then organisation defaults. Payment-detail changes require explicit admin input and review.
- **Easy event creation:** Requests such as “open an event for next Sunday at 90 Stadium Road” select saved information and prepare a preview showing exact dates, times, and destinations. Ask about missing or ambiguous details. Never invent instructions, contacts, or payment details. Snapshot resolved settings on each event. Render attendee lists separately. George approved the club defaults and template listed in 8.8; sample dates and attendees are not seed data.
- **Signup publication and deletion:** Publish one registration post per event and prevent duplicate publication from retries or repeated confirmations. Admins may manually delete an unwanted post, including a potential duplicate. A later Telegram missing-message response is an expected condition: it must not crash the bot or cause automatic reposting. Retain database event/attendance/history records; Telegram deletion does not delete them. Do not rely on deletion notifications. Post recreation, replacement workflows, and announcement-link rewriting are outside scope. Permission, network, and uncertain-send errors still need explicit handling.
- **Registration-open announcements:** After registration is published, send one new, customisable announcement per selected destination for that event, for example “Registration opened for Sunday”. A signup-post link is optional. Announcement text is configured separately from the signup post. Existing announcements and their links are not rewritten when a post is edited or manually deleted. A new event gets a new announcement; delivery retries must not duplicate it.
- **Attendance and history:** Preserve registration, cancellation, guests, and manual additions/removals. Everyone counts towards capacity and the minimum. Enforce capacity transactionally. Record changes, actors, and timestamps without deleting history when attendance is removed. Do not claim to recover cancellations already deleted by v1.
- **Notifications:** Configure announcement/alert types, destinations, and enabled state through organisation defaults and per-event overrides. Include minimum reached and below-minimum alerts with the count and relevant change. Suppress duplicate/unchanged-state alerts. Disabling a type cancels unsent deliveries; re-enabling does not replay historical alerts.
- **Defaults and exclusions:** Russian output, English/Russian admin requests, and America/Toronto timezone. Immediate publication after confirmation. No deadline automation or deadline-based cancellation. Delayed publication, recurring events, scheduled reminders, waitlists, and participant personal-chat profiles are deferred.

## Approved administration improvements before AI

Steps 1–8 remain complete. Implement one checkpoint per run, verify it and commit before continuing.

### 8.1 — Logging, cooldown removal and schema assessment

Use English operational diagnostics with operation, outcome, safe error code/reason, organisation/event/update context and retry behaviour. Preserve structured metadata; exclude secrets, payment instructions, raw updates and unfiltered external errors. Remove message/button cooldowns, retain replay/capacity protection and Telegram delivery rate limits, and install central bot error handling. Assess schemas against real queries and identify additive changes for browsing, actor names, personal-chat state and pin recovery. Preserve migrations 001–006. Keep PostgreSQL 17 coverage and certify existing PostgreSQL 18 development compatibility without changing production.

### 8.2 — Event discovery, cards/history and additive schema changes

Add queryable event timestamps/revision and organisation/date indexes; backfill structured snapshots without guessing legacy dates. Tighten publication destination consistency and capture actor display names/usernames plus group titles/configured topic labels. List ten events per page, upcoming first with a separate past view; search by date/venue with selection for ambiguity. Identify events by Toronto date, venue and time; keep an ID in details for support/command fallback. History groups whole operations, newest first, ten operations per page with navigation/filter buttons. Preserve historical names and use neutral labels when actor names are unavailable. Persist event-card/confirmed-preview mappings. In admin chats, `/event_id` resolves a known replied-to card/confirmed preview or opens selection without a reply; retain signup-post lookup. Delivery status shows a summary with destination details.

### 8.3 — Personal-chat administration and guided forms

Organisation admins select only organisations they manage; app admins can select all. Regular users retain signup buttons. Provide `/start` and `/menu` with organisation selection, Events, Venues, Settings and organisation administration. Persist selected organisation and one active form per user/private chat, with Back/Cancel and one-hour expiry; forms survive restart. Selection is navigation state, never permission. Support private-chat authorisation independently of destination bindings; recheck actor/source/organisation/ownership on every action and bind callbacks to the relevant actor/chat/organisation/event/draft. Group administration still requires an approved admin destination. Use buttons for selections/toggles and short text prompts for values; keep commands. Reuse the current bot message for menu navigation, form prompts/results, event cards, history pagination and delivery details. Persist the private panel message across restart; only a definitively deleted/uneditable panel gets a replacement. Acknowledge callbacks promptly, retain actor/source checks and refresh card mappings after edits. Long outputs may use additional text messages with only one active navigation keyboard. Event posts, announcements and durable action receipts remain separate messages. Creation uses reviewed publication previews. Editing supports venue, date/time, price/payment, min/max, signup text and notification preferences; confirm event-content changes, reject stale revisions/capacity below attendance and update snapshot/rendered text/capacity together. Minimum changes do not replay historical alerts; notification toggles apply immediately. Organisation/admin controls select known users where possible, with numeric-ID fallback for external users; never promise arbitrary username resolution. Destination connection guides the admin to the intended chat/topic and existing permission-checked binding.

### 8.4 — Opt-in pinning and live validation

Organisation defaults and event overrides independently enable signup/announcement pinning, off by default. Persist pin intent after successful publication and recover it with the existing worker. Pin silently, recheck destination/pin permission, and report failures without resending posts. Disabling cancels pending pins and does not automatically unpin. Complete live missing-message edits, non-admin denial, multi-organisation menus/forms, history pagination, pin permission and restart scenarios before AI.

### 8.5 — Readable messages and reusable default copy

Use deterministic Russian formatting based on George's earlier example: a short introduction, 🗓 date, 🕐 hours, 📍 venue/address, 💰 price, 🚗 parking, payment instructions and participant requirements, with consistent blank lines and the separately managed roster. Provide a reusable neutral default introduction such as “Следующий игровой вечер состоится {{date}}!” and preserve custom organisation/venue/event templates. Omit empty optional sections. Do not seed the example's real address, email, price, contacts, roster or Friday deadline. Show friendly dates, one date for same-day events and both dates for overnight events; previews show the resolved year/timezone. Replace raw JSON venue/default previews with readable labels and avoid repeating the same long event text. Preserve escaping, length limits, legacy/custom copy, preview/publication consistency and unchanged old announcements. Later AI may propose reviewed wording; authoritative dates, payment, venue instructions and roster stay deterministic.

### 8.6 — Easier dates and visible venue hours

Keep existing venue-specific start/end defaults and precedence (explicit event → venue → organisation); no schema redesign is needed. Show effective inherited hours in forms instead of an unexplained “inherits” label. Accept clearly day-first DD.MM, DD/MM and DD-MM alongside ISO YYYY-MM-DD. Infer the nearest valid calendar occurrence today or later in Toronto, including next-year rollover and the next valid leap year; show the inferred year before confirmation. If today's selected start time has passed, ask for a correction rather than silently choosing next year. Resolve a supplied end day/month relative to the resolved start date. Default end date remains the start date; overnight events require explicit end date. Reject impossible dates, invalid hours, non-increasing intervals and past new events at input/preview/confirmation as appropriate, preserving existing Toronto DST validation. Keep corrections to already-started events possible; reject moving a future event's schedule into the past. Test rollover, leap dates, today before/after start, midnight/DST, explicit ISO, same-day/overnight, venue changes without overwriting explicit hours and confirmation crossing start time.

### 8.7 — Contextual Back navigation and smooth transitions

Every nested screen has a contextual ← Назад; Home is the exception, and Меню is a separate shortcut. Preserve list page/search/past-view when returning from an event. History/status return to the event; event notifications/editing return to the event; organisation notifications return to Settings; venue edits return to the venue list. Field input returns to the form, preview returns to editable values, and Back preserves the active form. Cancel explicitly discards; organisation switch/expiry retain existing clearing rules. Distinguish pagination “Предыдущая” from contextual Back. Edit the existing panel for button navigation. After a typed form reply or command, send the next panel below the input and retire the previous keyboard; retain user messages. Validation errors keep the correction prompt and navigation visible at the bottom. Persist the latest panel across restart, keep stale actions rejected, and place completion controls below durable receipts. This corrects 8.3's original reuse policy for typed input without undoing its completed implementation. Acknowledge callbacks promptly and use concise confirmations and organisation/screen labels. No artificial delays, animation or new menu framework. Verify nested navigation, typed valid/invalid input, retained values/search/page, toggles staying on-screen, stale/replayed callbacks, organisation isolation and restart.

### 8.8 — Approved club template and unobtrusive defaults

Follow-up requirements approved after the completed 8.5 checkpoint. Keep its completion and verification record intact. Use George's supplied “Записываемся!” layout for the intended club: 🕐 date and 12-hour interval (`6.00 pm - 11.00 pm`), 📍Адрес, 💰Стоимость $20 CAD, 🚗 parking, the friendly reminder about payment before receiving a table number, a separate “Email для перевода:” section, and the separately generated “Предварительный состав” and bold total. Capitalise a displayed weekday's first letter. Preserve the supplied Russian wording and blank-line grouping; interpolate actual dates, hours, address, parking, fee and payment details instead of embedding an example event or roster. Omit the technical minimum/maximum line from public signup copy; retain capacity controls and administrative visibility. Keep preview and publication identical, escaping and length checks intact, and existing reviewed drafts/posts unchanged.

Approved club defaults: apply to the sole development organisation; price 20, currency CAD, payment method e-transfer, payment email `soulfulmafiaclubtoronto@gmail.com`, minimum attendance 12, maximum attendance 25, introduction “Записываемся!”. For the saved 90 Stadium Road venue, usual hours are 18:00–23:00 and parking text is “Паркинг в билдинге (пишите @George_vesper )”. Other venues retain their own hours/instructions; 17:00–22:00 is an example of a different venue's schedule, not an inferred venue mapping. Store these values only for this organisation/venue, not as global defaults for every tenant. Remove the Friday sentence entirely; no deadline automation.

Approved wording/layout (bracketed fields describe dynamic values, not a new template syntax):

```text
Записываемся!

🕐 [дата], [начало] - [окончание]

📍Адрес: [адрес площадки]

💰Стоимость $[стоимость] [валюта]

🚗 [инструкции парковки площадки]

Ну и friendly reminder: игровой номерок за столом можно получить только после оплаты игрового вечера в размере $[стоимость] [валюта] (e-transfer)

Email для перевода:

soulfulmafiaclubtoronto@gmail.com

Предварительный состав:
[текущий состав с гостями]

Всего участников: [текущее количество]
```

Normal event creation focuses on venue, date and resolved hours. Put price/currency/payment, attendance limits and template overrides under a clearly accessible “Дополнительные настройки” section with inherited values visible. Venue hours remain easy to find and edit. Only start/end hours have venue-level defaults: resolve explicit event → venue → organisation for hours, and explicit event → organisation for shared settings. Remove shared financial/capacity/template overrides from saved venue configuration so they cannot shadow organisation defaults. Addresses, parking and contacts remain venue-specific properties. Preserve existing event snapshots and deliberate event overrides. This pending checkpoint supersedes the original broad venue-default policy without rewriting completed scope or verification. Test organisation isolation, inherited values, advanced-field editing, venue switches, dynamic fees in both price/reminder, capitalised weekdays, roster totals and legacy/custom copy.

Research basis: [Telegram inline-keyboard guidance](https://core.telegram.org/bots/features#inline-keyboards) recommends editing during button navigation. Telegram also [supports deleting incoming private messages](https://core.telegram.org/bots/api#deletemessage), subject to limits. Fresh panels after typed input, without deleting the user's input, are our UX choice to keep the current action visible.

### 8.9 — Administration menu clarity and readable feedback

Review existing administration screens together and simplify their hierarchy without replacing the menu/session machinery. Use short action labels: “Опубликовать”, “Сохранить” and “Публикации” (signup posts, announcements, alerts and pin outcomes). Put primary actions first, optional configuration below them and contextual Back/Cancel last. Separate organisation, screen title, event identity and content with blank lines; use capitalised sentences and green/red markers for attendance additions/removals and threshold alerts. Keep actor names, guest grouping, pagination, permissions, durable delivery states and existing posts/templates intact. Show input instructions only for the selected field, including “-” only where clearing is supported.

Provide a persistent “Меню” reply-keyboard shortcut beside the input in private administration chats. It returns to Home without discarding a form; Resume remains available. Reply keyboard text is ordinary input, so intercept the exact shortcut before form parsing, recheck access and do not expose it in groups or to non-admins. Keep inline buttons for contextual actions and confirmations. No schema changes, new menu framework or dependency. Verify readable messages, all history directions, field-specific hints, keyboard/access/form preservation, navigation and publication labels. Complete the remaining 8.4 live gate before AI; steps 9–12 remain unchanged.

Research basis: Telegram supports [custom reply keyboards and inline keyboards](https://core.telegram.org/bots/features#keyboards). The single Home shortcut is our choice to avoid a second competing navigation tree or accidental form input.

### 8.10 — Administration menus in configured groups/topics

Reuse administration menus and guided forms in destinations bound for admin interaction.
The destination fixes the organisation; organisation switching/creation and app-wide
administration remain private. Support event browsing/creation/editing, venues, shared
settings, notification/pin controls and organisation admins with existing permission
checks. History remains restricted to genuinely private admin destinations.

Persist independent sessions/forms/panels per actor, chat and topic. Only the initiating
admin may operate their panel or submit its field value. In groups, accept text only as
a reply to the current bot input prompt, use selective ForceReply for that admin, and
ignore ordinary chatter, other admins' replies, stale prompts and wrong topics. Keep
inline navigation/confirmation buttons and contextual Back; the bottom reply keyboard
remains private. Recheck destination binding, organisation role and ownership on every
action, preserve expiry/replay safeguards, and recover forms after restart. Add only the
required session scope/prompt migration; preserve all existing migrations and private
flows. Verify two admins and two topics, revoked roles/bindings, stale callbacks/replies,
private history, creation/editing confirmation and publication/topic routing. Finish
the remaining 8.4 live gate before AI; completed checkpoints and steps 9–12 stay intact.

Reply routing distinguishes an actual forum-topic message (`is_topic_message`) from
an ordinary supergroup reply thread. Ordinary groups and the General topic use the
configured topic-zero source; an incidental reply-thread ID must not change the source
or silently discard a valid prompted reply.

### 8.11 — Review fixes and limited administration cleanup

Before AI, recheck actual Telegram visibility before sending private attendance alerts;
fail closed on public/unknown visibility, preserve pending data and safe explicit retries.
After a recoverable menu validation error, refresh controls with the claimed current
token while keeping stale/foreign/replayed callbacks and revoked access rejected.
Bound roster rendering to Telegram's message limit without changing attendance, payment
instructions, guest grouping or totals: compact display names only when necessary and
show a truthful remainder count if a very large roster cannot fit one post. Validate
description changes against the existing event-text limit.

When an admin destination is rebound, re-authorise the new binding and reset only that
actor/chat/topic session's old form/prompt/panel/token/list state. Old callbacks and drafts
must not execute under the new organisation. Separate existing menu context/rendering,
form handling and action routing into small direct modules, preserving behaviour rather
than introducing a framework. Remove unused global-admin helpers/exports from v2 while
retaining legacy database tables/migrations. Add regressions for all four defects and
verify PostgreSQL 17/18, private/group controls, restart and organisation isolation. Keep
all completed records and future AI/release steps intact.

## Approved code-review fixes (2026-10-17)

Apply these four findings separately, with a regression check and focused commit for
each. Keep the existing single-process architecture, permissions, exact event copy,
replay protection and release boundaries.

1. Process independent users concurrently with a bounded polling runner; preserve
   each actor's update order before session reads, admit one active and one waiting
   update per actor (reject further requests with a retry notice), bound AI requests and
   drain active handlers before closing the database. Commands and confirmations
   must remain usable while another actor waits for AI.
2. Avoid repeated Telegram member lookups under the attendance lock when refreshing
   a roster. Preserve names, optional usernames, guest grouping, latest-state edit
   ordering, missing-message handling and durable retry behaviour.
3. Keep legacy description updates and structured edits consistent: changing an
   unrelated event field must not restore an older custom registration text.
4. Add restart supervision to the checked-in production container configuration and
   verify it using isolated synthetic processes. Do not operate the live deployment.

## Architecture and implementation sequence

### 1. Protect production and establish tests

- Develop on codex/v2 using a separate development Telegram token and test chats. Keep v2 outside the current main-triggered production deployment path.
- Verify the live DigitalOcean deployment/database location and document backup/restore procedures before migration. Inventory legacy events and verified chat/topic mappings; the current schema lacks chat IDs.
- Write acceptance scenarios and regression tests for intended behaviour before refactoring. Fix permission and concurrency defects rather than preserving them.

### 2. Establish infrastructure and refactor the core

- Keep TypeScript, grammY, pg, Winston, Docker Compose, and DigitalOcean bot hosting. Use Node.js 24 LTS and PostgreSQL 17 on Neon with separate development/production branches. Development uses synthetic data; the live bot retains its database until cutover.
- Add validated configuration, TLS connections, versioned migrations, and operational logging. Remove unused Express; update other dependencies only when justified.
- Separate Telegram handlers, application services, persistence, rendering, and AI integration with direct modules. Commands and AI share application services; avoid generic frameworks and speculative layers.
- Introduce organisation-scoped roles/settings, destination references, venues/templates, structured events, attendance history, and persisted outgoing deliveries. Message identity uses chat ID plus message ID; topic ID controls routing.
- Persist required notifications atomically with attendance changes. Use in-process wakeups for known work and recover pending deliveries on startup, avoiding continuous idle Neon polling. Do not add pg-boss by default.
- Honour Telegram rate limits, track delivery per destination, and surface uncertain send outcomes rather than blindly duplicating posts.

### 3. Implement event operations without AI

- Build organisation setup, destination/topic binding, venue/template management, and notification configuration through commands/buttons.
- Implement previews, single-post publication, event updates, graceful handling of manually deleted posts, history queries, and minimum-crossing alerts before model interpretation.
- Preview event/announcement text and destinations. Publish registration first, then announcements, and report destination-specific results. Registrations belong to the event, not its message.

### 4. Add controlled AI administration

George authorised starting development AI while the remaining interactive checks continue;
those checks remain required before production release. Implement this scope incrementally:

- **9.1:** Optional validated Gemini configuration, official SDK, strict schema output,
  authorised private/admin-chat event creation/editing, conversational clarification and
  persisted actor/source-bound text confirmation/rejection. Reuse existing drafts,
  venue hours, snapshots, previews, publication and revision safeguards. No arbitrary
  model-generated messages, tools, payment/configuration edits or participant data in
  this checkpoint. Pin a free-tier model; missing key/quota/error leaves commands working.
- **9.2:** Venues, shared settings/payment/template controls with reviewed text confirmation.
- **9.3:** Notification/pin controls, publication status/retries and event discovery.
- **9.4:** Organisation admins, destination/topic bindings and private organisation actions.
  Resolve administrators from scoped known people, trusted Telegram replies or an explicit
  supplied Telegram ID; never guess username identity. A new group/topic connection starts
  in that chat and continues as an actor-bound private review for the selected organisation.
  Confirm Telegram rights/privacy again before binding; unknown chat names are not addresses.
- **9.4a:** Complete conversational event requests before participant AI. Resolve supplied
  venue names/aliases including clear transliterations; an unsaved explicit location can
  be used only in that event without requiring a street address or creating a saved venue.
  Preserve location/date/hours/price across private clarification messages without requiring
  Telegram Reply. Explicit new requests replace pending clarification; groups still require
  current actor/topic-bound replies or mentions. Text publication confirmation remains
  explicitly reply-bound. Supply a trusted Toronto clock, resolve relative start/duration
  locally against the original request time, and retain pending creation after validation
  errors. Support event-only price/currency overrides, including free events, without
  changing organisation defaults. Complete input produces one preview; ask only for
  missing/ambiguous facts. Distinguish interpretation errors from provider unavailability.
  Test midnight/DST, stale/foreign confirmations, scoped saved/one-off venue snapshots,
  pricing and contextual follow-ups; preserve every earlier checkpoint and future step.
- **9.4b:** Personal game nicknames before participant AI. Every Telegram user can
  set/change/remove one optional personal nickname in the bot's private chat, through
  a profile screen/buttons and `/nickname`. Use it for future self-registrations across
  organisations, falling back to Telegram name. Existing roster/history names remain
  snapshots; guests use their registered owner's name. No unique-name requirement:
  Telegram IDs still identify people. Trim and validate bounded single-line names and
  escape them during rendering. Non-admin private Start/Menu shows only their profile;
  it must not grant admin, organisation-directory, history or AI administration access.
  Admins retain their menus/forms and can open their own profile. Persist profile input
  across restart, expire/cancel stale prompts, and scope edits to the actual private actor.
  Add an additive migration and regressions for fallback, clear/change, replay, guests,
  snapshot preservation, permissions and schema backup/restore. No AI call is required.
- **9.5:** Participant signup/cancellation/guest actions and manual attendance administration.
  Use one reviewed operation at a time, with persisted actor/chat/topic-bound questions
  and reply-bound yes/no confirmation. Participants receive only published event choices
  from their registration destination; names/rosters/history are not provider context.
  Admins can perform their own attendance operations and manual add/remove by an explicit
  unique roster name through private/admin sources. Recheck source, permissions, event
  revision, selected removal target, capacity and replay in the attendance transaction.
  Old/deleted posts and ambiguous names must not cause unintended changes. Provider failure
  leaves buttons/commands and existing text confirmations usable. Test scope isolation,
  foreign/stale/expired/replayed confirmations, guests, nickname snapshots and recovery.
- **10:** Supported attendance/history questions and end-to-end AI acceptance.
  Add admin-only typed summary/roster/history/cancellation queries with bounded pages.
  Render database totals, guest/manual counts, available places and minimum status locally;
  unknown legacy minimums remain explicitly unknown. Current rosters and historical
  cancellation/operation names stay private-admin only, with actual Telegram visibility
  checked before sensitive reads. Never send results/rosters/history to the provider.
  Reuse scoped event selection, conversational clarification, reply mappings and navigation.
  Follow-up requests may use the current unexpired actor-owned event panel in the same
  organisation/chat/topic; explicit event descriptions/replies take priority. Context
  contains only an event reference/label, never previous answers or participant data.
  Read-only queries do not require confirmation and cannot carry mutation patches.
  Verify permission revocation, public/unknown visibility, factual results, pagination,
  provider failure fallback and end-to-end routing with mocked AI/Telegram. Live development
  interpretation checks use synthetic inputs; outstanding manual Telegram acceptance stays
  explicit and required before production release.


- **10.1:** AI parity and security hardening. Extend reviewed event creation/editing to
  event-only payment, minimum/maximum, signup/announcement templates/link preference and
  exact registration text, preserving other values. Audit all command/menu capabilities,
  reject mixed-action or forbidden fields centrally, and add adversarial application tests
  for privilege escalation, forged references, indirect injection and unintended changes.
  Keep external text exact, permissions outside AI, scoped previews and local confirmation.
- **10.2:** Reviewed attendee broadcasts (`notifyAll` parity). Exact admin-supplied text,
  an explicit event and approved registration destination; current-role/private-source
  checks, preview of destination/recipient scope, local confirmation and persistent replay/
  uncertain-send protection. No arbitrary recipient/chat IDs or model-written broadcast.
- **10.3:** Private conversational profile/nickname control for the current user only.
  Preserve non-admin private-chat restrictions; explicit nickname, review/confirmation,
  bounded expiry/replay protection, no changes to another person or existing roster snapshots.

- **10.4:** Compact, friendly administration screens. Separate exact registration/announcement
  preview copy with labelled dividers, simplify notification/pin settings and omit redundant
  destination labels and routine confirmation warnings. Use “Хочешь сохранить?” for save
  reviews. Replace the preview (including extra chunks) with one compact result card,
  current event controls and a post link; no duplicate full registration body/status message.
  Keep actionable failed/uncertain delivery warnings. Remove bottom Menu controls while
  retaining Back navigation and /menu fallback. Preserve published event copy and permissions.

Every checkpoint preserves the permissions, minimised context and button-optional scope below.

- Use the official Gemini SDK with a configurable free-tier model and no automatic paid fallback. Commands/buttons continue working during AI failures.
  Show a quiet, actor/topic-specific processing message after authorisation while
  preparing context and awaiting AI. Remove it after the result/error; status-message
  failures must not trigger another AI call or block the normal response.
  Default to pinned `gemini-3.5-flash-lite` with low thinking. The development
  project's dashboard shows 500 requests/day and 15/minute for this model,
  compared with 20/day and 5/minute for 3.8 Flash; verify actual account limits
  rather than treating free availability as guaranteed. Google rejects 2.5 Flash
  generation for new users. Verify model access with a synthetic request, not listing alone.
- Process explicit mentions/replies from authorised admins in approved admin destinations. Use typed internal actions; no MCP server is needed.
- Provide natural-language parity for existing controls in private and configured admin chats: event discovery/creation/editing/publication/status/retries, attendee administration/history, venues/hours, shared settings (fees/currency/payment/capacity), signup/announcement templates, notifications/destinations, pins, organisation admins and chat/topic bindings. Organisation selection remains private and shows only permitted organisations; organisation creation and app-wide actions remain private and app-admin restricted. Resolve people/chats/topics through trusted current context or known records; ask for clarification when names are ambiguous or unknown.
- Extend authorised natural-language signup/cancellation and guest addition/removal to regular participants in registration destinations, using their Telegram identity and existing attendance/capacity/replay rules. Never give participant requests admin access, sensitive history or access to another organisation.
- Make buttons optional for all these workflows: ask clarifying questions conversationally, show the resolved action/preview, and accept an explicit text confirmation/rejection tied to the current actor/chat/topic/organisation/action/revision. Confirmation is validated locally and rechecks permissions; another person's “yes”, ordinary chat, expired reviews and replayed confirmations cannot execute anything. Payment, role, routing and other configuration changes also require review. Keep commands/buttons as a fallback during quota/provider failures; free AI availability cannot be guaranteed.
- Authorise before retrieving context. Derive organisation/user identity from trusted application context. Validate model arguments with Zod, then enforce ownership, permissions, business rules, and allowed destinations in application code.
- Require previews and confirmation for AI-requested publication and event changes. Bind confirmation to the actor, organisation, action, and draft revision; revalidate before execution and prevent replay.
- Provide no shell, raw SQL, credentials, filesystem, arbitrary network access, or unrestricted Telegram sending. Treat prompts, stored text, and model output as untrusted; escape Telegram formatting and filter returned fields.
- Send minimal necessary context to the provider, avoiding full chats and unnecessary attendee identities. Where possible, let AI select a supported query and render sensitive results locally from database facts.

## Operational reliability review fixes (2026-10-18)

Implement and verify each finding in a separate commit; do not deploy or change live
resources as part of these fixes.

1. Retry failed polling requests every five seconds instead of exponential backoff.
   Log failures and recovery through the sanitised logger, retaining fatal Telegram
   errors and shutdown handling. Verify prolonged outages and recovery with the real
   runner and synthetic Telegram responses.
2. Deployment readiness requires a successful, non-aborted getUpdates response and
   20 seconds of stable observation. Reject polling failures, container exits/restarts
   and absent readiness after 60 checks spaced two seconds apart. Startup logging alone is insufficient.
   Test the deployment gate without a real host, Telegram token or running bot.
3. Bound each existing application file log to five rotating 5 MiB files (approximately
   50 MiB across both streams, plus in-flight entries). Keep sanitisation and console
   logging. Exercise actual Winston rollover and retention in a temporary directory.
   Bound the production container's console log to three 10 MiB local-driver files;
   verify the resolved configuration without modifying the running deployment.

## Approved maintainability refactor

Execute the repository-review plan below in order, one numbered step at a time.
Verify and commit each step before continuing. George authorised continuing through
the complete sequence; this does not authorise push, deployment or production setup.
Use the installed refactoring-safely and karpathy-guidelines skills. Keep behavioural
fixes separate from structural refactoring commits. Preserve command/callback
compatibility, exact copy, persisted shapes, versioned snapshots and provider contracts.
Keep a single bot process and the existing schema; no generic workflow framework,
queue system or blanket repository layer. Record progress in v2-implementation.md.

1. **Complete bot-conversation tests:** drive Bot.handleUpdate through real middleware,
   handlers and services on disposable PostgreSQL; substitute only database bootstrap,
   Telegram and Gemini. Cover preview/confirm/publish, signup/guest/cancel, private and
   admin-topic routing, active-form precedence, foreign/stale replies and revoked access.
   Assert persisted outcomes and outgoing message contents/destinations, including no
   unintended writes or sends. Do not mock business services.
2. **Varied inputs and operation sequences:** repeatable generated attendance sequences
   checked against an independent expected-state model; vary capacity, users, duplicate
   updates, guest/manual operations and organisation/topic boundaries. Add Unicode,
   whitespace, length, calendar/DST, malformed callback and AI action/patch cases.
   Demonstrate critical tests fail against isolated deliberate mutations; retain none.
3. **Confirmed defects and test gate:** failing regression and separate behavioural fix
   for AdminSessionService.change dropping referenceTime. Delayed clarification/reload
   retains the original scheduling clock while invalidating stale message references.
   Fix other confirmed test-gate defects separately. All strengthened suites must pass
   on PostgreSQL 17/18 before step 4; live language interpretation remains separate.
4. **Runtime dependency cycles:** use direct low-level imports to remove the verified
   db/utils/updateList barrel cycles, preserving startup, event lookup and roster delivery.
5. **Shared contracts:** move shared actor/source types, input errors and generic validation
   to explicit owners; keep event/venue/snapshot rules with events. Migrate consumers
   before deleting old exports; preserve validation results and persisted shapes.
6. **Transaction lifecycle:** one small helper for begin/commit/rollback/release, migrating
   equivalent wrappers only. Keep lock ordering and authorisation explicit in services;
   preserve rollback, concurrency, revocation and delivery-intent atomicity.
7. **Draft preparation:** extract settings/venue preparation, event snapshot preparation
   and preview rendering; retain an authorised transaction-scoped coordinator. Preserve
   exact previews, precedence, one-off venues, schedules, delivery settings and versions.
8. **Draft confirmation:** extract operation branches while keeping claims, revisions
   and writes in the existing transaction. Preserve single creation, stale rejection,
   rollback, attendance constraints and publication ordering.
9. **Conversation orchestration:** separate continuation/confirmation, authorised context
   assembly and dispatch from aiEvents. Use typed internal actions after the existing
   parser without changing provider schema/prompts/models. Preserve priority, clock,
   reply ownership, one interpretation call and provider-failure fallback.
10. **Menu responsibilities:** retain session/navigation ownership; move feature form and
    confirmation operations to their features, without a workflow framework. Preserve
    Back, forms, panels, expiry, delayed responses and actor/chat/topic isolation.
11. **Legacy commands:** characterise description updates and attendee notifications;
    share equivalent validation/rendering/persistence without introducing confirmation
    or retry changes. Preserve argument parsing, replies and deletion behaviour.
12. **Feature organisation and onboarding:** colocate events, attendance, administration,
    organisations, profiles and delivery. Keep startup, PostgreSQL, Telegram transport
    and Gemini adapter separate. Remove verified unused dependencies/configuration
    including Express; explain current development/testing in the README. Verify
    consumers, imports, packaging and build before removing old paths.
13. **Independent review:** a reviewer who did not implement the changes evaluates the
    original findings, requirements and final diff. Resolve material findings with
    focused tests and separate behavioural fixes. Full verification must pass; retain
    explicit live acceptance gates. An unavailable reviewer does not count as review.

For each code step, run focused tests, lint:fix, lint, unit tests, type checks and build.
Run PostgreSQL 17/18 integration tests whenever database operations or callers change.
Inspect the diff for unnecessary complexity before committing on codex/v2.

## Testing and acceptance

- Write acceptance cases first; add meaningful regression tests before refactors and feature tests alongside or before implementation. Unit-test permissions, settings resolution, rendering, dates, and notification decisions.
- Use real isolated PostgreSQL integration tests for migrations, transactions, constraints, and organisation isolation. Mock AI and Telegram routinely; use the development bot for manual end-to-end checks.
- Verify isolation across two organisations, forged callbacks/destination IDs, unauthorised admins, malicious prompts, and stored text.
- Test concurrent final-place signups, duplicate updates, guests, manual changes, minimum crossings, and notification toggles.
- Test topics, multiple announcement destinations, partial failures, restart recovery, stale confirmations, and uncertain sends. Manually delete a signup post and verify that missing-message responses do not crash the bot or trigger reposting, database attendance/history are retained, and previous announcements remain unchanged. Verify a new event produces a new registration-open announcement, and retries do not duplicate signup posts or announcements.
- Test English/Russian requests, ambiguous dates, unknown venues, missing defaults, snapshots, formatting, and AI quota exhaustion. Verify no deadline automation exists.

## Fresh production setup and rollout

George chose a fresh start on 2026-10-12. Legacy migration/rollback rehearsal is skipped;
no old database rows, events, histories or chat mappings will be imported. Preserve the
old deployment/data until a separately authorised cutover. Completed migration regression
records remain intact as development evidence.

- Step 11 verifies a dedicated fresh production Neon database/branch, production settings,
  app/org admins, approved venue defaults and destinations/topics, backups and startup checks.
  Do not infer production chat mappings from development or from example messages.
- Step 12 remains a separately authorised cutover. Stop the old consumer before using its
  Telegram token with v2; never run both consumers. Existing old signup posts will not be
  managed by the empty v2 database; communicate that and retire their buttons at cutover.
- Keep the old deployment/database available. Returning to it after v2 accepts writes needs
  reconciliation; it cannot safely manage fresh v2 events automatically.
- Monitor delivery failures, usage, AI errors and authentication after release.

## Deployment preparation (2026-10-18)

George authorised planning, implementation and local deployment testing together.
Keep DigitalOcean Docker Compose hosting and a dedicated fresh Neon database. Prepare
release tooling on codex/v2; do not activate a real bot, send/delete Telegram messages,
remove legacy resources, or import legacy data during this work.

- Build a multi-stage Node 24 image with a non-root production runtime and a separate
  development target. Include compiled code and migrations; exclude secrets and dev tools.
- Use a separate soulful-v2 Compose project/container and explicitly tagged local images.
  One release script owns build, offline configuration validation, read-only database
  checks, explicit production migration, activation, stop, status and bounded log viewing.
- Building/checking must never start the bot. Migration requires --production; activation
  requires --activate after the operator has stopped the old consumer. Failed activation
  stops the new consumer and reports failure, with no automatic rollback or schema downgrade.
- Check database readiness before replacing a running v2 consumer. Retain previous image
  tags; rollback is an explicit activation of a compatible previous v2 image. Reverting
  to legacy after v2 writes requires reconciliation and remains a separate decision.
- Provide a production environment template, manual release workflow and operator guide
  covering host setup, fresh Neon, secrets, migrations, cutover, observation and recovery.
- Verify release refusal/failure ordering with fake Docker; build and run the real image
  against disposable PostgreSQL with no external network access. Existing full tests,
  lint, types and build must pass. Live Telegram acceptance and production account/host
  configuration remain separately reported prerequisites, not inferred from local tests.

## Approved staged release (2026-10-24)

This replaces the earlier operator-heavy rollout procedure. Keep the existing
DigitalOcean host and legacy consumer running through the October 25 event. Use a
new Neon project with separate empty testing/production branches and separate
staging/production containers. Explicit user stops govern progress:

1. Prepare ignored owner-only .env.staging/.env.prod using existing test/real tokens
   and Gemini settings; leave only DATABASE_URL empty. Prepare repeatable offline
   club setup and environment-isolated release commands. Stop for George.
2. George creates soulful-v2 on Neon PostgreSQL 17, names the initial branch production,
   branches testing while empty, and fills direct URLs into the matching env files.
   Wait for "The database URLs are ready."
3. Migrate/seed both new databases, implement default-venue selection for new menu/AI
   events (explicit venue wins; edits retain their venue), and deploy only staging.
   Stop any previous process using the test token first. Recover test destinations,
   propose verified production mappings and stop for George's confirmation/testing.
4. George checks club settings, creates/publishes an event only to test chats and tries
   signup/guest/cancellation. After "Testing is done", fix issues, preset confirmed
   production destinations, verify real-bot permissions read-only, run checks and
   confirm production has no events/deliveries. Stop at "Ready to switch".
5. Only after "Switch to v2" and the October 25 event, stop legacy and staging and
   start the exact tested image with production token/database/destinations. Verify
   polling without test messages; George checks the real menu. Retain legacy data
   and container. On startup failure stop v2; restart legacy automatically only if
   verified that v2 processed no production changes, otherwise report first.

Preset Soulful Mafclub: George 462255780 is app admin; organisation admins are
462255780 (George), 241464217 (Oleh Korolov), 5017425358 (Anastasia Rodimushkina),
and 8535279915 (Anastasiia Koroleva). No other legacy admins are imported.
Price 20 CAD, e-transfer to soulfulmafiaclubtoronto@gmail.com, min 11/max 25,
Toronto time, approved "Записываемся!" presentation with no Friday deadline.
Default venue: 50 High Park Ave, 17:00–22:00, parking
"Паркинг в билдинге (пишите @alinka12110 )".
Other venue: 90 Stadium Road, 18:00–23:00, parking
"Паркинг в билдинге (пишите @George_vesper )".
Never copy legacy events/attendees or staging message references/deliveries into production.
Setup is atomic and refuses a populated, unrecognised database. Rerunning a completed
setup is a no-op: do not overwrite later admin/default/venue edits. Step 1 may prepare
the default-venue column and seed value; menu/AI behaviour belongs to step 3.
