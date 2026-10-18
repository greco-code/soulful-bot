# Soulful Bot

Telegram event registration for Soulful Mafclub Toronto. Organisation admins manage
venues, event defaults, reviewed event publication and edits. Players register, bring
guests and cancel through buttons or reviewed AI requests. PostgreSQL owns attendance,
capacity, history, sessions and delivery recovery.

Development is on `codex/v2`; the existing production bot remains live. Do not merge
v2 into `main` before a separately authorised cutover. The v2 deployment workflow is
manual. The requirements are in [the v2 plan](docs/v2-plan.md); remaining live
acceptance checks are in [the implementation checklist](docs/v2-implementation.md).

## Start here

You need Node.js 24, Yarn Classic and Docker for local PostgreSQL/integration tests.
A dedicated development Telegram bot is needed only when running the bot itself.

```bash
nvm use
yarn install --frozen-lockfile
yarn test
yarn test:types
yarn build
```

These checks require no token, AI key or environment file. For database and complete
conversation coverage, start Docker and run:

```bash
yarn test:integration
TEST_PG_VERSION=18 yarn test:integration
```

Each integration run creates and removes its own disposable PostgreSQL container,
using synthetic credentials, temporary storage and a random loopback port. It never
uses an existing database or volume. Routine tests mock Telegram and AI; they never
contact real chats or providers.

## Code map

| Location | Responsibility |
| --- | --- |
| `src/index.ts`, `src/dev.ts`, `src/bot.ts`, `src/polling.ts` | Startup, draining shutdown, bounded polling and ordered handler registration |
| `src/features/events` | Event/default/venue rules, preparation, previews, atomic confirmation, discovery and event commands |
| `src/features/attendance` | Capacity transactions, account/guest/manual changes, history and attendance reviews |
| `src/features/administration` | Persistent admin sessions, shared menu navigation/forms and conversational orchestration |
| `src/features/organisations` | Permissions, organisation membership, destination bindings and setup reviews |
| `src/features/profiles` | Player nicknames, input sessions and profile reviews |
| `src/features/delivery` | Publication, notifications, broadcasts, pins, roster rendering and delivery recovery |
| `src/db`, `migrations` | PostgreSQL connections, transaction lifecycle, migration runner and immutable SQL migrations |
| `src/ai` | Gemini adapter and the strict provider wire schema |
| `src/config`, `src/types` | Validated runtime configuration and shared actor/source/context contracts |
| `src/utils`, `src/middleware` | Telegram transport helpers, logging, generic input rules and command-input middleware |
| `tests`, `tests/integration` | Isolated unit/contract tests and real PostgreSQL/conversation regressions |

Within a feature, services and pure rules sit beside its `commands` folder. Shared
administration screens live under `administration/menu`; feature-specific menu
operations live with their feature. Import the concrete owner rather than adding
cross-feature barrels. Service constructors take a pool; small singleton modules wire
that pool for handlers. There is no dependency-injection container or workflow registry.

For a typical event change, follow the handler into preparation/preview, then the
confirmation service. Confirmation claims/revisions and all event/delivery-intent writes
stay in one authorised transaction. The delivery worker sends persisted work afterwards.
Attendance locks its event before capacity and ownership decisions, then writes history
and notification intents in the same transaction.

The official grammY runner processes up to 16 updates concurrently. Updates from the
same actor remain ordered before loading sessions, including across chats. Each actor
can have one active and one waiting update; further requests receive a retry notice. At most
four Gemini calls run at once; additional AI requests receive the existing fallback
response. Polling transport failures retry every five seconds, with sanitised failure
and recovery logs; Telegram fatal errors and server rate limits retain their handling.
Shutdown stops polling and drains active handlers before closing PostgreSQL.

Manual deployment requires a successful polling response followed by 20 seconds without
polling failures, container restarts/exits or shutdown. The gate makes at most 60 checks
two seconds apart; the startup log alone does not establish readiness.

Each application file log retains five rotating 5 MiB files, about 50 MiB total
plus in-flight entries. Production container console logs use the local driver with
three 10 MiB files. These limits take effect when the updated configuration is deployed.

## Run the development bot

```bash
cp .env.dev.example .env.dev
```

Edit the ignored `.env.dev`. Use a separate BotFather token, set `DEV_BOT_ID` to the
numeric prefix of that token, and set `ADMIN_ID` to your own Telegram user ID. Use only
approved development chats and databases. Imports never load `.env`; launchers load
`.env.dev` explicitly and enforce development bot/host checks.

### Local PostgreSQL through Docker

Keep `PGHOST` and `DEV_DATABASE_HOST` as `postgres` in `.env.dev`:

```bash
make dev-migrate
make dev
make dev-logs
```

The development database uses PostgreSQL 17 and the `my_pgdata_dev_v2` volume. The old
PostgreSQL 13 volume remains separate; never mount it into PostgreSQL 17 or 18. The bot
uses Telegram polling and has no HTTP listener or application port to expose.

### Run Node on the host

For an existing local development database, set both host fields to `localhost`.
For a Neon development branch, use its direct `DATABASE_URL` and set
`DEV_DATABASE_HOST` to that URL's exact hostname. Remove conflicting `PG*` entries
as shown in the example file. Then:

```bash
yarn db:migrate
yarn dev
# Alternative without the watcher:
yarn build
yarn startDev
```

`DATABASE_URL` takes precedence over legacy PostgreSQL fields. Remote connections
require certificate-verified TLS; local/Docker connections default to no TLS.
Configuration failures stop startup without printing credentials. Host/bot-ID checks
catch mix-ups, but you must still confirm that the resources belong to development.

AI is optional: set `GEMINI_API_KEY` in `.env.dev` and optionally `GEMINI_MODEL` to a
supported model from `src/config/config.ts`. Use a development project with billing
disabled. Removing the key disables AI; menus and commands remain available. Provider
failures do not trigger automatic model switching or quota retries.

## Development workflow

1. Read the current numbered requirement and acceptance checks in the plan/checklist.
2. Add regression scenarios for the behaviour being changed. Use real PostgreSQL for
   constraints, locks, transactions and isolation; use synthetic Telegram/AI responses.
3. Make one bounded change. Keep authorisation, lock ordering and state ownership visible.
4. Run the relevant suites, then the checks below. Inspect the diff and record what passed.
5. Commit on `codex/v2`. Do not push, deploy or start the next numbered step without its
   authorisation; an explicit multi-step request can authorise continuing sequentially.

```bash
yarn lint:fix
yarn lint
yarn test
yarn test:types
yarn build
# Required when database operations or their callers change:
yarn test:integration
TEST_PG_VERSION=18 yarn test:integration
```

Run a focused suite with `yarn test --runTestsByPath tests/NAME.test.ts`, or
`yarn test:integration --runTestsByPath tests/integration/NAME.test.ts`.
Tests exercise varied input boundaries, independently modelled attendance sequences,
concurrent/replayed updates, complete bot conversations, exact previews and failure
recovery. Automated checks provide regression evidence; the checklist retains explicit
live Telegram acceptance gates.

Prettier handles layout; ESLint enforces braces and spacing around functions, blocks and
returns. Keep meaningful validation, preparation, database operations and results visibly
separate. Avoid formatting unrelated files during a feature change.

## Database changes

Startup verifies migration history and refuses missing, pending or edited migrations.
It never alters the schema. `yarn db:migrate` loads `.env.dev` and requires no Telegram
token. Production migration requires an explicit `--production` flag and separate
release authorisation.

Add increasing `NNN_description.sql` files under `migrations`; never edit an applied
migration. The runner checks SHA-256 hashes and applies the pending batch atomically.
Use transactional SQL without explicit `BEGIN`/`COMMIT` or concurrent index creation.
There are no automatic down migrations; use a reviewed corrective migration.

The integration suite also tests migrations and synthetic backup/restore. Use PostgreSQL
`pg_dump`/`pg_restore` for an explicitly authorised backup or restore, and consult the
checklist before changing any persistent database.

## Using the development bot

App admins can create organisations and choose their first admin. Organisation admins
manage only their own clubs. Selection is navigation state, not permission; every
operation rechecks the actor, organisation and source.

Start privately with `/start` or `/menu`. Players see their profile; admins see organisation
selection, Events, Venues and Settings. Menus reuse a persisted panel. Admin forms survive
restart, expire after one hour and support Back/Cancel. Group administration uses an
explicitly bound `admin` chat/topic and actor-owned prompts.

### Organisation setup

In a private chat:

```text
/org_create ADMIN_USER_ID Club name
/orgs
/org_admins ORG_ID
/org_admin_add ORG_ID USER_ID
/org_admin_remove ORG_ID USER_ID
/destinations ORG_ID
```

Inside the intended development chat/topic:

```text
/destination_bind ORG_ID public registrations Players
/destination_bind ORG_ID public announcements News
/destination_bind ORG_ID private admin,notifications Admin room
```

Bindings verify both human and bot permissions. Topic privacy does not differ from its
group's privacy. Routing matches the exact chat/topic without a whole-group fallback.
Notification destinations must meet their private/public purpose rules.

### Events and attendance

Use the menu for reviewed venue/default/event changes, or the JSON commands
`/event_defaults`, `/venue_save`, `/event_preview` and `/event_edit`.
`/event_settings` shows current defaults/venues. Event snapshots preserve their reviewed
schedule, venue and financial values. One-off AI locations do not create saved venues.

Players use signup/guest/cancel buttons. Accounts and guests count toward capacity;
removing a host removes their guests. Admins can reply to a registration post with
`/addPlayer NAME`, `/removePlayer NAME`, `/updateMax NUMBER`, `/updateDescription TEXT`
or `/event_id`. Description updates are immediate legacy operations; reviewed structured
edits use the menu or `/event_edit`.

Use `/attendance_history EVENT_ID` or `/cancellations EVENT_ID` from an authorised private
source. `/profile` and `/nickname` manage the player's name without an AI key.

### Delivery and AI

`/publication_status EVENT_ID` shows saved delivery outcomes. `/publish_event EVENT_ID`
retries only eligible unsent publications. Uncertain sends remain blocked from repetition.
Deleting a registration post never recreates it or removes attendance/history.

`/notifications org` or `/notifications EVENT_ID` and `/pins org` or `/pins EVENT_ID`
manage preferences. Pinning is opt-in. Disabling it cancels pending work and does not
unpin existing posts. Legacy `/notifyAll TEXT` sends immediately when replying to a
registration post; reviewed AI broadcasts retain their own confirmation/replay policy.

With AI enabled, select the organisation privately and describe a request. In an approved
admin topic, mention the bot. Reply to its current question to clarify; confirm a reviewed
mutation by replying `да`/`нет` or using its buttons. Relative scheduling uses the original
request clock in Toronto. A model interpretation cannot bypass permissions, capacity,
source ownership or required review, and cannot invent payment/address/template values.

## Release boundaries

Do not run production Makefile targets or merge/push v2 into `main` during development.
George chose a fresh production start: legacy data import/rehearsal is skipped, and the
old deployment/data stay intact until a separately authorised cutover. Preserve legacy
callback compatibility, but old signup posts are not managed by an empty v2 database.

Fresh production provisioning, migrations, token cutover and rollback/reconciliation are
release tasks in the plan. Never run old and new consumers with the same Telegram token.
Live missing-message, permissions, menu/history and pin/restart acceptance gates remain
explicit in the checklist; a green automated suite does not mark those gates complete.

The checked-in production Compose file runs only the app, using a direct Neon
`DATABASE_URL` and `GEMINI_API_KEY`. Before a separately authorised release, provision
the dedicated Neon database and an ignored `.env.prod` on the DigitalOcean host with
`BOT_TOKEN`, `ADMIN_ID`, `DATABASE_URL` and `GEMINI_API_KEY`. Confirm the URL belongs to
the intended production branch, and that Docker Compose v2 is installed on the host.
`GEMINI_MODEL`, `DB_STATEMENT_TIMEOUT_MS` and `DB_LOCK_TIMEOUT_MS` are optional.
Configure the GitHub `production` environment with
required reviewers and trusted `DO_KNOWN_HOSTS`, `DO_SERVER_IP` and `DO_SSH_KEY` secrets.

After reviewing the target and backup, an authorised operator can run these commands
on the host:

```bash
docker compose --env-file .env.prod build app
docker compose --env-file .env.prod run --rm --no-deps app node build/db/migrate.js --production
```

The manual deployment workflow then checks the migration
history, database connectivity and active timeouts before replacing the bot container.
It never applies migrations. Confirm the old consumer is stopped before v2 starts with
the production Telegram token; complete the live acceptance and rollback checks in the
implementation checklist before cutover.

## License

ISC. Author: George Vesper.
