# Soulful-Bot

Soulful-Bot is a Telegram bot designed for managing events, specifically tailored for Soulful Mafclub Toronto. It allows admins to create events, manage attendees, and handle RSVP actions.

## Features

- Create new events with descriptions and maximum attendee limits
- Users can register or unregister from events via inline buttons
- Admins can manage the list of attendees and add/remove other admins
- PostgreSQL database with Docker containerization
- Production-ready deployment setup

## Requirements

- Docker and Docker Compose
- Node.js 24 LTS for v2 (`nvm use` reads `.nvmrc`)
- PostgreSQL (via Docker)
- Telegram Bot Token from [BotFather](https://t.me/botfather)

## V2 development setup

Work on `codex/v2`; the current `main` deployment stays live. Start with:

```bash
nvm use
yarn install --frozen-lockfile
cp .env.dev.example .env.dev
```

Edit the ignored `.env.dev`: use a separate BotFather development bot token,
set `DEV_BOT_ID` to that token's numeric prefix, and set your Telegram user ID
as `ADMIN_ID`. Never reuse the live club bot token.

For local Docker development, keep both `PGHOST` and `DEV_DATABASE_HOST` as
`postgres`, run `make dev-migrate`, then `make dev`. Development now uses
PostgreSQL 17 in a new `my_pgdata_dev_v2` volume. The old PostgreSQL 13 volume is
left untouched; never mount it into PostgreSQL 17. Copy any needed old development
data through a logical dump/restore into a separate empty database.

For a Neon **development branch**, replace the PG fields with its `DATABASE_URL`
and set `DEV_DATABASE_HOST` to the exact hostname in that URL. Then run `yarn dev`
locally, or `yarn build` followed by `yarn startDev`. For host execution against a
local database, set both hosts to `localhost`.

Development launchers force development mode and reject mismatched bot IDs or
database hosts. These checks catch configuration mix-ups; independently verify
that the expected IDs/hosts actually belong to development resources. Neon branch
hosts distinguish environments; these checks cannot distinguish two databases on
one shared host. No real credentials are needed for unit tests.

Environment files are loaded explicitly by launch commands; application imports
never load `.env`. Production uses injected variables with `NODE_ENV=production`.
`DATABASE_URL` takes precedence over legacy PG fields. Malformed configuration
fails before bot/database startup without printing credential values.

Remote databases use TLS with certificate verification, including URLs with
`sslmode=require`. Local/Docker connections default to no TLS. `PGSSLMODE` accepts
`require`, `verify-full`, or `disable`; remote connections cannot use `disable`.
URL options are limited to `sslmode` and `channel_binding`; pg 8.12 does not enforce
channel binding, so this step's TLS validation does not claim channel-binding
support. Custom certificate file options are unsupported. See
[node-postgres SSL configuration](https://node-postgres.com/features/ssl).

Docker builds exclude `.env` and `.env.*` secrets and install the frozen lockfile.
Do not deploy this branch or run the legacy production commands below as part of
development. The Node 24 image build and migration packaging have been verified
locally; live Neon connections still require development credentials.

## Database migrations and integration tests

The bot checks migration history at startup and refuses missing, pending, or
edited migrations. It never creates or alters tables during startup. Apply schema
changes explicitly before starting v2:

```bash
# Host execution with development database settings in .env.dev
yarn db:migrate
# Or PostgreSQL and app tooling in Docker
make dev-migrate
# Disposable PostgreSQL 17 tests; no .env.dev, bot token, or Neon account needed
yarn test:integration
```

Migration commands require only database settings and `DEV_DATABASE_HOST`, not
Telegram credentials. `db:migrate` rejects production mode and enforces development
host checks. It does not authorise production migration; that remains a release
task. Unit tests (`yarn test`) remain separate from the Docker integration suite.
The integration harness creates a uniquely named container with synthetic
credentials, a random loopback port, and temporary storage, then removes it after
success or failure. It does not use existing databases or Docker volumes.

Add SQL files to `migrations` using unique, increasing `NNN_description.sql`
versions. Never edit or rename applied files. Each run verifies SHA-256 checksums,
serialises concurrent runners, and applies the entire pending batch in one
transaction. Use transactional SQL without explicit `BEGIN`/`COMMIT` or operations
such as `CREATE INDEX CONCURRENTLY`. There is no automatic down migration; use a
reviewed corrective migration. The baseline adopts the legacy tables and preserves
IDs/data, including adding the old optional guest column; v2 constraints arrive
with their corresponding feature steps.

For Neon: use a PostgreSQL 17 or 18 **development branch** with synthetic data,
copy its direct (unpooled) connection string into `DATABASE_URL`, and set
`DEV_DATABASE_HOST` to that URL's hostname. Keep `sslmode=require`; our connection
configuration verifies certificates. Run `yarn db:migrate` before the development
bot. No Neon branch has been created or contacted by this setup. See
[Neon's connection guidance](https://github.com/neondatabase/website/blob/main/content/docs/get-started/connect-neon.md).

## Organisation and chat/topic setup

After applying migration `002`, startup grants the configured `ADMIN_ID` the
**app-admin** role. It can create organisations and appoint their initial admins.
**Org-admins** manage only their organisation; the old global `admins` table is
preserved for later verified migration and grants no v2 permissions. No production
organisation or chat mapping is created automatically.

Use these commands in a **private conversation with the bot**:

| Command | Purpose |
| --- | --- |
| `/org_create ADMIN_USER_ID Club name` | App-admin creates a club with its first org-admin |
| `/orgs` | List organisations you can manage |
| `/org_admins ORG_ID` | List that organisation's admin IDs |
| `/org_admin_add ORG_ID USER_ID` | Add an org-admin |
| `/org_admin_remove ORG_ID USER_ID` | Remove an org-admin; the last one is protected |
| `/destinations ORG_ID` | List that organisation's destinations |
| `/destination_remove ORG_ID DESTINATION_ID` | Remove an unused binding |

Bind a destination by sending a command **inside the intended chat/topic**:

```text
/destination_bind 1 public registrations Players
/destination_bind 1 public announcements Club announcements
/destination_bind 1 private admin,notifications Admin room
```

The number is your organisation ID. Names are arbitrary; purposes are a comma-separated
subset of `registrations`, `announcements`, `admin`, and `notifications`. A destination
can have multiple purposes, and an organisation can have any number of destinations.
Repeating the command updates the same organisation's binding. Bindings cannot be
claimed by another organisation or removed while referenced by events.

Bindings use the current chat and topic, not a user-supplied destination chat ID.
This command supports groups, topics, and private conversations with the bot.
For groups, the binder must be both an authorised organisation manager and
a Telegram chat admin. The bot must be a chat admin with delete permissions;
topics also require manage-topic permissions. An existing public username prevents
a group being labelled private. Telegram broadcast channels are not configured by
this command because anonymous channel posts do not identify the human binder.
`private` explicitly declares the intended audience; a topic in a group does not
provide privacy from other members. Use an explicitly private destination for
notifications. Actual delivery/notification controls arrive in later steps.

Routing matches the exact chat/topic without fallback to a whole-group binding.
`/event` now requires an organisation admin and a `registrations` destination.
Existing `/addAdmin` and `/removeAdmin` aliases manage only the organisation bound
to their current chat/topic. Event replies and callbacks verify organisation,
chat, topic, and (for callbacks) source message before accessing attendance.
Legacy events without verified mappings remain inaccessible in v2, preserving IDs
and records for step 11. V2 no longer runs the legacy automatic 30-day deletion.
Live Telegram verification still requires the dedicated development bot and
approved test chats.

## Attendance and history

Migration `003` introduces transactional attendance and retained history. All signup,
guest, manual add/remove, and capacity changes lock the event before checking current
state. Everyone counts toward capacity. Manual additions cannot bypass it, and a
capacity reduction cannot put the limit below current attendance. Removing a registered
host by name also removes their guests. Ambiguous names are rejected without deleting
anyone; the affected participant can use their own cancellation button.

Each attendance change and its actor, timestamp, participant snapshot, and counts are
saved in one transaction. Telegram bot/update IDs prevent a delivered-again update from
adding another guest or repeating a cancellation, including after a process restart.
Normal repeated clicks have different update IDs and remain separate requests.
Database failures roll back both attendance and history. Removed attendees remain in
history; historical cancellations already deleted by v1 cannot be reconstructed.

Admins can reply to an event with `/event_id`, then use these commands in an explicitly
private destination bound with the `admin` purpose:

```text
/attendance_history EVENT_ID
/cancellations EVENT_ID
```

History includes manual removals and guests. Results use Toronto time and show up to
20 records; a continuation command supplies the next cursor. Access and destination
privacy are checked before reading history, including a current Telegram visibility
check. It cannot be requested in the public registration topic.

Migration `003` refuses duplicate Telegram registrations, duplicate manual names,
orphan guests, or invalid attendee identities rather than silently deleting or merging
legacy records. A failure rolls back the migration and leaves the source data intact.
Any such records must be reviewed on a database copy during the migration rehearsal.
Existing non-positive legacy capacities are retained by the not-yet-validated check;
new/updated capacities must be positive, and legacy events still require verified mappings.
Registration-post refreshes are persisted and serialised with attendance changes.
Failed edits retain pending work; the database remains authoritative until Telegram is updated.

## Backup/restore rehearsal

The integration suite exercises PostgreSQL's native custom-format dump/restore
with synthetic events, attendees/guests, admins, migration history, foreign keys,
and sequences. For a manual **local development** rehearsal, use the same tools:

```bash
mkdir -p backups
# Replace placeholders with the local development database owner and names.
docker exec soulful-postgres-dev pg_dump -U DEV_USER -d SOURCE_DEV_DB --format=custom --no-acl > backups/dev.dump
docker exec soulful-postgres-dev createdb -U DEV_USER EMPTY_RESTORE_DB
docker exec -i soulful-postgres-dev pg_restore -U DEV_USER -d EMPTY_RESTORE_DB --no-owner --no-acl --exit-on-error --single-transaction < backups/dev.dump
```

Restore into a new empty database, not the source. Verify the source/destination
records, constraints, next generated IDs, and migration history before treating a
backup as usable. Use client tools matching the database server version; the integration suite verifies both PostgreSQL 17 and 18.
Backups are ignored by Git and Docker builds; store real backups securely outside
the repository. This verifies local tooling, not a production backup or a live
cutover rehearsal. Native options are documented in
[pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) and
[pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html).

## Legacy deployment reference

### 1. Clone the repository

```bash
git clone https://github.com/yourusername/soulful-bot.git
cd soulful-bot
```

### 2. Install dependencies

```bash
yarn install
```

### 3. Environment Configuration

Create environment files in the root of the project:

**For development** (`.env.dev`):
```env
BOT_TOKEN=your_telegram_bot_token
ADMIN_ID=your_initial_admin_telegram_id
PGUSER=postgres
PGPASSWORD=your_password
PGDATABASE=soulful_bot
PGHOST=postgres
PGPORT=5432
```

**For production** (`.env.prod`):
```env
BOT_TOKEN=your_production_telegram_bot_token
ADMIN_ID=your_initial_admin_telegram_id
PGUSER=postgres
PGPASSWORD=your_secure_password
PGDATABASE=soulful_bot
PGHOST=postgres
PGPORT=5432
```

**Environment Variables:**
- `BOT_TOKEN`: Your Telegram bot token obtained from the BotFather
- `ADMIN_ID`: Your Telegram ID to be set as the initial admin
- `PGUSER`: PostgreSQL username
- `PGPASSWORD`: PostgreSQL password
- `PGDATABASE`: PostgreSQL database name
- `PGHOST`: PostgreSQL host (use `postgres` for Docker, `localhost` for local)
- `PGPORT`: PostgreSQL port (default: 5432)

### 4. Running the Bot

**Development mode:**
```bash
make dev
```

**Production mode:**
```bash
make up
```
## Makefile Commands

The project includes a comprehensive Makefile for managing Docker containers, databases, and deployments. Run `make help` to see all available commands.

### Production Commands

| Command | Description |
|---------|-------------|
| `make up` | Start production containers using `.env.prod` file |
| `make down` | Stop production containers |
| `make build` | Rebuild production containers |
| `make logs` | Show production container logs (follow mode) |
| `make status` | Show production container status |

**Example:**
```bash
# Start production environment
make up

# View logs
make logs

# Check status
make status

# Stop when done
make down
```

### Development Commands

| Command | Description |
|---------|-------------|
| `make dev` | Start development containers using `.env.dev` |
| `make dev-down` | Stop development containers |
| `make dev-logs` | Show development container logs (follow mode) |
| `make dev-status` | Show development container status |

**Example:**
```bash
# Start development environment
make dev

# View logs
make dev-logs

# Stop when done
make dev-down
```

### Database Commands

| Command | Description |
|---------|-------------|
| `make db-shell` | Connect to production PostgreSQL shell |
| `make dev-db-shell` | Connect to development PostgreSQL shell |
| `make dev-db-reset` | Reset development database (stops containers, removes volume, restarts) |

**Example:**
```bash
# Connect to development database
make dev-db-shell

# Reset development database (useful for testing)
make dev-db-reset
```

**Database Shell Usage:**
Once connected, you can run SQL commands:
```sql
-- List all tables
\dt

-- Query events
SELECT * FROM events;

-- Exit
\q
```

### Cleanup Commands

| Command | Description |
|---------|-------------|
| `make clean` | Stop and remove production containers, networks, and volumes |
| `make dev-clean` | Stop and remove development containers, networks, and volumes |
| `make force-clean` | Force stop and remove ALL containers (dev + prod) |

**Example:**
```bash
# Clean up development environment
make dev-clean

# Nuclear option - remove everything
make force-clean
```

### Help

```bash
make help
```

Displays all available commands with descriptions.

## Bot Usage

### Commands

- `/start` - Welcome message for the bot
- `/event "Event Description" max_attendees` - Creates a new event (admin only)
- `/addplayer <name>` - Admin command to add a player to the event
- `/removeplayer <name>` - Admin command to remove a player from the event
- `/addadmin <user_id>` - Admin command to add a new admin
- `/removeadmin <user_id>` - Admin command to remove an admin
- `/updatedescription "New Description"` - Update event description (admin only)
- `/updatemaxattendees <number>` - Update max attendees for event (admin only)

### Registering for Events

Users can register or unregister from events by clicking the inline buttons provided in the event message.

### Admin Actions

Admins can add or remove attendees manually and manage other admins. Only admins can perform these actions.

## Local regression tests

### Code formatting

```bash
yarn lint:fix # Apply formatting and blank-line rules to source and tests
yarn lint     # Check formatting without changing files
```

Prettier handles indentation and line wrapping. ESLint with Stylistic rules adds
blank lines before returns, around functions and blocks, between class methods,
and after groups of declarations/imports. Related declarations stay together;
extra blank lines and trailing whitespace are removed. Conditionals and loops
use braces. Meaningful phases within a function still need a readability review.
These tools are development dependencies and do not change application behaviour.

No Telegram token, database, Neon project, or environment file is needed:

```bash
yarn install --frozen-lockfile
yarn test
yarn test:types
yarn build
```

The baseline uses Jest with ts-jest for the existing CommonJS TypeScript code.
It covers event creation, signup callbacks, guests, admin command routing,
service checks, and attendee-list rendering. Database connections, file logging,
and Telegram calls are mocked; real pg/dotenv imports and Telegram network
attempts fail the suite. Tests use synthetic users and chats.

These are regression tests, not a substitute for PostgreSQL integration tests
or development-bot checks. Known existing defects and follow-up steps are tracked
in [the implementation checklist](docs/v2-implementation.md).

## Testing Production-Like Environment

To test your bot in a production-like environment locally:

1. Ensure your `.env.prod` file has test credentials
2. Run: `make up`
3. Test your bot functionality
4. Check logs: `make logs`
5. Stop when done: `make down`

This uses the same Docker setup as production, so you can catch issues before deploying.

## Deployment

The bot is containerized with Docker and can be deployed to any platform that supports Docker Compose:

- **DigitalOcean App Platform**
- **AWS ECS**
- **Google Cloud Run**
- **Railway**
- **Fly.io**
- **Self-hosted VPS**

### Deployment Steps

1. Set up your environment variables on your deployment platform
2. Ensure Docker and Docker Compose are available
3. Run `make up` or use your platform's Docker Compose support
4. Monitor logs using `make logs`

### Environment Variables for Production

Make sure to set all required environment variables:
- `BOT_TOKEN`
- `ADMIN_ID`
- `PGUSER`
- `PGPASSWORD`
- `PGDATABASE`
- `PGHOST`
- `PGPORT`

## License

This project is licensed under the ISC License.

## Author

George Vesper

## Event drafts and publication (v2)

Use a bound destination with the `admin` purpose as an app-admin/org-admin. These
commands do not need AI. Settings and venue changes are previewed and saved only
by the initiating admin's confirmation button in the same chat/topic.

1. `/event_settings` lists the organisation defaults and saved venues.
2. `/event_defaults JSON` patches the organisation defaults. Review the full
   resulting settings, including payment instructions, before confirming.
3. `/venue_save JSON` creates or replaces a venue by its exact name. Include the
   full venue record; `defaults` accepts only `startTime` and `endTime`. Empty `parking`
   and `contact` strings explicitly mean no instructions/contact; missing fields
   are rejected. `aliases` may be empty.
4. `/event_preview JSON` selects a saved venue by name, alias, or address and
   prepares a dated preview. It shows the event and announcement text plus exact
   registration/announcement chats and topics. The “Подтвердить и опубликовать”
   button saves the event snapshot and outgoing messages in one transaction, then
   immediately publishes registration followed by the selected announcements.
   The legacy `/event "Description" max` command still creates a signup post in
   its current registration destination; use `/event_preview` for saved venues
   and announcements.

Synthetic setup examples (replace all details with approved settings):

```text
/event_defaults {"startTime":"17:00","endTime":"22:00","price":20,"currency":"CAD","payment":"REPLACE with approved payment instructions","min":12,"max":20,"template":"Игровой вечер: {{venue}}, {{date}}"}
/venue_save {"name":"Test Hall","aliases":["hall"],"address":"1 Test Street","parking":"REPLACE with approved parking instructions","contact":"","defaults":{"startTime":"18:00","endTime":"23:00"}}
/event_preview {"venue":"hall","date":"2026-12-20"}
```

Only run the next command after confirming the preceding configuration preview.
Commands can be sent with JSON over multiple lines. Dates accept `YYYY-MM-DD` or
day-first `DD.MM`, `DD/MM`, and `DD-MM` (for example, `"date":"20.12"`). Without a
year, the bot selects the nearest valid calendar occurrence today or later in
Toronto, including year rollover and leap dates, and shows the resolved year before
confirmation. If today's start time has passed, it asks for a correction rather than
silently selecting next year. Forms persist the resolved date across restart.

Local times are `HH:mm`, and timezone is `America/Toronto` (supported years
2000–2100). Forms show effective organisation/venue hours without creating an event
override; changing venues preserves explicitly entered hours. Invalid dates, past
new starts, reversed intervals, and missing/repeated DST hours are rejected.
The end date defaults to the start date. For overnight events, explicitly supply
`"endDate":"2026-12-21"` or a day/month resolved relative to the start date;
the end must be after the start. Confirmation rechecks the schedule. Already-started
events can still be corrected; future events cannot be moved into the past.
Relative English/Russian requests such as “next Sunday” belong to the later AI step.

Event input accepts `settings` with explicit overrides. Hours resolve from event input,
then venue hours, then organisation defaults. Price/currency, payment, attendance limits
and templates resolve from event input, then organisation defaults; old financial venue
overrides do not affect new drafts. Hours, price/currency, payment,
and minimum/maximum attendance must resolve before a preview can be created.
`template` is an optional plain-text introduction supporting `{{venue}}` and
`{{date}}`; standard date/address/price/payment details follow. Administrative previews
show capacity separately; new public signup copy omits the technical minimum/maximum line.
Payment text supports `{{price}}` and `{{currency}}` in new snapshots, allowing the reminder
to use the same fee as the cost line. Other text remains literal. New bodies use capitalised
weekdays, 12-hour times and dollar-prefixed prices. Old snapshots/reviewed event drafts
retain their stored rendering version and announcement copy.
Templates cannot run code or access other fields. Attendees are rendered separately
and are never copied from a template or example roster.

If more than one registration destination exists, specify `registrationId` from
`/destinations ORG_ID`. `announcementIds` optionally selects a subset of bound
announcement destinations (`[]` means none); omission uses notification defaults.
The `notifications` event field can override announcement enabled state and destinations before confirmation.
Exactly one registration destination is selected. These choices are frozen in the
preview, including topics. Unknown, foreign, and incorrectly purposed IDs are rejected.

Confirmations expire after one hour, are bound to the initiating actor and
organisation. Repeated event confirmation returns the same saved event and only
attempts destinations that are safe to send; it cannot create another event.
Settings changes invalidate outstanding
previews; changed selected destinations also require a new event preview. Current
permissions are rechecked inside the confirmation transaction. Subsequent venue or
default changes do not rewrite saved events. Pending event previews made before
migration 005 expire on upgrade: their old confirmation did not authorise sending
messages. Previously saved unpublished events are not automatically published.
No deadlines, scheduled jobs, or AI interpretation are involved.


### Registration-open announcements

Configure announcement text separately from the signup post, for example:

```text
/event_defaults {"announcementTemplate":"Открыта регистрация на {{date}} в {{startTime}}! {{venue}}","announcementLink":true}
```

Confirm that settings preview before creating an event. Venue defaults and explicit
`settings` in `/event_preview` can override these fields with the usual precedence.
The announcement supports `{{date}}`, `{{startTime}}`, and `{{venue}}`, with your own
plain text and emoji. HTML in input is displayed literally. Rendered announcements
are limited to 3000 characters to leave room for the optional link. No payment
instructions or roster are automatically appended to announcements.

`announcementLink: false` omits the link. Links use Telegram's
[message-link format](https://core.telegram.org/api/links#message-links) for
supergroups, including topics; membership is still required for private groups.
For basic groups or direct messages, disable the link or choose a supergroup.
Each new event sends a new announcement per selected destination. Existing
announcements and their links are never rewritten after event edits/deletion.

### Publication status and safe retries

From a configured admin chat/topic:

```text
/publication_status EVENT_ID
/publish_event EVENT_ID
```

Status reports registration, announcements, alerts, and pending/failed roster refreshes. An explicit
retry sends only pending or definitely rejected deliveries, after Telegram's
`retry_after` interval if supplied. Successful sends are skipped. Announcements
wait for the signup message ID to be saved. Concurrency and repeated Telegram
updates cannot create multiple registration sends for the same event/update.

A timeout, server error, interrupted send, or database failure after Telegram
accepts a message can leave its outcome uncertain. Such sends are blocked from
retries and shown for manual inspection; checking status does not send anything.
There is no automatic repost or “force resend” command. Startup and committed changes
wake delivery recovery. Pending sends and rate-limited sends resume automatically;
permanent rejections require fixing the cause and an explicit `/publish_event` retry.
Chat cooldowns survive restarts and apply across topics and events. No timer polls an
idle database: timers are scheduled only for known retries. Infrastructure failures
get five bounded retries; a later change or restart wakes recovery again.

If an admin manually deletes a signup post, the bot learns about it when a later
edit receives Telegram's missing-message response. It records the post as deleted,
retains event/attendance/history data, skips later refreshes and publication, and
leaves announcements untouched. Permission errors are treated separately. Telegram
deletion notifications are not assumed. Roster updates read current database content
while holding the event lock through a bounded Telegram edit (15 seconds for lookups
and edit together), so competing attendance/description changes cannot overtake it.
Network errors retry edits with the latest roster, up to five attempts; permission or
invalid-message errors park the refresh immediately. `/publication_status` shows this,
and `/publish_event` re-enables a parked refresh after the cause is fixed. New attendance
or description changes also request a fresh edit. No old announcement is edited.


### Notification settings

Use a configured admin chat/topic. Alerts are off by default; registration-open
announcements are on. Bind private alert destinations with the `notifications`
purpose using the existing destination commands, then obtain IDs with `/destinations ORG_ID`.

```text
/notifications org
/notifications org {"minimum_reached":{"enabled":true,"destinationIds":[3]},"below_minimum":{"enabled":true,"destinationIds":[3]}}
/notifications 42 {"below_minimum":{"enabled":false}}
/notifications 42 {"below_minimum":{}}
```

These commands show or immediately update notification preferences. Types are
`announcement`, `minimum_reached`, and `below_minimum`. Each accepts `enabled` and
`destinationIds`; an empty list selects no destinations. Omitted fields retain their
values. An empty type object clears that type's settings, restoring inheritance for
an event or the built-in defaults for an organisation. Event fields override organisation
fields. Without a selected list, all currently eligible destinations are used.
Announcements require `announcements`; alerts require `notifications` and explicit
private designation. Foreign or incorrectly purposed destinations are rejected.

Configure an event before publication by adding `notifications` to its preview:

```text
/event_preview {"venue":"Test Hall","date":"2026-12-20","notifications":{"announcement":{"enabled":false},"minimum_reached":{"enabled":true,"destinationIds":[3]}}}
```

The preview displays effective notification settings. `announcementIds`, when supplied,
sets that event's announcement destination selection. Later selection changes can
cancel queued announcements, but do not add destinations to an already reviewed post.
Organisation notification changes invalidate outstanding event previews.

Minimum alerts use the event's saved minimum and count every participant, including
guests and manual additions. They include the count and names added/removed at the
crossing. Legacy free-text events have no saved minimum and therefore produce no
minimum alerts. Attendance, history, pending roster refresh, and alerts commit together.
Duplicate updates and changes that stay above/below the threshold do not create alerts.
A later crossing can create a new alert. Disabling a type or removing a selected
destination cancels its unsent records; re-enabling never replays cancelled/history
alerts. Already started sends cannot be recalled. Delivery rechecks current bindings,
privacy and settings. Routine tests use mocked Telegram; live validation still requires
an approved development token and chats.


## Development diagnostics and checkpoint 8.1

There is no application delay between commands or signup button clicks. Ordinary
messages do not consume a cooldown. Transactional update replay protection, capacity
constraints and Telegram delivery `retry_after` handling remain enabled.

Local logs are `logs/combined.log` and `logs/error.log`; follow with
`tail -f logs/combined.log`. New file entries have no colour codes. Logs use English
operation messages plus allow-listed context (organisation/event/update IDs, safe
error codes, outcome and retry information). Known validation failures are warnings;
unexpected failures are errors. Raw exception messages, SQL detail, payment text,
credentials and Telegram update payloads are not logged. Unexpected failures retain
safe source/build/library stack locations. Keep new log messages static or based on
known application reason labels; never interpolate user text or raw error messages.

Example file entry:

```text
2026-10-08T20:00:00.000Z [error]: Registration message refresh failed | {"eventId":1,"operation":"roster_edit","errorCode":"telegram_403","reason":"Telegram permission denied","retryable":false}
```

A central bot error handler logs failed updates and attempts a generic Russian
reply/acknowledgement once; it never reruns a handler whose side effects may have
already committed. `Telegram bot polling started` is logged on actual polling startup.

Run database regressions against disposable synthetic PostgreSQL instances:

```bash
yarn test:integration
TEST_PG_VERSION=18 yarn test:integration
```

The default is PostgreSQL 17. PostgreSQL 18 matches the existing Neon development
version; neither command reads `.env.dev` or modifies Neon. Schema assessment and
later additive changes are tracked in `docs/v2-implementation.md`.


## Event discovery and history (checkpoint 8.2)

In a configured admin chat/topic:

- `/events` lists upcoming events, ten per page, followed by legacy events whose date is unknown. Buttons open details or switch to past events.
- `/events past` lists past events. `/events 2026-10-11` searches a Toronto calendar date; `/events High Park` searches the saved venue name. Searches show choices rather than guessing between matches.
- `/event_id` opens event selection. Reply to an event card, a **confirmed** event preview or the original signup post with `/event_id` to retrieve its ID. Preview mappings created from this checkpoint onward survive restart; older previews have no mapping.
- Event cards show date, venue, Toronto time, attendance and an ID for support/command fallback, with delivery/history buttons. Each admin opens their own card for navigation; another authorised admin can still use reply-based ID lookup.
- `/attendance_history ID [PAGE]` and `/cancellations ID [PAGE]` use one-based pages, newest first, ten **whole operations** per page. A host cancellation and its guests stay together. Buttons move pages and switch between all changes and cancellations. Long pages split into messages without dropping names.
- History requires a configured private admin destination, current admin access and a fresh Telegram privacy check. Names/usernames are captured at the time of new operations; older unknown actors receive a neutral label, without inferred identities.
- Publication responses show a short delivery summary. **Подробности доставки** exposes per-destination results; group titles and configured topic labels replace raw chat/topic IDs.

Migration `007_event_discovery.sql` adds typed event start/end instants and revisions,
organisation/date and history indexes, destination tuple consistency, historical actor
names and persistent card/preview mappings. Explicit reviewed snapshot instants are
backfilled; legacy prose is never parsed for dates. Existing migrations remain unchanged.
Group titles are learned from Telegram updates/binding; the configured destination name
is the topic label. The bot does not enumerate topics or resolve arbitrary usernames.
Apply with `yarn db:migrate` while the development bot is stopped, then `yarn startDev`.
Personal-chat menus and guided editing are implemented; pinning remains checkpoint 8.4.


## Personal-chat administration (checkpoint 8.3)

### Admin groups/topics (checkpoint 8.10)

`/menu` also opens the same controls in a chat/topic bound with the `admin` purpose.
Its organisation comes from that binding. Events, reviewed creation/editing, venues,
organisation defaults, notifications, pins and organisation admins use the shared
screens/services. Organisation creation/switching stays private. History still requires
a genuinely private admin destination; a public topic does not make a group private.

Each admin has a separate panel/form per chat and topic, labelled with their name.
For text fields, reply to the bot's current addressed input prompt. Selective ForceReply
targets the initiating admin; ordinary conversation, other users, wrong topics and old
prompts are ignored as input. Inline buttons keep Back/Cancel/Menu, current access and
ownership checks. Group menus do not install the bottom reply keyboard. Forms, current
prompt and panel survive restart with the same one-hour expiry; `/menu` offers Resume.
Ordinary supergroup reply threads use the chat's topic-zero binding; only actual
forum-topic messages select a configured topic. A reply-chain ID is not a topic binding.
Migration `012_group_administration.sql` preserves private sessions and adds topic scope
and current input-prompt identity. No legacy migration is modified.

### Private administration

Review fixes (checkpoint 8.11): recoverable menu errors keep correction controls usable.
Rebinding an admin chat resets its old session context safely; reopen `/menu` for the
new organisation. Private attendance alerts recheck actual Telegram visibility before
sending; public/unknown visibility is reported in publication status and permits an
explicit `/publish_event ID` retry after correction. Rate-limit retries respect cooldowns.
Long rosters compact display names only when needed, retain instructions/guest nesting
and the total, and report an accurate remainder for unusually large events. Stored names
and attendance remain complete. Event descriptions are limited to 2500 characters.

Send `/start` or `/menu` directly to the bot. Organisation admins can select only
organisations they manage; app admins can select all and create organisations.
The private chat does not need a destination binding. A selected organisation is
navigation state; services check current permissions on every action.

Button navigation edits the current bot panel. After typed input or a command, a fresh
panel appears below your message; validation errors keep the correction prompt and
buttons together. The old keyboard is removed where possible and retired actions are
rejected even if Telegram cannot remove it. Your messages are retained. The latest
private panel survives restart. A deleted/uneditable panel gets a replacement; editing
failures from rate limits, network or permissions never trigger a blind replacement.
Fresh long responses put plain overflow text before the single navigation keyboard.
Event publications and durable action receipts remain separate; completion controls
appear below the receipt.

Nested screens have **← Назад** for their parent and a separate **Меню** shortcut.
Event cards return to the previous list page, search and upcoming/past view; delivery
and history return to the event. Pagination uses **Предыдущая**. Event settings/editing
return to the event, organisation settings return to Settings, and venue forms return
to Venues. Back and Menu retain an active form; Home offers **Продолжить форму**.
Cancel discards it. Organisation switch clears the form and saved list position.

Home provides Events, Create event, Venues and Settings. Administrators and the guide
to connect groups/topics are under Settings. Send `/menu` once to enable the persistent
**Меню** button beside the private chat input. It returns Home without discarding your
form; **Продолжить форму** restores it, including after restart. This shortcut is ordinary
Telegram reply-keyboard text, intercepted before form parsing with current access checks.
Contextual actions retain inline buttons. Event **Публикации** shows where signup posts,
announcements and alerts were sent and whether pinning succeeded. Attendance history
uses green markers for additions and red markers for removals, preserving grouped guests.
Use buttons to choose saved venues/destinations, change
notification types/destinations and select known organisation members as admins.
External admins can be added by numeric Telegram ID. Group connection still uses
`/destination_bind` in the actual group/topic so Telegram permissions are checked.

Create/edit forms use field buttons and short input prompts. **Back** retains values;
**Cancel** clears the form. Each private user/chat has one active form, with a fixed
one-hour expiry; `/menu` opens Home with Resume after restart. Switching organisation clears it.
The main event form shows venue, date and hours. **Дополнительные настройки** contains
price/currency/payment, capacity, text overrides, overnight end date and notification/pin
preferences. Effective shared values are shown without creating overrides. The advanced
screen survives restart; Back returns to the main form. Venue forms keep usual hours
directly accessible and do not offer financial defaults.
Old or other-user menu buttons are rejected. Venue/default/event content is shown in
a preview and saved only after confirmation. Creation-time notification choices are
part of that preview. Notification switches for existing events apply immediately;
re-enabling does not replay historical alerts.

Open an event card and choose **Изменить событие** to edit venue, date/end date,
start/end time, price/currency/payment, min/max, template or full signup text.
A full signup text replaces the generated event body; `-` restores generated text.
The roster and signup buttons remain managed by the bot. Venue/default changes do
not silently alter existing event snapshots. Reviewed edits atomically save the
snapshot, body, timestamps and capacity and queue a roster refresh. Stale event
revisions and a capacity below current attendance are rejected. Existing announcements
remain unchanged; a deleted signup post is retained and not recreated.

Existing commands remain available. Event draft, browsing/history and notification
commands also work in the selected private organisation, for example:

```text
/event_edit {"eventId":1,"settings":{"price":25}}
/event_preview {"venue":"Test Hall","date":"2026-10-11"}
/notifications 1 {"minimum_reached":{"enabled":true}}
```

The bot loads the current revision when preparing command edits; admins do not need
to supply internal version numbers. Reply-based `/event_id` lookup supports new menu
previews after confirmation. Regular participants retain the existing group signup
buttons; participant personal-chat profiles remain deferred.

Migration `008_private_administration.sql` adds persistent private sessions, known
user names, edit-draft references and replay-safe organisation creation. Existing
migrations remain unchanged. Private source checks require the Telegram private chat
and the actor's matching chat/user identity. Known-user selection stays scoped to the
organisation; usernames are never resolved through arbitrary lookups. Pinning remains
checkpoint 8.4.


### Opt-in message pinning (checkpoint 8.4)

In personal `/menu`, Settings → Закрепление controls organisation defaults. New-event
forms have separate signup/announcement pin switches shown in the reviewed preview;
event cards also expose their overrides. Both types are off by default. Group admin
commands are `/pins org` or `/pins EVENT_ID`, with an optional patch such as
`{"registration":true,"announcement":false}`. A value of `null` restores inheritance.

Pinning uses `disable_notification: true` after the successful post is persisted.
The bot needs `can_pin_messages` in groups or `can_edit_messages` in channels.
The existing delivery worker recovers committed pins on startup and honours Telegram
cooldowns. A failed pin leaves its publication sent: delivery details show the pin
outcome separately, and `/publish_event EVENT_ID` retries failed pins after the cause
is fixed, without resending successful posts. Transient pin failures have five attempts;
repeating a silent pin after an uncertain response never republishes the message.

Disabling cancels pending/failed pins and does not unpin existing messages. Enabling
applies to subsequent sends; it does not backfill old/cancelled pins. To customise a
new event before sending, use its form switches or `pins` in `/event_preview` JSON.

Development checks still to perform interactively: enable signup/announcement pins
for a synthetic new event and confirm both destinations; test denied pin permission
and retry; delete a signup post and trigger a roster edit; test a non-admin account,
multi-organisation navigation, history pagination and restart with pending work.

Research follow-ups are checkpoints 8.5–8.7 in the canonical roadmap. They follow
[Telegram inline-keyboard guidance](https://core.telegram.org/bots/features#inline-keyboards)
and [grammY menu guidance](https://grammy.dev/plugins/menu), using the existing menu
implementation. Formatting stays deterministic; AI can propose reviewed wording later.


### Player profiles and game nicknames

In private chat, open `/profile` and choose “Изменить ник”, or send `/nickname Vesper`.
Remove it with “Удалить ник” or `/nickname -`. Each Telegram account has one optional
nickname across clubs. New signups use it; otherwise the Telegram name is used.
Existing registrations/history keep their original names, and guests use the name
recorded for their registered owner. Nickname input expires after 15 minutes and can
survive restart. Names may repeat; Telegram IDs still identify accounts.

Non-admin private `/start` and `/menu` show only the player profile. Admins can open
“Мой профиль” from their private menu; profile input does not discard an admin form.
No AI key or organisation membership is required to set a nickname.

### AI attendance (checkpoint 9.5)

In a configured registration chat/topic, reply to the bot's registration post or mention
the bot: `Запиши меня`, `Отмени мою запись`, `Добавь моего гостя`, or
`Удали моего последнего гостя`. Review the event/action and reply `да` or `нет`.
One operation per request; cancelling signup also removes its guests. Signup uses the
current personal nickname, with Telegram-name fallback. Private non-admin chat remains
for profile settings.

Admins can use their private/admin chat to request `Добавь участника Vesper на событие
18 октября` or `Удали участника Vesper на событие 18 октября`. Manual names must be
explicit and unambiguous; adding a manual name does not assign a Telegram account.
Questions/reviews persist for 15 minutes; confirmation requires the same actor/chat/topic
and current bot message. Changed permissions/events/removal targets invalidate the review.
Capacity and duplicate protection remain enforced. Attendance/history questions are supported for admins; commands/buttons remain available
during AI failure.

### AI administration (checkpoints 9.1–10.3)

Save `GEMINI_API_KEY` in the ignored `.env.dev` and restart the development bot.
`GEMINI_MODEL` defaults to pinned `gemini-3.5-flash-lite`. Explicit `gemini-3.8-flash`, `gemini-2.5-flash` and
`gemini-2.5-flash-lite` overrides remain supported for accounts with access; Google
rejects 2.5 Flash generation for new users even when model listing succeeds.
Use a Google Free-tier project with billing disabled; the application
does not switch providers/models or retry quota failures. Model choice alone does not
prevent charges on a billing-enabled Google project. Removing the key disables AI.
Check the project's actual limits in [AI Studio](https://aistudio.google.com/rate-limit).
On 2026-10-11, development Flash Lite allows 500 requests/day and 15/minute;
3.8 Flash allows only 20/day and 5/minute. Live development checks share these quotas.

Select an organisation via `/menu` in private chat, then write
`Открой событие на следующее воскресенье на 90 Stadium Road`.
In a configured admin chat/topic, mention the bot, for example
`@soulfulTestBot открой событие на следующее воскресенье на 90 Stadium Road`.
Reply to the bot's question to clarify. Review the full preview, then reply to that
message with `да` to publish or `нет` to cancel. Buttons remain an alternative.
For edits, reply to an event card with a request such as `Перенеси начало на 19:00`,
or identify the event by saved venue/date. Every edit needs its own reviewed confirmation.

Complete event requests can include a one-off location, relative start, duration and
event-only price, for example `Создай событие сегодня через час, локация High Park,
бесплатно, на 3 часа`. Unsaved locations do not require a street address and are not
added to saved venues. Relative times use Toronto and the original request clock.
Private follow-ups continue a pending question without requiring Telegram Reply;
publication confirmation still requires replying to the current preview with `да`.
Free club event posts omit payment instructions; shared defaults remain unchanged.

AI also supports saved venues and organisation-wide fees/currency/payment/limits/hours,
signup/announcement templates and announcement-link preference. For example:

- `Измени стоимость для организации на 25 CAD`.
- `Для 90 Stadium Road установи время с 18:00 до 23:00`.
- `Добавь площадку New Hall по адресу 2 Test Road, время 18:00–23:00`.
- `Покажи настройки` or `Покажи площадки`.

Changes always require a reviewed preview and `да`/`нет` reply or confirmation button.
Reply to clarification questions rather than starting unrelated messages. Provide exact
new address/parking/contact/payment/template text; AI cannot invent or rewrite those
values. Clearing parking/contact or the signup introduction must be explicit. Venue
hours can inherit organisation defaults; fees/payment/limits stay shared. Existing
events and announcements retain their saved values. Venue rename/delete are unavailable.
AI also supports notifications, pin preferences, publication status/safe retries and
upcoming/past event browsing with date/venue filters. For example:

- `Покажи ближайшие события` or `Покажи прошлые события на 90 Stadium Road`.
- `Включи для организации уведомления о наборе минимума в чате Admins`.
- Reply to an event card: `Выключи закрепление регистрации для этого события`.
- Reply to an event card: `Проверь публикации` or `Повтори неудачные отправки`.

During an authorised AI request the bot shows a quiet `⏳ Обрабатываю запрос…`
message in the same chat/topic and removes it after the result or error arrives.

Specify organisation-wide preferences or an event; ambiguous scope asks for clarification.
Use saved chat/topic names. Attendance alerts can only target eligible private destinations.
Event searches remain in context so a follow-up can select an older event by its name/date.
Notification/pin changes and publication retries need review and text/button confirmation;
status and browsing queries are read-only. Reviews persist through restart for one hour,
and concurrent event/settings/routing changes require a new preview. Sent/uncertain messages
are not resent; deleted posts are not recreated; Telegram cooldowns remain enforced.
Pin preferences apply to new sends, disabling does not unpin old posts, and enabling
notifications does not replay old alerts.

AI organisation administration examples:

- In private chat: `Покажи мои организации` or `Выбери организацию Soulful Test`.
- In private chat, app-admin only: `Создай организацию New Club, первый администратор — я`.
- `Покажи администраторов` or `Добавь @known_username администратором организации`.
- Reply to a person's Telegram message with a bot mention to request an admin change.
- `Покажи чаты и темы` or `Удали назначение Temporary admins`.
- For an existing binding: `Используй Admins для администрирования и уведомлений`.

Admin and routing changes need a preview and confirmation. Unknown usernames cannot
be looked up reliably from Telegram: use a trusted reply/forward with visible sender,
or explicitly provide the person's Telegram ID. The last org-admin cannot be removed;
app-admin roles cannot be granted by AI. Referenced destinations cannot be deleted.
Organisation selection/creation stay private, and other changes use the selected organisation.

To connect a new group/topic, first select the organisation in private chat. Make the
bot and yourself Telegram administrators, then send a bot mention **in that group/topic**,
for example `@soulfulTestBot подключи эту тему как закрытое назначение анонсов с названием News`.
The bot sends a private continuation prompt to the same user. Reply `продолжить`, review
the captured chat/topic and proposed settings, then reply `да` or `нет`. This identifies
the real chat/topic without manually finding its ID. User/bot rights and privacy are
checked again before saving. Groups need delete-message permission; topics also need
the bot's manage-topic permission. A conflicting/unfinished private form must be completed
or cancelled first. Connection reviews survive restart for one hour; switching organisations
clears them. Attendance actions and admin attendance/history questions are supported.
The original request and limited venue/date choices go to Gemini; keep secrets out of
requests. Saved payment/contact text, participant lists and database IDs are excluded
from provider context. Google Free-tier data handling is described in its
[pricing documentation](https://ai.google.dev/gemini-api/docs/pricing).
Missing key, quota exhaustion and provider errors leave commands/menus available.
HTTP 400/401/403/404 errors need an app administrator to check key/model access.
Conversational reviews expire after one hour and survive a bot restart; navigation
invalidates old text confirmations.

### Readable event messages (checkpoint 8.5)

New event previews/posts use deterministic Russian text with a friendly date,
Toronto hours, emoji labels, spaced venue/payment sections and optional parking/contact.
The roster remains managed separately. Same-day intervals show one calendar date;
overnight intervals show both dates and years. Venue/default previews and
`/event_settings` use readable labels instead of raw JSON.

When omitted, the introduction defaults to
`Следующий игровой вечер состоится {{date}}!` and the announcement defaults to a
short registration-open message with date, time and venue. Explicit custom templates
are preserved, and an empty introduction stays empty. Existing custom `{{date}}`
substitution remains ISO; the built-in default copy and date sections use friendly
Russian dates. Payment, prices, addresses, parking and contacts always come from saved
configuration, never from the illustrative example. No deadline is inferred.

Old reviewed drafts retain their original presentation. Existing published posts and
announcements are not reformatted automatically; a reviewed content edit uses the new
layout while preserving custom signup text. Automated checks cover legacy drafts,
exact preview/stored publication text and rendering limits. Actual Telegram appearance
remains a manual development check; start a new preview to inspect it.

### AI attendance questions (checkpoint 10)

In a private chat or configured admin chat, identify the event by date/venue or reply
to its card, then ask `Сколько мест осталось?`, `Покажи текущий состав`,
`Кто вышел?` or `Покажи историю записей`. Missing or ambiguous events prompt for
clarification. Summary includes registered players, guests, manual entries, available
places and the saved minimum; legacy events without a saved minimum say so.

Roster and history names require a private admin source whose Telegram visibility
is rechecked before loading names. Cancellations show historical removals, including
people who later rejoined. Rosters and history use ten entries/operations per page
with Next/Previous/Back buttons; natural-language page requests are also supported.
These queries are read-only and need no confirmation. Results come directly from
the database and never go to Gemini. Participant AI remains limited to self attendance.
Person/time-filtered history and payment-status questions are unsupported.

### Conversational context and event edits

Follow-ups such as `Кто вышел оттуда?` reuse the current actor-owned event panel for
up to its existing one-hour expiry, within the selected organisation/chat/topic. Explicit
event dates/venues and replies take priority. Previous answers/rosters are never sent to AI.
Opening an unrelated menu or switching organisations removes that event context.

For a selected event, AI can propose payment, min/max, signup/announcement templates,
announcement-link preference and full registration text as well as date/venue/hour/fee
changes. Supply exact new payment/text values; the bot will not invent them. These edits
affect only the event and require the existing preview plus confirmation. Empty custom
registration text or signup template restores automatic rendering when explicitly requested.
Attendee broadcasts are available from a private admin source: reply to an event card
and ask `Отправь участникам этой игры точный текст «Начинаем в 18:00»`. Review the
registration destination and recipient count, then reply `да` to that preview. Only
registered Telegram accounts are mentioned; guests/manual names without accounts are
not fabricated. Changed routing/recipients require a fresh preview. Uncertain sends are
not automatically retried; check the destination before requesting another broadcast.

In private chat, ask `Мой ник Vesper`, `Удали мой игровой ник` or `Покажи мой профиль`.
Review the proposed change and reply `да` to the current bot message (or use its button).
Non-admin private AI is restricted to self-profile actions. Reviews expire after 15 minutes,
survive restart and cannot be reused after confirmation/cancellation/profile changes.
The existing /profile and /nickname commands remain available without AI.

Admin previews separate registration and announcement copy with divider lines. After
confirmation the same panel becomes a compact result with event controls and a post link.
Extra preview chunks are removed; published post text stays unchanged. Save reviews use
“Хочешь сохранить?”. Back and /menu replace bottom Menu buttons; open /menu once to
remove any old persistent keyboard. Delivery failures and uncertain outcomes remain explicit.
