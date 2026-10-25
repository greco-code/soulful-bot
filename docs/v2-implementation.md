# Soulful Bot v2 implementation checklist

Requirements: [v2-plan.md](v2-plan.md). This file tracks execution, not a second specification.

## How to work

Implement one numbered step per run. At the start, state its scope and checks. Complete the step, inspect the diff for unnecessary complexity, record verification here, and stop. Keep later steps brief; refine the active step using the repo facts before coding. Fix a failed prerequisite before advancing.

Use one focused commit per completed, verified step. Do not automatically push or deploy. External credentials can block live checks without blocking unrelated local work; clearly distinguish implemented from verified live.

## Staged release (2026-10-24)

- [x] S1: Prepare private environment files, isolated release targets and repeatable
  club setup; test locally and stop for database URLs.
- [x] S2: George creates empty Neon production/testing branches and fills URLs.
- [x] S3: Migrate/seed both, implement menu/AI default venue, deploy staging and
  stop for destination confirmation and testing.
- [ ] S4: Finish live acceptance and production presets, verify and stop ready to switch.
- [ ] S5: After the October 25 event and explicit instruction, switch consumers.

S3 is complete; stopped for George to confirm destinations and test in S4. Production activation
remains S5. S1 acceptance/evidence below is historical.
Acceptance: staging cannot operate on the production container; setup is atomic,
concurrent/repeated runs do not duplicate data, reruns preserve later edits, and
unrecognised populated databases are refused. Env files are ignored, mode 600,
with only DATABASE_URL unset. Default-venue runtime behaviour is S3.

S1 verified: .env.staging/.env.prod were created locally with mode 600, ignored by
Git, and distinct test/real bot identities. The real token was retrieved through the
existing SSH connection without printing it. Both configurations validate with a
synthetic URL; only DATABASE_URL remains blank. No live database was connected or
migrated, and no bot was restarted, deployed, stopped or messaged.

Release targets now isolate project/container/env-file/lock selection. Offline setup
uses a single transaction and explicit flag, refuses unrecognised populated databases,
serialises concurrent calls and preserves later edits on rerun. Migration 017 adds an
organisation-scoped default-venue reference; selection in menu/AI creation remains S3.
The operator guide is now the short approved five-stage sequence with explicit stops.

483 unit tests passed. 167 integration tests and one snapshot passed on each PostgreSQL
17 and 18, including initial presets, concurrency/replay, edit preservation, populated
DB refusal, atomic rollback and cross-organisation default-venue rejection. The new
release tests and setup tests failed before implementation and passed afterwards.
One existing future-migration fixture needed renumbering from 017 to 018; both full
integration suites passed after correction. Production image smoke passed on both
versions with no external network, including setup flag refusal and successful replay.
Lint:fix, lint, types, build, shell/YAML/Compose identity and diff/link checks passed.
Independent read-only review found no actionable issues. No new dependencies.

S2 verified on 2026-10-25: both URLs are direct, distinct Neon endpoints, both
databases were empty and both report PostgreSQL 18.6 (supported and covered by tests).
George authorised continuing. No push or production switch in S1.

S3 in progress: implement new-event default-venue behaviour, verify, seed both databases
and deploy only staging. Read-only checks recovered the existing development chat/topic
bindings and verified the test bot permissions. Neon ignored the top-level statement
timeout; a read-only probe confirmed both limits are honoured through connection options.

S3 local verification: 483 unit tests, 174 integration tests and one snapshot on
both PostgreSQL 17/18, lint:fix/lint/types/build/diff checks, and amd64 production-image
smoke checks on both versions passed. New regression tests first failed for service,
menu and AI defaults and for proxy-forwarded timeouts, then passed. Review identified
snapshot-null legacy edits incorrectly taking the default; its regression failed,
then passed after restricting fallback to creation. Reviewer rechecked with no issues.

Both live Neon branches were explicitly migrated and seeded after empty-database
verification; readiness confirms 60000ms statement/30000ms lock timeouts. Both have
one club, four approved admins and two venues with High Park selected. Staging has
three recovered test destinations, verified through read-only Telegram permission
checks. Production has zero events, publications and destination bindings. No local
or remote previous test-token consumer was found; unrelated helper processes were
left alone. The legacy bot remains running with restart count zero.

S3 completed on 2026-10-25. Deployed revision
`670d1bd1eb4d2c9c0ca2b66080f48940e8569047` to `soulful-bot-v2-staging` on the
existing DigitalOcean server. Exact tested amd64 image:
`sha256:4d64072f1c6909c3626c22bb4414ab9996c141d3667c54c71b85499869679bad`.
Built locally to avoid memory pressure on the 1 GiB server. Successful Telegram
polling plus 20 seconds of stability passed; staging and legacy both report zero
restarts. Production bot is not running. Live readback confirms the four admins,
both venues, High Park default, three staging destinations and zero staging events
or publications. Staging uses about 58 MiB; legacy remains running untouched.

The first remote check exposed Compose consuming subsequent SSH commands; no
activation occurred in that attempt. Disabled interactive stdin for one-off release
commands. Regression failed before the fix and passed afterwards; all 484 unit
tests, lint:fix/lint/types, shell syntax and diff checks passed. Independent review
found no remaining issues. Application image bytes are unchanged by this script fix.

Stop: George opens https://t.me/soulfulTestBot and confirms recovered test destinations:
`bot topics` Players (topic 3), Announcements (topic 2), and `bot admin` for admin and
notifications. Real registration/announcement/admin group/topic mappings could not
be recovered and must be supplied before production binding. Live user acceptance
is pending. No Telegram messages were manually sent or deleted; no main push or
production activation occurred.


## Deployment preparation (2026-10-18) — complete locally

Scope: local preparation for step 11; actual production setup and step 12 remain gated.
Plan (requirements in v2-plan.md):

- [x] P1: Add release-script regression scenarios for preparation without startup,
  missing acknowledgements, database failure before replacement, and activation failure.
- [x] P2: Add production/development Docker targets, isolated Compose configuration,
  production template and release script; connect the manual workflow to that script.
- [x] P3: Verify real image contents/non-root runtime, migration refusal/replay/readiness
  against disposable PostgreSQL, full tests, lint, types, build and diff.
- [x] P4: Finish the operator guide with exact setup/cutover/recovery commands and
  external prerequisites, review the change, record evidence and commit on codex/v2.

Use the existing checklist as the execution record; no additional planning system.
The app remains a single polling consumer. No provider migration or new dependencies.

Verification: 480 unit tests, types, build, lint:fix, lint, shell syntax, YAML parsing,
resolved production Compose checks and diff checks passed. All 162 integration tests
and the preview snapshot passed on each of PostgreSQL 17 and 18. The real production
image passed no-external-network smoke checks on both versions: non-root runtime,
no source/secrets/compiler/watcher in the image, writable logs, missing-schema refusal,
explicit migration flag, successful migration/replay and read-only readiness. The actual
release build ran with synthetic configuration without starting the bot; the separate
development image retained its compiler/watcher. No application runtime behaviour changed.

The initial nine release tests failed before the script existed and passed afterwards.
Independent review found config-dependent emergency stop/diagnostics; three further
regressions failed before the fix and passed afterwards, including missing/invalid env.
The reviewer rechecked the fix and reported no remaining actionable findings.

GitHub readback confirmed a new `production` environment with `greco-code` as required
reviewer and a main-only deployment branch policy. The existing `soulful-bot` environment
and repository secrets were preserved. No workflow dispatch, push, Telegram/AI call,
production database action, legacy resource deletion or live bot activation occurred.
The old server-IP/SSH-key secret names exist, but their values and host access are not
verified. `DO_KNOWN_HOSTS`, fresh production Neon/secrets, host setup, live acceptance
and cutover remain external prerequisites; see [deployment.md](deployment.md).

Step 11 is not marked complete: local preparation is verified, not live provisioning.
Step 12 remains pending because activation can send messages. The requested plan is in
v2-plan.md and this checklist; no plan-card tool is available in this session.

## Operational reliability fixes (2026-10-18)

- [x] O1: Bounded polling retry delay and sanitised failure/recovery logging.
- [x] O2: Successful polling and stable observation before deployment readiness.
- [x] O3: Bounded application file-log rotation and retention.

Acceptance and limits are defined in v2-plan.md. Verify and commit each finding
separately. Live acceptance and fresh-production steps 11–12 remain separate.

O1 verified: the actual runner retries transport failures at a fixed five-second
interval. Its fatal-error, server rate-limit and shutdown handling remain in place.
Polling failures and recovery use the existing sanitised logger; the runner's raw
console-error output stays disabled. Regression cases failed against the original
implementation, then passed for 1/16/40 consecutive failures, fatal 401/409 and clean
shutdown. All 458 unit tests, lint:fix, lint, types, build and diff checks passed.
No live Telegram, provider, database or deployment was contacted.

O2 verified: readiness is logged only after a successful, non-aborted getUpdates
response. The actual workflow delegates to a shell gate requiring 20 seconds of
stable observations and rejects exits, restarts, polling failures, fatal startup
failure or planned shutdown; startup logging alone cannot pass. The gate stops after
60 checks spaced two seconds apart. Eight workflow regression cases failed against
the original gate and passed after the fix using fake Docker/time; polling tests
also verify delayed response readiness and clean-abort suppression. All 467 unit
tests, lint:fix, lint, types, build, workflow YAML, shell syntax and diff checks
passed. No real SSH, deployment, Telegram, AI or production database was used.

O3 verified: each existing file transport retains five rotating 5 MiB files;
console output and sanitisation remain intact. A real Winston regression test
failed on the original unbounded configuration, then verified rollover, retained
file counts, recent entries and deletion of older entries in temporary files.
The resolved production Compose configuration uses the local logging driver with
three 10 MiB console-log files. All 468 unit tests, lint:fix, lint, types, build,
Compose configuration, shell syntax and diff checks passed. The final combined
changes also passed all 162 integration tests and the preview snapshot on each
of PostgreSQL 17 and 18 using disposable databases.

A fresh independent reviewer found no actionable correctness or regression issues
across O1–O3 and passed all 20 focused tests. No live deployment, Telegram or AI
service was used. Live acceptance and production steps 11–12 remain outstanding.

## Code-review fixes (2026-10-17)

George authorised all four fixes, with a separate verified commit for each.

- [x] F1: Bounded concurrent polling, actor ordering and AI admission limits.
- [x] F2: Remove repeated roster member lookups from the attendance lock.
- [x] F3: Preserve current custom descriptions during structured edits.
- [x] F4: Verify container restart supervision without changing live infrastructure.

F1 acceptance: a stalled handler leaves another user's update runnable; updates from
the same actor retain their order; a burst admits one active and one waiting update
per actor and explicitly rejects excess requests; at most 16 handlers and four provider requests run
at once; failures release capacity; shutdown drains handlers before database closure.
Use the official pinned grammY runner rather than a custom polling scheduler. Provider
saturation uses the existing commands/buttons fallback, with no message/button cooldown.

F1 verified: 451 unit tests, type checks, build, lint, and 159 integration tests
on each of PostgreSQL 17 and 18 passed. No live Telegram or AI calls were made.

F2 verified: roster refresh reads observed usernames with attendees in one query;
no per-attendee Telegram member calls occur under the event lock. Escaped names,
guests, totals, edit ordering, missing-message handling and retries remain covered.
451 unit tests, type checks, build, lint, and 159 integration tests on each of
PostgreSQL 17 and 18 passed.

F3 verified: a structured edit now uses the current saved registration text after
a legacy description update, including when the old snapshot contains a different
custom text. Existing generated-text drafts still re-render on edits. 451 unit
tests, type checks, build, lint, and 160 integration tests on each of PostgreSQL
17 and 18 passed.

F4 acceptance: the checked-in app service restarts after process failure and
allows active handlers time to drain on planned stops. Verify the resolved
Compose configuration with synthetic environment values and an isolated
container that fails, restarts, and stays stopped after an intentional stop.

F4 verified: resolved Compose config has `restart: unless-stopped` and a two-minute
stop grace period for the app. A no-network disposable container restarted once
after process failure and remained stopped after an intentional stop. Lint and
diff checks passed. No live deployment, bot, Telegram or database was used.

## Review follow-ups (2026-10-17)

- [x] C1: Recheck `/updateDescription` permissions and post scope in its write transaction.
- [x] C2: Keep all saved participant mentions in legacy `/notifyAll` when Telegram lookups fail.
- [x] C3: Bound database statement and lock waits with configuration and recovery checks.
- [x] C4: Bring v2 deployment configuration and release gates in line with fresh Neon setup.

C1 verified: an end-to-end command paused after middleware approval cannot write or
refresh the roster after admin revocation; an authorised write and source isolation
still pass. 451 unit tests, type checks, build, lint, and 161 integration tests on
each of PostgreSQL 17 and 18 passed. No live service was contacted.

C2 verified: legacy `/notifyAll` renders every registered account from saved IDs
and names, excluding guests, with no Telegram member lookups. Unicode mention
offsets, empty rosters, send failures and repeated commands remain covered. 451
unit tests, type checks, build, lint, and 161 integration tests on each of
PostgreSQL 17 and 18 passed.

C3 verified: application defaults bound statements to 60 seconds and lock waits
to 30 seconds, with validated overrides; the lock limit stays above the 15-second
roster edit timeout. Disposable PostgreSQL confirmed both settings, timeout errors,
transaction rollback and connection reuse. 452 unit tests, type checks, build,
lint, and 162 integration tests on each of PostgreSQL 17 and 18 passed. The
actual production endpoint settings remain a release check.

C4 verified locally: production Compose takes Neon and Gemini configuration without
starting a local PostgreSQL service. The manual deployment workflow checks current
migrations, connectivity and active timeouts before replacing the app, then checks
polling startup. Production migration requires an explicit flag and never runs in the
workflow. A disposable database confirmed refusal before migration and readiness
afterwards. 452 unit tests, type checks, build, lint, and 162 integration tests on
each of PostgreSQL 17 and 18 passed; synthetic Compose configuration and workflow
syntax passed. Production Neon provisioning, environment approval, migration,
Telegram acceptance and cutover remain unverified release tasks in steps 11–12.

## Maintainability refactor progress

Requirements: the approved maintainability refactor in [v2-plan.md](v2-plan.md).
Implement and verify one numbered step, commit it, then continue to the next. This
sequence is separate from the completed product milestones and pending production gates.

- [x] R1: Complete real-service bot-conversation tests.
- [x] R2: Varied inputs, generated operation sequences and mutation checks.
- [x] R3: Confirmed defect fixes and stronger test gate; required before R4.
- [x] R4: Remove runtime barrel cycles.
- [x] R5: Give shared contracts and validation explicit owners.
- [x] R6: Consolidate transaction lifecycle boilerplate.
- [x] R7: Separate draft preparation and rendering.
- [x] R8: Separate draft confirmation branches within existing transactions.
- [x] R9: Separate conversational orchestration and typed internal dispatch.
- [x] R10: Separate navigation from feature menu operations.
- [x] R11: Characterise and consolidate equivalent legacy command operations.
- [x] R12: Feature organisation, unused dependency removal and onboarding.
- [x] R13: Independent final architecture/code review and verification.

R1 acceptance scenarios: preview causes no event or publication; reply confirmation
publishes exactly the reviewed snapshot to registration then announcement topics;
replayed confirmation causes no duplicate event/send; signup, guest addition and host
cancellation persist history and update the roster; private and admin-topic form input
precedes AI; foreign/stale/revoked confirmations cannot write or publish. Only Telegram,
Gemini, logging and disposable database bootstrap are substituted, not business services.
Baseline reviewed: 393 unit tests and 139 integration tests on each PostgreSQL 17/18.
The known lost referenceTime remains R3, not a structural change in R1.

R1 verified: five complete-conversation scenarios exercise real routing and services,
including intermediate attendee/guest state, retained cancellation history, exact
reviewed publication bodies/topics, replay protection, private/group form precedence
and foreign/stale/revoked confirmation rejection. Corrected synthetic mention entities
and preserved topic metadata when editing synthetic messages; no application changes.
393 unit tests and 144 integration tests on each PostgreSQL 17/18 passed; lint:fix,
lint, type checks, build and diff checks passed. No live provider/Telegram/database calls.

R2 verified: six deterministic seeds exercise 360 attendance operations against an
independent roster/history model, including old-update replays through fresh service
instances and rejected organisation/topic scopes. Every operation checks roster contents,
capacity, account uniqueness, guest ownership, history and operation count. Added malformed
and forged callbacks through real bot routing; Unicode/length/control limits, monetary and
capacity limits, all 366 leap-year dates, five years of DST boundaries and all mixed AI
patch pairs (including clarification). The disposable runner now forwards Jest arguments
for focused checks. In an isolated temporary copy, disabling capacity failed 5/6 sequence
tests, disabling replay failed 6/6, and allowing mixed patches failed 8/19 boundary tests;
all mutations were restored. 412 unit and 151 integration tests on each PostgreSQL 17/18
passed; lint:fix, lint, types, build and diff checks passed. One concurrent unit runner
exited with SIGSEGV; a complete isolated rerun passed. No application behaviour changed.

R3 verified: both real-service regressions failed before the fix because referenceTime
was absent. The session mutation now retains that field while still removing stale AI
message IDs. A full conversation at 11:00 Toronto, bot reload and venue clarification
at 11:12 produces a reviewed and published 12:00–15:00 event, not 12:12–15:12.
Service reload/navigation tests also prove the original clock survives while delayed
old-message writes stay rejected. The application change is one field preservation;
no structural refactor. 412 unit tests and 152 integration tests on each PostgreSQL
17/18 passed; lint:fix, lint, types, build and diff checks passed. R1–R3 test gate is
closed locally; live provider interpretation and existing release gates remain separate.

R4 verified: a transpiled-import regression first reported the five db/utils/updateList
cycles, then passed after seven imports were changed to direct logger/database modules.
The regression ignores erased type-only imports. No function bodies changed. Existing
startup configuration, event lookup, real bot conversations and roster delivery remain
covered. 413 unit tests and 152 integration tests on each PostgreSQL 17/18 passed;
lint:fix, lint, types, build and diff checks passed.

R5 verified: shared DraftActor/EventScope contracts now live in types/scope, while
DraftInputError and object/key/text/integer/Telegram-ID validation live in utils/input.
Consumers migrated before obsolete exports were removed; event/venue/snapshot rules
remain in their event module. Function bodies and names were moved unchanged; a
TypeScript declaration comparison found no other body/declaration changes across the
44 modified application files. Added characterisation of exact error text, trimming,
UTF-16 text limits and distinct setting/ID bounds, passing before and after extraction.
416 unit tests and 152 integration tests on each PostgreSQL 17/18 passed; lint:fix,
lint, types, build, runtime-cycle and diff checks passed.

R6 verified: db/transaction owns connection/begin/commit/rollback/release for eight
equivalent service wrappers. Bare wrappers were removed; actor/source authorisation,
organisation/destination/event lock ordering and operation queries remain in the services.
Specialised early-commit/network delivery transactions stay explicit. New real-PostgreSQL
tests verify complete commit/result return, atomic rollback on SQL/application failures,
original error propagation and reuse of the sole connection. 416 unit tests and 155
integration tests on each PostgreSQL 17/18 passed, including concurrency, revocation,
history rollback, delivery recovery and complete conversations; lint:fix, lint, types,
build, runtime-cycle and diff checks passed.

R7 verified: captured exact defaults/venue/event/edit preview copy from the pre-refactor
service, then extracted draft contracts, configuration/event preparation and pure preview
rendering. Event preparation has explicit venue, snapshot/schedule and destination-policy
phases; it uses the caller's transaction client and never connects/commits independently.
The authorised service chooses preparation and persists its result. All 21 SQL literals
are unchanged across the extraction; expected revision checks and query ordering remain.
416 unit tests and 156 integration tests on each PostgreSQL 17/18 passed, including the
unchanged preview snapshot, old snapshot versions, one-off venues, schedule/capacity
validation, stale/foreign confirmations and full conversations. Lint:fix, lint, types,
build, unused declarations, runtime-cycle and diff checks passed.

R8 verified: settings/venue persistence, destination revalidation, event edit and event
creation/publication intent writes are explicit operations in eventConfirmation. The
service retains actor-bound draft locking, confirmed replay, expiry/settings revision
checks, confirmation consumption and post-commit delivery wake. Operation helpers use
the same authorised transaction client and do not connect/commit or send independently.
All 17 SQL literals across the extraction are unchanged. 416 unit tests and 156 integration
tests on each PostgreSQL 17/18 passed, including the exact-copy snapshot, concurrent
confirmation, revocation, rollback, capacity, publication ordering/recovery and complete
conversations; lint:fix, lint, types, build, unused declarations, runtime-cycle and diff
checks passed.

R9 verified: aiEvents now owns permission/request transport flow; aiConversation owns
reply confirmation, continuation clocks and review screens; aiContext assembles authorised
local data and minimal provider choices; aiAdminActions dispatches interpreted operations.
An exhaustive internal action-family union is added after wire validation, preserving
every original intent field and all existing clarification routing. Gemini adapter,
strict schema, prompts and model configuration are unchanged. Real conversation tests
verify financial/address/identity data stays out of provider choices and quota failure
leaves menu buttons and legacy publication working; the legacy result notice remains
separate from its one persisted registration intent. 418 unit tests and 157 integration
tests on each PostgreSQL 17/18 passed, including delayed clarification/reload, source
isolation, stale/revoked replies and the exact-copy snapshot; lint:fix, lint, types,
build, unused declarations, runtime-cycle and diff checks passed.

R10 verified: menu actions retain session selection, Back/Cancel, form navigation and
confirmation routing. Event, organisation and delivery menu modules own their specific
operations, form choices, previews and confirmation mutations; shared form rendering and
input prompting remain together. The broad conditional dispatch is replaced with direct
switch routing, without a handler registry or workflow framework. All 56 business-service
call expressions retain their arguments. New characterization tests preserve consumption
before a potentially access-revoking setup mutation, and retention after failed delivery
confirmation; removing setup consumption failed two tests before extraction. 420 unit
tests and 157 integration tests on each PostgreSQL 17/18 passed, including complete menu
conversations, panel reuse, delayed responses, expiry, actor/chat/topic isolation and the
exact-copy preview snapshot; lint:fix, lint, types, build, unused declarations, runtime-cycle
and diff checks passed. Feature directory colocation remains R12.

R11 verified: legacy attendee notifications and reviewed broadcasts share plain-text
mention rendering with UTF-16 offsets; current Telegram member lookup/skip behaviour,
stored broadcast recipients, trimming, input limits, confirmation and retry policies
stay with their respective callers. Legacy description and notification commands share
command deletion without widening catches or changing reply/cleanup order. Description
updates retain their existing shared input validation and scoped persistence: immediate
description/revision/roster updates are deliberately separate from reviewed snapshot and
pending-publication edits. 26 added unit characterizations cover parsing, Unicode, limits,
lookup/send failures and cleanup retries; the mention-offset mutation failed its Unicode
test. Broadcast contracts also passed against the original implementation. Two new real
conversation scenarios verify immediate scoped description persistence with unchanged
snapshots/announcements, and guest exclusion/repeated immediate notifications without
broadcast intents. 446 unit tests and 159 integration tests on each PostgreSQL 17/18
passed; lint:fix, lint, types, build, unused declarations, runtime-cycle and diff checks
passed. No SQL, migrations, confirmation requirements or delivery retries changed.

R12 verified: 88 modules now live with events, attendance, administration, organisations,
profiles or delivery. Startup/ordered routing, PostgreSQL infrastructure, shared transport
helpers and Gemini/wire-schema code remain outside features. Consumer imports and mocks
were migrated before temporary bridges and obsolete cross-feature barrels were removed;
compiled legacy paths were cleared before rebuilding. Delivery preference instances now
belong to delivery rather than menu context. AST comparison verified all 197 moved
top-level functions/classes/arrow functions retain their bodies, including registration
order and guards. Final regressions caught an accidental guard removal during import
cleanup (unit and real-conversation failures); original registrations were restored and
every suite rerun green. Unused Express, dotenv, dotenv-cli and HTTP port exposure were
removed; retained dependency versions are unchanged. README onboarding now describes
the actual code map, development commands, test workflow and release boundaries, with
verified local links. 446 unit tests and 159 integration tests on each PostgreSQL 17/18
passed; lint:fix, lint, types, build, unused declarations, runtime-cycle and diff checks
passed. Frozen-lockfile Docker build and network-disabled Linux Node 24.21.0 package
smoke checks passed: all six features/16 migrations are present, obsolete outputs/unused
packages and secret environment files are absent. Development Compose validates with
placeholder configuration. No schema, provider contract or live resource was changed;
no deployment ran. Final independent review is recorded below.

R13 verified: a fresh independent reviewer assessed the entire bb7ff909..8fb31cd
refactor against all 13 approved requirements, the original structural findings and
final code. No material findings, introduced regressions or material coverage gaps
were identified. The review confirmed clearer feature ownership, bounded shared menu
composition, transaction-scoped preparation/confirmation, unchanged provider contracts
and deliberate preservation of legacy/delivery policies. It inspected the complete
renamed diff, tests, onboarding and dependency changes; independent AST comparisons
found 234 original named function/method bodies unchanged and retained original UI/SQL
literals. The reviewer independently passed all 446 unit tests, 159 integration tests
plus the exact preview snapshot on both PostgreSQL 17/18, lint, types, unused declarations,
runtime-cycle and diff checks, with an unchanged clean worktree. Docker build/package
receipts were inspected rather than rerun by the reviewer; R12 records the completed
Linux Node 24 packaging checks. Historical mutation receipts were inspected rather than
repeated. All 13 refactor steps are complete locally. Live Telegram permissions,
missing-message/visual acceptance, pin/restart checks and real Gemini interpretation
retain their existing separate acceptance gates; this review does not close them.

## Current state

- Development branch: `codex/v2`.
- Setup complete: project instructions and implementation checklist created; Karpathy Guidelines installed globally in Codex.
- Step 1 complete: 40 regression tests in five suites; application code and production deployment unchanged.
- Step 2 complete: Node 24 runtime, explicit development settings, startup validation, and verified TLS configuration; 79 tests in seven suites.
- Step 3 complete: explicit transactional migrations and disposable PostgreSQL 17 integration tests; backup/restore verified with synthetic data.
- Step 4 complete: organisation roles, chat/topic configuration commands, scoped event access, and cross-organisation integration coverage.
- Step 5 complete: transactional attendance, replay protection, capacity enforcement, retained history, and private cancellation queries.
- Step 6 complete: saved venues/defaults, reviewed settings changes, structured event snapshots, and scoped draft confirmation.
- Step 7 complete: transactional publication records, immediate signup/announcement sends, safe retries, and graceful manual-deletion handling.
- Step 8 complete: organisation/event notification preferences, atomic threshold alerts, startup/wakeup delivery recovery, and serialised persistent roster refreshes.
- Development checkpoint: George confirmed bindings, publication, attendance/capacity/guests, alerts/toggles, restart, duplicate prevention and retained history. Live missing-message edits and explicit non-admin checks remain pending.
- Checkpoint 8.1 complete: English sanitised diagnostics, central update error handling, application cooldown removal and focused schema assessment; PostgreSQL 17/18 regressions verified.
- Checkpoint 8.2 complete: scoped event browsing/cards, persistent reply lookup, grouped history, readable destination names and additive migration 007; PostgreSQL 17/18 regressions verified and development bot restarted.
- Checkpoint 8.3 complete: private organisation selection, persisted button menus/forms, reviewed creation and full structured edits, notification controls and scoped admin selection; PostgreSQL 17/18 regressions verified and development updated.
- Menu follow-up complete: navigation reuses messages, persists the private panel and refreshes event-card mappings.
- Checkpoint 8.4 implemented and locally verified: opt-in signup/announcement pins, durable recovery and separate status. Interactive live acceptance remains pending before AI.
- Checkpoint 8.5 complete: deterministic readable messages, neutral default copy and labelled previews; legacy reviewed drafts/custom text preserved.
- Checkpoint 8.6 complete: day-month dates resolve to persisted ISO dates, forms display effective venue hours and schedule validation protects preview/confirmation.
- Checkpoint 8.7 complete: contextual Back, retained forms/list position, fresh panels below typed replies and retired-card protection; PostgreSQL 17/18 regressions verified and development updated.
- Checkpoint 8.8 complete: versioned club-style messages, organisation-wide shared defaults, venue hours only and persistent advanced settings; approved development configuration applied without changing existing events/announcements.
- Checkpoint 8.9 complete: simplified Home/Settings hierarchy, short publication buttons, spaced event/history/alert text, attendance direction markers, field-specific hints and a persistent private Menu shortcut that preserves forms. Development visual acceptance remains manual.
- Checkpoint 8.10 complete: shared administration menus in configured groups/topics, actor/chat/topic session isolation, selective reply-only prompts, fixed group organisation and preserved private history boundaries; interactive development acceptance remains manual.
- Checkpoint 8.11 complete: live visibility checks for private alerts, recoverable menu-error controls, bounded roster presentation, safe rebound-session reset and direct menu-module separation; unused global-admin helpers removed from v2.
- Checkpoint 9.1 complete: optional Gemini integration, strict event intents, authorised creation/editing and persisted reply-bound text confirmation. The initial model returned HTTP 404; the model-access follow-up below resolves it. Interactive Telegram AI acceptance remains manual.
- Checkpoint 9.2 complete: AI venue creation/edits, shared fees/payment/limits/hours/templates and local settings queries use reviewed source-bound drafts. PostgreSQL 17/18 regressions and synthetic provider checks passed.
- Checkpoint 9.3 complete: reviewed AI notification/pin controls, safe publication retries/status and scoped event browsing/search. PostgreSQL 17/18 regressions and synthetic provider checks passed.
- Checkpoint 9.4 complete locally: reviewed organisation-admin/binding controls, private organisation selection/creation and trusted new-chat handoff. Live setup generation is unverified because Gemini returned HTTP 503.
- Step 10 complete locally: authoritative AI attendance totals/roster/history queries. Interactive Telegram acceptance remains required before production; checkpoints 10.1–10.4 are complete locally; next is step 11, fresh production setup.
- Model quota follow-up complete: default/development model switched to pinned 3.5 Flash Lite after the 3.8 Flash daily allowance was exhausted; details below.
- Checkpoint 9.4a complete: complete conversational event requests, one-off locations,
  event-only pricing and local relative scheduling; private pending-task context retained.
  Earlier records and release gates remain intact.
- Production database location, backups, credentials, and chat mappings have not been verified. Development setup is recorded below.

- Checkpoint 9.4b complete: private player profiles and personal game nicknames for future
  registrations; additive migration 013.

- Checkpoint 9.5 complete: reviewed AI self attendance and manual administration, persisted source/actor-bound questions and confirmations; migration 014.

## Checkpoint 10 follow-up — conversational event context — complete

Reuses the current unexpired actor-owned event panel as event context within the same
organisation/chat/topic. Explicit replies override it. Only scoped event references and
labels/times go to AI; previous answers, names and counts stay local. No new table or
conversation transcript. Existing expiry, role checks and organisation switching apply.
Verified: 370 unit tests; 135 integration tests on each PostgreSQL 17/18; lint and types
passed. Regression reproduces “Кто вышел оттуда?”, expired panels and explicit reply
precedence. Synthetic live Gemini selected the contextual event among two choices.

## Checkpoint 9.5 — AI attendance operations — complete

Added typed self-signup/cancellation and guest add/remove for participants in configured
registration chats/topics. Admins can also perform self operations or manually add/remove
an explicit participant name through private/admin sources. Unknown or duplicate names
require clarification; no Telegram identity is invented. One operation per request.
Provider context contains only scoped published event labels/times and the user's request,
not rosters, history, account IDs or financial details. Existing private profile restrictions
remain intact. Routine group chatter is ignored; participants mention/reply to the bot.

Migration 014 persists one 15-minute actor/chat/topic-bound attendance question/review.
Confirmation must reply to that review; yes/no parsing is local and works without AI.
The attendance transaction rechecks the original source/role, event revision, review ownership
and exact selected removal target, then consumes the review atomically with the mutation.
Existing capacity, nickname snapshots, guest ownership, history, minimum alerts, roster
refresh and replay safeguards remain shared with buttons/commands. Menu-form input takes
precedence over older attendance questions. Failed/ambiguous requests cannot mutate data.

Verified: 354 unit tests across 30 suites; 134 integration tests on each PostgreSQL 17 and
18; lint:fix, lint, types, build, unused-code and diff checks passed. Covered participant
scope restrictions, admin routing with one provider call, foreign/stale/expired/replayed
confirmation, revoked roles, changed removal targets, final-place concurrency, nickname
signup, persisted prompts and populated backup/restore with a pending attendance question.
Synthetic live Gemini checks passed for register, unregister, add/remove guest and manual
addition. Those checks did not contact Telegram or change attendance. Applied migration
014 only to Neon development and restarted the dedicated bot; database/polling startup
verified. Interactive Telegram attendance acceptance remains manual. No production changes,
push or deployment. Step 10 and release rehearsal/cutover remain pending.

## Checkpoint 9.4b — Personal game nicknames — complete

Added one optional nickname per Telegram account, shared across clubs. Private `/start`
and `/menu` show non-admins only their profile. `/profile`, `/nickname Vesper`,
`/nickname -` and edit/remove buttons are available to everyone; admins retain their
existing forms/menu and get a My Profile entry. Profile routing precedes AI and cannot
grant organisation access or reveal admin data. Names are trimmed, bounded to 40 Unicode
characters and reject controls/newlines; duplicates are allowed because identity is
the Telegram user ID. Private actor/chat checks protect profile operations.

Migration 013 adds player_profiles and persisted, actor-bound 15-minute input prompts.
Current prompt/expiry checks and atomic consumption reject stale/replayed input.
Nickname selection occurs inside the attendance transaction after replay checks, so
future self-signups use the current nickname while existing roster/history snapshots
remain intact. Clearing restores Telegram-name fallback; guests use their registered
owner's snapshot name. Manual attendance names, capacity and organisation checks remain.

Verified: 345 unit tests; 131 integration tests on each PostgreSQL 17 and 18; lint:fix,
lint, types, build, unused-code and diff checks passed. Covered validation, non-admin
Start through full routing without AI, private ownership, stale inputs, admin form
preservation, signup/guest snapshots, nickname changes/clear, replay and populated
backup/restore including a pending profile prompt. Applied migration 013 only to Neon
development and started the dedicated test bot; database/polling startup verified.
Interactive Telegram profile acceptance remains manual. No provider calls, production
changes, push or deployment. All previous checkpoints and future steps remain intact.

## Checkpoint 9.4a — Complete conversational event requests — complete

Added a bounded event-only patch for explicit location/address, price/currency, relative
start and duration. Supplied one-off locations are reviewed event snapshots, never saved
venues or guessed street addresses. Saved venue references retain their own instructions;
the provider is instructed to match clear transliterations and unique street names.
Required eventPatch in provider JSON prevents silently omitted new details; older local
intents remain compatible. Event pricing leaves organisation defaults intact; free club
posts omit payment instructions while paid copy and older presentations remain unchanged.

Pass the trusted request clock and resolve minutes/durations locally in Toronto, including
midnight and DST validation. Pending private clarifications accept ordinary text while
retaining the request and its original clock; explicit new creation starts a fresh task.
Schedule validation keeps the pending creation rather than losing it or selecting an
unrelated existing event. Group routing and text confirmation stay actor/source/reply-bound.
Malformed interpretations now have a distinct user message from provider outages.

Verified: 331 unit tests; 129 integration tests on each PostgreSQL 17 and 18; lint:fix,
lint, types, build, unused-code and diff checks passed. Covered one-off persistence and
editing, unchanged saved venues/defaults, midnight/DST, pricing, private continuation,
new-task reset and unchanged explicit confirmation guards. Final synthetic live checks
passed for the supplied Russian High Park request, transliterated Stadium Road and a
pending time correction, including free price, 60-minute offset and 180-minute duration.
Earlier live attempts caught omitted event patches and redundant saved-location fields;
schema/local handling were corrected before final acceptance. Development bot restarted;
database and polling startup verified. No production changes, migration, push or deployment.
Actual Telegram acceptance remains manual; model interpretation is not guaranteed.

## Model quota follow-up — 2026-10-11 — complete

Updated the default, allowlist, development override, example and current documentation
to `gemini-3.5-flash-lite`. Existing pinned overrides remain available. Gemini 3 models
use low thinking without deprecated sampling parameters; 2.5 overrides keep their
existing zero-budget/temperature settings. No provider fallback, SDK upgrade, database
change or change to permission/confirmation safeguards. Earlier checkpoint records
and all pending steps remain intact.

Verified: 321 unit tests, lint:fix, lint, types, build and diff checks passed. Regression
tests failed before implementation and now verify the default and Lite request settings.
Six synthetic live development requests checked creation with relative dates/default
hours, pricing/currency, notification scope and English/Russian administrator selection.
Five resolved as expected; the first English admin request omitted its target and would
require clarification through existing local guards. English and Russian follow-ups
resolved the supplied synthetic person. Model interpretation is not guaranteed; manual
Telegram acceptance remains required. No roles, bindings, events or Telegram messages
were changed by these checks. Dedicated development bot restarted; startup verified.

Account dashboard: Flash Lite 15 requests/minute, 500/day, 250K input tokens/minute;
3.8 Flash was exhausted at 20/20 daily requests. Live development checks share quotas;
mocked tests do not. No production changes, billing changes, push or deployment.

## Checkpoint 8.11 — Review fixes and limited cleanup — complete

Private attendance alerts check current Telegram visibility before transitioning to
sending. Public/unknown visibility fails closed without uncertain-send states; failed
intents stay available for explicit retry, and visibility-lookup 429 responses preserve
chat cooldown and scheduled recovery. Recoverable callback errors recheck the claimed
session/current role and render fresh controls; newer/foreign/stale/revoked sessions
are never overwritten. Form values and scoped source checks remain intact.

Roster text preserves event instructions and full totals. Normal presentation stays
unchanged; overflow omits optional usernames and compacts display names safely, retaining
guest nesting. Very large rosters show a truthful remainder count. Stored names and
attendance are never shortened/deleted. Legacy description edits now enforce the same
2500-character limit as structured event creation. Rebinding re-authorises the current
destination and resets only that actor/chat/topic's old form/prompt/panel/list/token;
old callbacks/drafts cannot operate in the new organisation.

Separated the existing administration code into direct context, screen, form and action
modules, retaining the entry handlers and domain services. No framework/dependency or
schema migration. Removed unused global-admin source helpers, exports and their obsolete
unit tests; organisation-role integration coverage and legacy tables/migrations remain.

Verified: 260 unit tests across 21 suites; 118 PostgreSQL integration tests on each of
versions 17 and 18; lint:fix, lint, types, build, unused-import and diff checks passed.
Regressions cover private/public/unknown visibility and safe retry/rate limits, usable
correction controls without revoked/newer-panel takeover, long rosters with retained
names/instructions/totals, description limits, scoped rebinding and old-token rejection.
Dedicated development bot restarted and database/polling startup verified. No production
changes, push or deployment. Remaining interactive 8.4 checks still precede AI step 9;
previous checkpoints and steps 9–12 remain intact.

## Checkpoint 8.10 — Administration in configured groups/topics — complete

Follow-up 2026-10-11: corrected ordinary-supergroup reply routing. An incidental
reply-thread ID previously became a destination/topic ID and silently bypassed the
group form. Source lookup, form guards, draft replies and destination bindings now
use actual topic-message identity; ordinary replies use topic zero. Read-only checks
confirmed the approved development admin group is a non-forum supergroup. Added a
full-handler regression for an ordinary reply with a thread ID, retaining actual forum
topic routing and ignoring ordinary conversation. Verified 256 unit tests, lint:fix,
lint, types, build and diff checks; no schema/SQL change requiring migration. Dedicated
development bot restarted; acceptance of a fresh Telegram reply remains manual.
Expanded pending AI requirements to natural-language parity for existing admin and
participant actions with optional buttons, scoped text confirmations and unchanged
role/privacy/provider-failure safeguards; no AI implementation in this follow-up.

Added the checkpoint to the canonical roadmap without changing completed sections or
future steps. Reused existing screens/services for group /menu, event controls, reviewed
creation/editing, venues/defaults, notifications, pins and organisation admins. Group
sessions inherit the destination organisation; switching/creation remains private.
Migration 012 preserves existing sessions and scopes sessions/panels/forms/prompts by
actor/chat/topic. Existing migrations 001–011 remain unchanged.

Field prompts use selective ForceReply addressed through Telegram text mentions, with
the current prompt ID persisted independently of the inline panel. Only the owning
admin's reply in the same topic is consumed; chatter, other actors/bots, wrong topics
and stale prompts pass through. Navigation clears old prompt identity; correction and
Resume create fresh prompts. Panels are labelled by admin, scoped receipts retain topics,
and current binding/role/token/revision checks remain enforced. Group history still
checks actual Telegram visibility and private designation. No bottom keyboard in groups,
new dependencies or alternate menu framework.

Verification: 255 unit tests; 113 PostgreSQL integration tests on each of versions 17
and 18; lint:fix, lint, types, build and diff checks passed. Covered two admins/topics,
private/group separation, prompt persistence/invalidation, revoked roles/bindings,
group event creation/editing/publication routing, private history denial, ordinary
conversation, reply ownership, group/private controls and populated backup/restore.
Applied migration 012 only to Neon development and restarted the dedicated test bot;
database/polling startup verified. Actual group UI remains a manual development check,
along with the rest of the 8.4 gate before AI. No production changes, push or deployment.

## Checkpoint 8.9 — Administration menu clarity — complete

Reviewed Home, organisation selection, event lists/cards, history, publication reports,
guided fields/forms, preview confirmation, notification/pin controls, organisation admins
and chat connection guidance. Home now focuses on events/venues/settings; administration
and connection are under Settings with contextual Back. Organisation/screen/event sections
are spaced, forms show compact text excerpts without modifying stored values, publication
confirmation gets a full-width “Опубликовать”, and delivery controls are “Публикации”.
History and new threshold alerts use green/red direction markers and readable headings.
Clearing/date/time/price/currency hints are specific to the selected field.

The persistent private “Меню” reply keyboard is enabled through /start or /menu for
authorised admins. Its exact text is intercepted before form parsing, rechecks access,
opens Home and retains the form for Resume; /menu has the same Home behaviour. Group
messages are unaffected. Existing callback ownership, stale-panel checks, confirmation,
history grouping/pagination, send recovery and publication bodies remain intact. Existing
posts and queued alert bodies are not rewritten. No migration, dependency or AI added.

Verification: 243 unit tests across 21 suites; 108 PostgreSQL integration tests on each
of versions 17 and 18; lint:fix, lint, types, build and diff checks passed. Regression
coverage includes all attendance directions, capitalised/spaced threshold notifications,
field hints, Home/Settings placement, private Menu access and form preservation, group
pass-through and existing navigation. Restarted only the dedicated development bot after
verification; Telegram visual acceptance and the remaining 8.4 live gate still require
manual checks. No production changes, push or deployment. Steps 9–12 remain unchanged.

## Menu navigation follow-up — complete

Requested after 8.3; checkpoint 8.4 remains pending. Reviewed official Telegram inline-keyboard guidance and grammY editing APIs. Menus, form prompts/results, event cards, history pagination, delivery details and confirmed command previews now reuse their bot message. Migration 009 persists the private panel independently of form/token revisions; text input and restart reuse it. Missing/uneditable panels get a replacement; unchanged edits succeed, and network/rate-limit/permission failures never trigger a replacement send. Long outputs retain one navigation keyboard with plain overflow messages. Card mappings update with the visible screen while preserving actor/topic ownership. Callback acknowledgements precede database work. Published posts, announcements and action receipts remain separate.

Verification: 184 unit tests; 86 real PostgreSQL tests each on versions 17 and 18, including persisted panel/revision protection, refreshed card mappings, migration replay and populated-panel backup/restore; lint, types, build and diff checks passed. Applied migration 009 only to Neon development and restarted the dedicated test bot. Actual menu navigation in Telegram remains a manual development check; no production changes, push or deployment.

## Steps

### 1. Baseline acceptance cases and regression tests — complete

Scope: establish repeatable local verification before changing the core.

- Inspect commands, callbacks, services, and persistence; document intended acceptance scenarios in test names or short fixtures.
- Add a minimal TypeScript-compatible test setup. Prefer an existing compatible runner if present; choose one runner without a custom test framework.
- Cover registration/unregistration, guest prerequisites/removal, manual attendee actions, protected admin actions, and attendee-list rendering using isolated mocks.
- Record known defects separately from expected behaviour. Keep regression tests passing for intended working flows; write defect tests when the corresponding fix is implemented.
- Ensure importing test targets does not start the bot, connect to a real database, or send messages. Keep any required testability extraction small.
- Check the existing TypeScript build and the new tests. Report baseline failures accurately rather than hiding them with broad cleanup.

Done when: repeatable local tests and build results are recorded, with no production credentials or network side effects. No v2 schema, AI SDK, or Neon migration in this step.

### 2. Development runtime and validated configuration — complete

Upgrade to Node 24 LTS; configure separate development credentials, TLS-capable database connections, and reproducible local execution. Keep existing production deployment intact. Verify missing/invalid configuration fails clearly and tests never use live settings.

### 3. Versioned migrations and PostgreSQL integration tests — complete

Introduce explicit migration execution and an isolated local PostgreSQL test database. Verify migration replay, schema constraints, and backup/restore tooling against disposable data. Prepare Neon connection instructions; do not migrate production.

### 4. Organisations, roles, and destination/topic bindings — complete

Implement scoped permissions and configurable destination purposes through commands/buttons. Verify two organisations cannot read or mutate each other's records, and two topics in one group route independently.

### 5. Transactional attendance and history — complete

Refactor the existing attendance flows into shared application services, enforce capacity atomically, and retain change history. Verify concurrent final-place signups, guests, manual additions, and cancellation queries.

### 6. Venues, templates, and structured event drafts — complete

Implement saved venue/default settings, event snapshots, date/time handling, safe rendering, and preview/confirmation through commands/buttons. Verify precedence and missing details; never seed the illustrative roster as registrations. No deadline automation.

### 7. Publication and registration-open announcements — complete

Publish one registration post per event, then a new customisable “Registration opened” announcement per selected destination, with an optional signup link. Configure announcement text independently from signup text. Prevent duplicate sends from retries/repeated confirmations; preserve legacy callback compatibility. Handle manually deleted posts gracefully when Telegram reports a missing message, without crashing, reposting, deleting database attendance/history, or rewriting old announcements/links. No post recreation/replacement workflow. Verify topics, partial publication outcomes, manual deletion, unchanged prior announcements, and distinct announcements for new events.

### 8. Configurable alerts and persisted delivery recovery — complete

Implement notification toggles, destination selection, per-event overrides, minimum-crossing alerts, and persisted delivery retries. Verify restart recovery and rate limits without continuous idle polling of Neon or blind retries of uncertain sends.

### 8.1. Logging, cooldown removal and schema assessment — complete

English sanitised diagnostics, useful context/metadata, no file colour codes, central bot error handling, removal of the message/button cooldown, and focused schema/query assessment. Keep replay/capacity/delivery safeguards and PostgreSQL 17 coverage; also verify PostgreSQL 18 compatibility. Record findings here; implement additive schema/UI changes in later checkpoints.

### 8.2. Event discovery, cards/history and additive schema changes — complete

Implemented ten-event browsing with Toronto date/venue search and past view, date/venue/time cards, private history grouped by whole operation, actor-name snapshots, persistent actor/source-scoped navigation and preview mappings, admin-chat reply lookup and compact delivery reports with details buttons. Migration 007 adds typed times/revision, indexes and consistent destination/card references. Development migration/restart and read-only smoke checks passed; new Telegram UI scenarios remain for manual validation.

### 8.3. Personal-chat administration and guided forms — complete

Implemented `/start` and `/menu` with role-scoped organisation selection, event/venue/settings/admin controls and connection guidance. One actor/private-chat form persists with Back/Cancel, a fixed one-hour expiry, revision/token checks and service-level clearing on organisation changes. Creation uses reviewed publication previews; content edits atomically update snapshot/text/times/capacity, reject stale revisions and insufficient capacity, and preserve old announcements/deleted posts. Notification controls remain immediate without historical replay. New personal sources require matching Telegram actor/chat identities; group sources still require approved bindings. Manual Telegram workflows remain for 8.4.

### 8.4. Opt-in pinning and live validation — implemented; live acceptance pending

Migration 010 adds organisation/event pin preferences and publication-level pin outcome,
attempts, error and retry time; existing migrations are unchanged. Separate registration
and announcement switches are off by default, with organisation defaults, reviewed
new-event overrides, existing-event controls, inheritance and `/pins` command fallback.
Successful send receipts and pin intent commit together. The same worker and Telegram
cooldowns recover pins, with silent pin requests, current destination/permission checks,
five transient attempts and explicit retries for failures. Pin failures never resend a
sent post. Disable cancels pending/failed pins without unpinning or historical replay;
delivery reports expose the pin outcome separately. No new dependency or queue.

Verified: 185 unit tests; 95 PostgreSQL integration tests on each of versions 17 and 18,
including permissions/channel rights, recovery, uncertainty, concurrency, cancellation,
reviewed overrides/inheritance, isolation and populated backup/restore. Lint, types,
build and diff checks passed. Read-only Telegram checks confirm the development bot
has pin permission in Players and Announcements. Applied migration 010 only to Neon
development and restarted the dedicated test bot.

Remaining live acceptance: actual pin/permission-loss/retry flow, missing-message roster
edits, non-admin account denial, multi-organisation menus/forms, history pagination and
restart with pending work. These remain the before-AI gate; automated mocks/database
checks do not substitute for manual Telegram acceptance. No production changes,
push or deployment.

### 8.5. Readable messages and default copy — complete

New snapshots use presentation version 2: Russian friendly dates, Toronto hours,
emoji labels, neutral default introduction/announcement copy and spaced sections.
Empty parking/contact is omitted; configured facts and custom text/placeholders are
preserved. Defaults/venue previews and `/event_settings` now use readable labels.
Generated signup text appears once in preview; custom signup text retains a separate
review of structured event parameters. The roster and historical announcements remain
unchanged. Unversioned snapshots/drafts retain their reviewed legacy output, so old
text is not misclassified as a manual override. No migration or dependency added.

Verification: 191 unit tests across 20 suites; 98 PostgreSQL integration tests on each
of versions 17 and 18; lint, types, build and diff checks passed. Covered same-day and
overnight/year-boundary layouts, optional sections, neutral defaults, literal user
text, legacy/custom presentation, readable previews, exact preview/persisted publication
consistency, old-draft confirmation and post-interpolation message limits. Dedicated
development bot restarted. No test posts were sent; actual Telegram appearance and
8.4's remaining live acceptance are still manual checks. No production changes,
push or deployment. Checkpoint 8.6 is not started.

### 8.6. Convenient dates and visible venue hours — complete

Commands and guided forms accept day-first DD.MM, DD/MM and DD-MM alongside ISO.
Resolve to the nearest valid calendar occurrence today or later in Toronto, including
year rollover and leap dates; persist the resolved ISO date in forms/drafts so restart
or confirmation does not reinterpret it. End day/month resolves relative to the start;
same-day remains the default and overnight events require explicit endDate. Forms show
effective venue/organisation hours without creating explicit overrides. Venue selection
preserves explicitly entered hours and remembers the current panel with the new session.
Input and preview reject invalid calendar/DST values, reversed intervals and passed new
starts; confirmation rechecks the interval/start before persistence. Future events cannot
be moved into the past; already-started events can still be corrected. No migration,
dependency, AI or publication-copy change.

Verification: 211 unit tests across 21 suites; 103 integration tests on each of
PostgreSQL 17 and 18; lint:fix, lint, types, build and diff checks passed. Covered Toronto
midnight, accepted separators, explicit ISO dates, rollover/leap dates, relative overnight
end dates, today before/at start, invalid hours/DST, inherited/explicit venue hours,
correctable incomplete settings, rejected input without form persistence, snapshots,
preview/confirmation crossing start, rejected past edits and started-event corrections.
Updated date-input documentation and synced the latest approved 8.8 requirements while
leaving that checkpoint pending. Restarted only the dedicated development bot and verified
database initialisation and Telegram polling. Actual new date/hour UI acceptance remains
a manual development check; 8.4's remaining live checks are unchanged. No production
changes, push or deployment.

### 8.7. Contextual Back and transitions — complete

Button navigation edits its panel. Typed form input/private command previews get a fresh
panel below the input; validation errors keep the correction prompt and controls together.
Long fresh responses place plain chunks before the navigation panel. Successful actions
place controls below their durable receipt. Old keyboards are removed where possible;
retired card actions and old private panels reject even when keyboard cleanup fails.
Retired cards retain reply-based event lookup. Uncertain edit/send failures do not blindly
resend a panel, and user messages are retained.

Contextual Back returns fields/preview to the form, venue forms to Venues, organisation
settings to Settings, event controls/editing to the event and events to their previous
list page/search/past view. Pagination is labelled Previous separately. Back/Menu preserve
the active form; Home offers Resume, Cancel discards, and organisation switching clears
form/list context. Existing one-hour form expiry and permissions remain enforced.
Screens include organisation labels and Menu shortcuts. Migration 011 adds session/card
list context and retired-card state; form return context uses the existing JSONB form.
Migrations 001–010 are unchanged. No dependency or menu framework added.

Verification: 222 unit tests across 21 suites, 105 PostgreSQL integration tests on each
of versions 17 and 18; lint:fix, lint, types, build and diff checks passed. Covered button
edits/fast acknowledgements, valid/invalid typed input, completion ordering, failed sends
and keyboard cleanup, long fresh panels, contextual returns, retained form values/list
position, restart, organisation switch/isolation, retired lookup/actions, stale private
command confirmations, migration replay and populated backup/restore with navigation.
Applied only migration 011 to Neon development and restarted the dedicated test bot;
database initialisation and actual polling verified. Manual Telegram UX and 8.4's
remaining live acceptance still require development checks. No production changes,
push or deployment. Checkpoint 8.8 remains pending.

### 8.8. Approved club template and advanced defaults — complete

New snapshots use presentation version 3: approved spaced signup layout, capitalised
weekdays, 12-hour intervals, dollar-prefixed fees and payment text with bounded price/currency
substitution. The public technical capacity line is removed; previews retain capacity and
timezone for review. No Friday sentence or deadline automation. The roster remains generated
from actual attendance with guest nesting, escaping and bold totals. Unversioned/version-2
drafts and snapshots retain their reviewed rendering; custom text/placeholders and existing
announcements are preserved.

Shared settings resolve event → organisation; only hours resolve event → venue → organisation.
New venue input rejects financial defaults, legacy venue overrides are ignored in new drafts
and omitted from configuration views, and old reviewed venue configuration drafts remain
readable/confirmable. Main event forms show venue/date/hours and destination selection when
needed. Price/currency/payment, capacity and copy overrides are in Additional settings with
effective inherited values; advanced state persists in the existing JSONB form. Venue hours
remain directly editable. No new schema migration, dependency or AI call.

Verification: 226 unit tests across 21 suites, 108 PostgreSQL integration tests on each
of versions 17 and 18; lint:fix, lint, types, build and diff checks passed. Covered exact copy,
dynamic fees, capitalisation, midnight/noon/overnight formatting, literal user text, legacy
event drafts/body/announcements, isolated shared defaults, venue-hour precedence, explicit
event overrides, advanced Back/restart, snapshot preservation and roster guest/totals.

Confirmed the sole development organisation is Soulful Test. Applied the approved $20 CAD,
e-transfer payment template/email, 12–25 limits and “Записываемся!” introduction in one
authorised development transaction; removed shared venue overrides and added 90 Stadium Road
with 18:00–23:00 hours and approved parking text. Verified rendered settings and compared all
existing event bodies/snapshots/capacities and announcement bodies before/after: unchanged.
Configuration revision increments normally, so previews from prior settings require review
again. Existing per-event overrides are retained. Restarted the dedicated development bot;
database initialisation and polling verified. Actual new Telegram appearance remains a manual
development check, as do 8.4's outstanding live acceptance scenarios. No production changes,
push or deployment. The full roadmap and future steps remain intact.

### 9. AI control of existing workflows — in progress

Add the official Gemini SDK and schema validation. Provide conversational parity for existing admin controls: events/publication/attendance, venues, shared settings/payment/templates, notifications/pins, organisation admins and chat/topic bindings. Keep organisation creation/selection and app-wide access private. Regular participants may request only their own signup/cancellation/guest actions in registration destinations. Clarifications and locally validated actor/source/revision-bound text confirmations make buttons optional; existing commands/buttons remain provider-failure fallbacks. Test adversarial input, ambiguous dates/venues/names, stale/foreign/replayed confirmations and free-quota failures using fixed model responses. Do not expose raw SQL/network/credentials or invent username/chat resolution.

George authorised development AI to start while the remaining interactive checks continue;
the live gate remains required before production release. Work through the canonical scope
one checkpoint at a time: 9.1 provider/event drafts/text confirmation; 9.2 venues/settings;
9.3 notifications/pins/publication/discovery; 9.4 admins/destinations/organisations;
9.5 participant/manual attendance. Checkpoints 9.1–9.5 are implemented. Step 10
retains history/questions and final AI acceptance; steps 11–12 are unchanged.

#### 9.4 — AI organisation administration and chat/topic setup — complete locally

Added organisation listing/selection and reviewed creation in private chat, plus scoped
admin listing/addition/removal and saved destination listing/binding/removal. Creation
reuses the existing app-admin check and UUID replay protection. Model output cannot grant
app-admin roles, supply arbitrary chat/topic IDs or change the selected organisation
implicitly. Admin targets resolve from scoped known people, a trusted Telegram reply or
forward, self, or an exact Telegram ID explicitly present in the request. Unrelated
people are excluded from provider context; sensitive settings/results stay locally rendered.

For a new group/topic, an explicit bot mention requesting connection checks the selected
private organisation and Telegram user/bot permissions. It captures the actual source
chat/topic and sends the same actor a private continuation prompt. Reply `продолжить`
or supply missing details, review the resolved name/purposes/privacy, then confirm `да`.
No binding occurs during handoff. Context survives restart/navigation for one hour,
clears on organisation switching, and Resume cannot turn connection setup into an
editable shared-settings form. Existing known bindings can be addressed by name.
Unknown usernames/chat names are clarified rather than resolved to invented IDs.

Role and binding changes use reviewed settings revisions under the existing organisation
lock, recheck current permissions and invalidate older reviews. Last-admin protection and
cross-organisation binding-takeover rejection remain. Telegram rights/privacy are checked
again before a bind. Reviews are consumed before changes that may revoke this actor/source;
failures require a new review. Destinations referenced by retained events/publications
cannot be deleted and now return a readable rejection with sanitised English diagnostics.
No new tables, migrations, dependencies or generic action framework.

Verified: 321 unit tests across 27 suites; 128 PostgreSQL tests on each of versions 17 and
18; lint:fix/lint, types, build, unused-symbol and diff checks passed. Coverage includes
private-only organisation operations, app-admin creation restriction, explicit/scoped
identity, reviewed role/binding execution, privacy/topic rights, revoked access, stale
reviews, last admin, restart/selection clearing, takeover protection, retained destination
constraints and provider-context minimisation. Live synthetic setup calls returned HTTP
503; a diagnostic call confirmed provider service unavailability rather than a schema
error. Real Gemini setup output and Telegram handoff/confirmation remain unverified.
Dedicated development bot restarted; no production changes, push or deployment.
Previous completed records and steps 9.5–12 remain intact.

#### 9.3 — AI notifications, pins, publication and discovery — complete

Follow-up 2026-10-11: authorised AI requests show a quiet processing message before
loading context/waiting for Gemini, labelled with the actor in admin chats and routed
to the current topic. The temporary message is removed after the normal result/error.
Failed progress send/cleanup is logged in English and does not block the response or
repeat the AI call. Commands, local confirmations, disabled AI and rejected access
do not show processing feedback. Verified 309 unit tests, lint:fix/lint, types, build
and diff checks; no database logic changed, so PostgreSQL suites were not repeated.
Dedicated development bot restarted. Step 9.4 remains pending; no production changes.

Added strict intents for local event lists/cards, past/date/venue searches and pagination,
publication status, reviewed safe publication retries and organisation/event notification
and pin preferences. Destination references resolve only to saved scoped groups/topics;
attendance alerts require eligible private notification destinations. Missing scope or event
selection prompts for clarification instead of guessing an organisation-wide change.
Provider context contains bounded upcoming/past/current-search event labels/dates and
destination labels/purposes/privacy, without participant identities, payment data or raw IDs.

Mutation reviews persist in the existing actor/chat/topic form JSONB with the one-hour
lifetime and text/button confirmation. Local services recheck source/role and the reviewed
organisation/event revisions under their transaction locks. Changing destination bindings
now advances settings_revision so stale routing reviews are rejected. Resume restores
readable controls; navigation invalidates old text confirmations. No new migration, table,
dependency, action framework or provider-generated publication body.

Existing delivery semantics remain: sent/uncertain messages are not resent, deleted signup
posts are not recreated, cooldowns remain enforced, disabling cancels pending alerts/pins,
and enabling does not replay historical alerts or pin old posts. Pin disabling does not
unpin sent messages. Event discovery carries content revisions for reviewed event actions.

Verified: 306 unit tests across 26 suites; 124 PostgreSQL tests on each of versions 17 and
18; lint:fix, lint, types, build, unused-symbol and diff checks passed. Cases cover destination
eligibility, strict/mixed intents, ambiguous scope, read-only queries, review-before-execution,
pin inheritance, past/date search context, restored sessions, stale event/settings/routing
reviews, revoked roles and safe retries without duplicate sends. Synthetic Gemini checks
returned valid organisation notification and event pin proposals; no live Telegram messages
were published by these checks. Dedicated development bot restarted; interactive Telegram
AI acceptance remains manual. No production changes, push or deployment. Steps 9.4–12
and previous completed records remain intact.

#### 9.2 — AI venues and shared settings — complete

Expanded the strict Gemini schema with venue saves, shared-setting patches and local
venue/settings queries. Admins can create a named/addressed venue, edit its instructions,
contact, aliases and hours, or restore organisation-hour inheritance. They can update
organisation-wide fees/currency/payment/minimum/maximum/default hours and signup/announcement
templates/link preferences. Every mutation uses the existing full preview and actor/chat/topic
bound text or button confirmation. Missing details prompt for clarification; ordinary menu
forms remain protected. Venue renaming/deletion are not introduced by this checkpoint.

Financial/address/instruction/template changes must use exact admin-supplied text. Saved
payment/contact/address/parking data stay local, and untouched fields are preserved. Settings
patches merge inside the existing transaction; venue merges bind to the loaded settings
revision to reject concurrent changes. Existing confirmations recheck organisation/source,
roles, expiry and revision. No new tables, migrations, dependencies or generic action framework.
New shared settings/venues do not rewrite already published events or announcements.

Verified: 298 unit tests across 25 suites; 121 PostgreSQL tests on each of versions 17 and
18; lint:fix, lint, type checks, build, unused-symbol and diff checks. Tests cover exact copy,
missing-address clarification/resumption, unsafe nested/mixed actions, hour inheritance,
saved instructions/payment preservation, no unreviewed execution, text yes/no with AI
disabled, cross-organisation confirmation, replay, restart and concurrent settings edits.
Two live synthetic Gemini requests returned validated settings/venue proposals. They did
not save configuration or publish Telegram messages. Dedicated development bot restarted;
interactive Telegram AI acceptance remains manual. No production changes, push or deployment.

#### 9.1 — Gemini event drafts and conversational confirmation — complete locally

Follow-up 2026-10-11: inspected the redacted provider response. Google explicitly
rejects `gemini-2.5-flash` generation for new users and recommends `gemini-3.8-flash`.
Changed the pinned default/example to 3.8 Flash, which Google documents as Free-tier
eligible; existing 2.5 overrides remain available for older accounts. Added its required
low thinking configuration, a 45-second request timeout and 2048-token output budget.
No retries, paid fallback or dependency upgrades. A synthetic request using the actual
strict event schema returned the expected creation intent and date. Unit/type/lint/build
checks passed (283 tests); no database code changed, so PostgreSQL suites were not repeated.
The earlier 404 diagnosis remains recorded below as historical checkpoint evidence.

Optional `GEMINI_API_KEY`/pinned `GEMINI_MODEL` configuration uses the official
`@google/genai` SDK and Zod strict JSON validation. These dependencies implement the
provider boundary and shared runtime/schema validation; unrelated versions remain
unchanged. No model tools, MCP server, schema migration, automatic retries or paid
provider fallback. An enabled billing account can still incur Google's charges;
use a Free-tier project with billing disabled.

Private selected-organisation requests and explicit mentions/replies in configured
admin chats/topics prepare existing reviewed event drafts. Venue/date/hours are the
only supported changes. Saved venue hours/payment/templates remain locally resolved.
Provider context contains reference choices and dates, excluding payment/contact text,
rosters, credentials and internal database IDs. User requests themselves go to Gemini;
administrators should not put secrets in them. Permissions/source are checked before
context loading and again through existing confirmation services.

Clarification and review state persist in actor/chat/topic-scoped JSONB forms with
the existing one-hour lifetime. Reply `да`/`нет` to the current bot question/preview;
confirmation claims the current revision before the existing action executes. Stale,
foreign and navigated-away reviews cannot confirm. Commands/buttons remain available
when AI is absent, invalid, unavailable or quota-limited. Settings/attendance AI
controls remain later increments.

Verified: 283 unit tests; 119 PostgreSQL integration tests on each of 17 and 18;
lint:fix, lint, types, build, unused-symbol and diff checks. Coverage includes strict
output, sanitised provider errors, optional configuration, scoped mentions, forbidden
references, preserved edit settings, reply confirmation/rejection, persisted reviews,
expiration and delayed/stale-session protection. Live synthetic Gemini requests returned
HTTP 404 with the saved development key using both SDK and direct API; listing model
names succeeded. No raw provider errors or credentials were logged. Interactive AI
generation remains unverified until provider access is resolved. No production changes,
push or deployment; steps 9.2–12 and previous checkpoint records remain intact.

### 10. AI attendance/history questions and development checks — complete locally

Added strict read-only summary, current roster, cancellation and full history queries,
using scoped E references, existing conversational clarification and reply mappings.
Database results are rendered locally; provider context never includes participant
lists, history or query results. Summary counts distinguish registered players, guests
and manual entries, show free places and explicitly unknown legacy minimums. Roster
and history require admin roles plus a private source; actual Telegram visibility is
checked before sensitive reads. Both use bounded pages and existing menu navigation.
No migration, new dependency or mutation confirmation is needed.

Verified: 367 unit tests across 31 suites; 135 integration tests on each PostgreSQL 17
and 18; lint:fix, lint, types, build, unused-code and diff checks passed. Coverage
includes query routing with one provider call, mixed mutation/filter rejection,
missing event clarification, role/org isolation, public/unknown/mismatched visibility,
authoritative totals, roster pagination and cancellation history retained after rejoining.
Existing quota/failure fallback and
attendance capacity/history regressions remain covered. Four synthetic live Gemini
checks passed for summary, roster, cancellations and history, without participant
data, Telegram sends or database writes. Dedicated development bot restarted; database and
polling startup verified on 2026-10-12 at 15:24 UTC. No production changes or push.

Interactive acceptance before production: ask all four query types for a known event
in the bot's private chat and private admin destination; verify totals against signup,
check removals after rejoining and pagination/Back, then verify a public destination
cannot expose names. Earlier checkpoint interactive gates remain required. Next is
step 11; production cutover stays separately authorised.

### 10.1. AI event parity and security — complete locally

AI now prepares reviewed event-only min/max, payment, signup/announcement templates,
announcement-link preference and exact registration text, alongside existing venue/date/
hour/price/currency edits. Untouched settings are merged locally. Existing draft checks
still enforce dates, capacity, permissions, revision, confirmation and replay. Financial
and public-copy changes must be literal text supplied in the request. Mixed-action
payloads and settings/venue patches for unrelated actions are rejected centrally.
Bounded model output was increased to support the existing maximum text lengths.

Command/menu parity audit:

| Existing control | AI status |
| --- | --- |
| Event create/preview, edit description/capacity/settings, event ID/card | Supported with review for mutations |
| Events/search, publication status/retry | Supported; reviewed retries |
| Self signup/cancellation, guests, manual player add/remove | Supported; one reviewed operation per request |
| Totals/current roster/history/cancellations | Supported; local results and private access for names |
| Saved venue create/instructions/aliases/hours | Supported with review |
| Shared payment/fees/limits/templates | Supported with review |
| Notifications and pin preferences | Supported with review |
| Organisations, org admins, chat/topic bindings | Supported with scoped reviewed mutations |
| Attendee broadcast (`notifyAll`) | Command exists; AI parity is 10.2 |
| Private profile/nickname | Commands/buttons exist; AI parity is 10.3 |
| Help/menu navigation | Static fallback/help; UI navigation itself is not an AI mutation |

Venue rename/delete and app-admin grants have no existing supported bot controls; they
are not silently introduced. Multi-operation requests and payment-status queries remain
unsupported; payment processing/verification is not an existing capability.

Security review covered provider context/output, dispatch, admin/source access, financial
text, local confirmation, transaction/revision/replay rules, attendance/profile isolation,
visibility checks and logs. Fixed permissive mixed payloads and closed the new event text
paths against model-invented values. Deterministic adversarial cases cover executable/
SQL arguments, privilege fields, forged references, wrong-action settings, conflicting
patches and oversized text. Existing tests cover revoked access, public visibility,
foreign/stale/replayed confirmation, scope isolation, quota/error fallback and capacity.
No executable tools, raw SQL, arbitrary network destinations or paid fallback are exposed.
This is an application-boundary review, not proof of immunity to all prompt injection.

Outstanding availability risk: authorised users can consume the shared free AI allowance.
The removed one-second cooldown stays removed. Per-user/org budgets need a separate
product decision; no arbitrary new limit was added. Command/menu fallback remains usable.

Research: [OWASP prompt-injection guidance](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html),
[OWASP excessive agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/),
[Google safety guidance](https://ai.google.dev/gemini-api/docs/safety-guidance),
[Promptfoo application red teaming](https://www.promptfoo.dev/docs/red-team/configuration/) and
[garak scanner documentation](https://docs.garak.ai/garak). Keep the existing Jest tests
as required deterministic execution-boundary checks. Promptfoo is the preferred optional
follow-up for live application-level BOLA/injection campaigns; garak is more useful for
model-level probing. Neither replaces permissions/validation or needs to be a production
dependency. No new dependency or bulk provider attack campaign was installed/run.

Verified: 384 unit tests across 32 suites; 135 integration tests on each PostgreSQL 17/18;
lint:fix, lint, types, build, unused-code and diff checks passed. Synthetic live event-edit
interpretation passed for min/max, exact payment and registration text; no database
mutation or Telegram publication was performed. Test bot database/polling startup
verified after restart on 2026-10-12 at 15:54 UTC. Interactive Telegram checks remain
manual. No production writes, migration, deployment or push. Next checkpoint: 10.2.

### 10.2. Reviewed AI attendee broadcasts — complete locally

Added exact-text, event-scoped broadcasts from private admin contexts. Preview identifies
registration destination/topic and registered Telegram-account recipient count; guests
and manual names without accounts are not fabricated. Local text/button confirmation
uses the current actor/source-bound admin review. Migration 015 persists the broadcast
body/recipients, source identity, expiry and event/settings revisions with delivery state.
Before sending, current roles, routing/revisions and recipients must still match. Atomic
claim prevents duplicate confirmation/restart sends. Crashed/uncertain sends are never
retried automatically; definite failure needs a fresh reviewed request after fixing rights.
Missing message text retains the event mapping for contextual clarification. No new dependency.

Verified: 386 unit tests and 137 integration tests on each PostgreSQL 17/18; lint:fix,
lint, types, build, unused-code and diff checks. Covered exact text vs invented copy,
review-before-send, UTF-16 mentions, changed recipients, routing, expired/foreign/revoked
reviews, replay/restart and uncertain outcomes, plus populated backup/restore of broadcast
records. Migration will be applied only to development after the profile checkpoint.
Interactive Telegram broadcast acceptance remains manual; no real broadcast was sent.
Next is 10.3, explicitly authorised in the same run.

### 10.3. Private AI profile/nickname controls — complete locally

Added profile-only AI for non-admin private conversations and self-profile requests from
admins outside active forms. Typed intents show the profile or propose an exact nickname/
removal; no event, organisation, roster, role or broadcast capability is exposed in this
mode. Missing nickname questions retain bounded private request context. No Telegram IDs
or current nickname are sent to the provider. AI proposes only; local text/button review
is required before saving. Text confirmation must reply to the current bot review.

Migration 016 persists one profile question/review with a 15-minute expiry, UUID, message
binding and previous nickname. Atomic confirmation rejects foreign actors/messages,
changed profiles, questions without a ready value, expiry and replay. Existing commands,
profile prompts and cancellation invalidate old AI reviews. Future registrations use the
nickname; existing rosters/history remain unchanged. Provider quota/failure leaves /profile
available; confirmation works without AI. Processing status failures do not block the action.

Verified: 392 unit tests across 32 suites; 138 integration tests on each PostgreSQL 17/18;
lint:fix, lint, types, build, unused-code and diff checks. Covered review-before-save,
invented nicknames/admin intents, private-only scope, text reply binding, quota fallback,
foreign/stale/expired/replayed confirmation, clear/cancel and missing-value questions.
Four synthetic live Gemini checks passed: nickname set/clear/profile read and exact
attendee broadcast, without real Telegram sends or profile/broadcast mutations.
Applied only migrations 015–016 to Neon development; database and polling startup verified
on 2026-10-12 at 16:14 UTC after restart. Interactive Telegram acceptance
remains manual. Production, old deployment/data and Git remotes remain untouched.
Next: step 11, fresh production setup; no legacy migration.

### 10.4. Compact admin previews and results — complete locally

Registration/announcement preview copy is separated by labelled divider sections, with
readable pin/notification settings and no redundant destination labels. Routine expiry,
payment-review and publication explanations are removed; save reviews say “Хочешь
сохранить?”. Existing exact public post copy, validation and confirmation rules remain.
Custom registration copy still exposes concise underlying date/venue/price for review.

Successful event publication/editing replaces the preview with one compact result card,
current event controls and registration link. Full registration content and the separate
completion receipt are removed from admin cards. Settings/broadcast/profile confirmations
also reuse their panel where applicable. Persisted preview chunk IDs allow removal of
extra chunks after restart; deletion failure is logged and cannot replay the business action.
Uncertain/failed publication and deleted-post warnings remain visible. Links do not expand
into bulky previews. Auto-added inline Menu controls and persistent input keyboard are
removed; Back and /menu remain. Open /menu once to remove a previously installed keyboard.

Verified: 393 unit tests and 139 integration tests on each PostgreSQL 17/18, lint:fix,
lint, types, build, unused-code and diff checks. Covered preview replacement without
extra sends, overflow cleanup, persisted chunk IDs, compact publication formatting and
unchanged publication/attendance/replay behaviour. No migration or new dependency.
Manual Telegram appearance remains to check; no production changes or push.

### 11. Fresh production setup — pending; legacy migration skipped

George explicitly chose a fresh start on 2026-10-12. No production backup/import or
migration rehearsal is requested. Verify fresh Neon production settings, initial roles,
venue defaults, destinations/topics and backups before separately authorised cutover.
Keep the old deployment/data intact. Existing old event posts will not be managed by
an empty v2 database. No production action has occurred.

### 12. Production cutover and observation — pending; separate release authorisation

Use the separately authorised fresh-start procedure to initialise production and switch the consumer. Verify attendance, admin access, destination/topic routing, delivery errors and Neon usage. Preserve the old deployment/data through release validation; no legacy import.

## Deferred

Deadline automation, delayed publication, recurring events, scheduled reminders, and waitlists. Immediate publication after confirmation is the first-release baseline; delayed publication requires a separate scope decision.

## Verification log

- 2026-10-08: checkpoint 8.3 complete. Migration 008 adds private navigation/form sessions, known user names, edit-draft targets/revisions and replay-safe organisation creation; migrations 001–007 remain unchanged. `/start` and `/menu` offer current-role organisation selection (all organisations for app admins), Events/Create, Venues, Settings, Administrators and verified destination-connection guidance. Private administration does not need a destination binding. Shared service checks enforce role/organisation and actor/chat identity, reject mismatched private flags even with a legacy binding, and retain approved group source checks. Session tokens/revisions bind menu callbacks; concurrent/replayed panels reject before side effects. One form per actor/private chat persists across restart with Back/Cancel and fixed one-hour expiry; service-level organisation switching clears it and expired writes reject. Guided creation includes venue/destination choices, parameters, custom signup text and reviewed notification choices; ambiguous venue aliases are resolved by scoped button-selected IDs. Content/default/venue/admin changes require preview/confirmation. Known admin choices stay within the organisation with numeric-ID fallback; last-admin errors remain actionable and removal of one's own access returns to organisation selection. App-admin organisation creation is deduplicated by persistent form intent. Reviewed structured edits support venue/date/end date/time/price/currency/payment/min/max/template/full signup text, atomically update snapshot/body/times/capacity and dirty roster state, reject stale confirmations or max below current attendance, and preserve legacy command text/capacity edits and historical venue snapshots. Existing announcements remain unchanged; known deleted posts are retained without recreation. Minimum edits do not generate historical alerts; existing notification toggles/destination selection/inheritance use immediate cancellation/no-replay semantics. Commands for drafts, browsing/history and notifications also work in the selected private organisation; `/event_edit` loads the current revision internally. New menu previews retain reply lookup mappings. No dependencies added. Lint, 174 unit tests across 18 suites, types, build and diff checks passed. All 84 PostgreSQL integration tests across six suites passed on disposable versions 17 and 18, including private/group/organisation isolation, permission revocation, persisted/expired/stale forms, concurrent edits, capacity rollback, notifications, deleted posts, venue ambiguity, replay and populated backup/restore with sessions/names. Stopped the dedicated development consumer, applied only migration 008 to configured Neon development and restarted polling. Read-only Neon smoke checks verified private administration access, venue/settings reads and event browsing without sending Telegram messages. New manual menu/form and multi-organisation Telegram scenarios remain for checkpoint 8.4; no claim of live UI completion. No production changes, push or deployment. Checkpoint 8.4 is not started.

- 2026-10-08: checkpoint 8.2 complete. Migration 007 adds typed start/end timestamps and revision, organisation/start and operation-history indexes, actor display-name/username snapshots, group titles, publication destination tuple consistency and persistent card/preview mappings with organisation foreign keys. Backfilled only explicit reviewed snapshot instants, leaving legacy prose undated; migrations 001–006 remain unchanged. Existing description/capacity/notification changes increment revision. `/events` lists ten choices with upcoming/past and date/venue search; undated legacy events follow dated upcoming events. Cards use Toronto date/venue/time and useful event IDs, attendance and history/delivery buttons. Navigation rechecks current role, organisation and source plus card owner; reply lookup also permits other current admins and preserves registration-post lookup. All new event-preview chunks resolve after confirmation, including after restart. `/event_id` no longer depends on registration-message middleware in admin chats; without reply it opens selection. History groups whole operations newest first with ten-operation pages and filters, retained names/usernames and neutral legacy actors; fresh Telegram privacy checks precede sensitive reads. Long responses retain every name across message chunks. Publication reports summarise delivery and expose destination details through buttons; new records/alerts use group titles/configured labels and event labels rather than raw topic/chat IDs. Shared line splitting avoids duplicate rendering logic; no dependencies added. Lint, 157 unit tests across 17 suites, types, build and diff checks passed. All 73 database tests across five suites passed separately on disposable PostgreSQL 17 and 18, including populated backup/restore with preview mappings and actor names, migration/backfill, permission revocation, organisation/topic isolation, ambiguous choices, whole guest cancellations and pagination. Stopped the dedicated development bot, applied only migration 007 to the configured Neon development database and restarted polling. Read-only development smoke checks verified browsing, backfilled times and grouped history. Manual Telegram browser/button/preview/history pagination checks remain pending; checkpoint 8.4 includes live validation. No production changes, push or deployment. Checkpoint 8.3 is not started.

- 2026-10-08: checkpoint 8.1 complete. Synced the approved 8.1–8.4 requirements into the canonical plan and execution checklist, preserving completed steps 1–8 and recording George's confirmed live development results separately from remaining checks. Removed the one-second message/two-second callback middleware and shared timestamp state; ordinary messages no longer consume a cooldown. Central bot error handling logs context and attempts one safe acknowledgement/reply without rerunning handlers. Logging now preserves allow-listed metadata and English reason labels for known application/database/Telegram errors, sanitised stack locations for unexpected failures, and retry/outcome context at delivery boundaries; unfiltered errors, SQL detail, credentials, payment text and updates are excluded. Fixed the remaining global colour formatter so new file logs have no ANSI codes. Setup validation logs remain warnings; startup/polling logging reports actual startup rather than shutdown. Unknown command/invalid user-ID logs no longer interpolate user input. Recorded schema findings below; no migrations, database data or dependencies changed. `yarn lint`, 150 unit tests across 16 suites, type checks, build and diff checks passed. The full 67-test PostgreSQL integration suite passed separately on disposable PostgreSQL 17 and 18, including migrations, replay/concurrency, publication/notification transactions and backup/restore. Added regression coverage for rapid commands/buttons, unchanged update keys, central error notification failure, metadata retention, English validation reasons and secret redaction. PostgreSQL 18 runner uses its required data-directory mount; default remains 17. Updated runtime/logging/testing documentation. No production changes, push or deployment; manual validation of new rapid interactions remains pending. Checkpoint 8.2 is not started.

- 2026-10-08: development binding diagnostics fix. Setup validation errors were replaced with one generic reply and never logged, preventing diagnosis of the failed live binding commands. Known validation failures now return actionable text and write a warning; unknown database/Telegram details remain withheld (only numeric Telegram error codes logged). File logs no longer contain new ANSI colour codes. Added actionable-error and secret-redaction regressions; 143 unit tests, lint, types and build passed. No database logic changed; integration suite was not repeated. Live binding cause still requires a retried command with these diagnostics.

- 2026-10-08: pre-AI development setup in progress. Re-ran lint, 141 unit tests, 67 disposable PostgreSQL 17 integration tests, type checks, and build successfully. Validated ignored development environment settings without exposing secrets. Connected to the user-created empty Neon development database (PostgreSQL 18.6, pooled connection, verified TLS) and applied migrations 001–006 successfully; the automated database suite remains on PostgreSQL 17, so this is not a full PostgreSQL 18 regression certification. Verified development Telegram bot identity with `getMe` and no configured webhook. Created synthetic organisation `Soulful Test` (ID 1), assigned the configured development admin, and started the development bot locally. Test-chat/topic bindings and actual publication, attendance, alert and restart scenarios remain pending. No production resources were changed. AI implementation remains paused until this checkpoint is validated.

- 2026-10-07: step 8 complete locally. `yarn lint`, 141 unit tests across 14 suites, 67 PostgreSQL tests across four suites, type checks, build, frozen offline dependency installation, and diff checks passed. Migration 006 adds organisation/event notification settings, operation-linked alert records, cancelled delivery state, durable chat cooldowns, and pending roster edits; migrations 001–005 are unchanged. `/notifications org|ID` configures announcement/minimum-reached/below-minimum types, enabled state and eligible destinations; event previews accept reviewed `notifications` overrides before immediate publication. Alert defaults are disabled, announcement defaults enabled. Field updates retain selections; empty type objects restore inheritance. Settings enforce current org/admin/source permissions and private alert destinations. Disabling cancels unsent work; re-enabling does not replay it. Attendance, history, threshold-crossing alerts and dirty roster state commit together; guests/manual participants count, unchanged threshold states and update replays do not generate duplicate alerts. Startup and in-process wakeups recover pending/429 deliveries with persisted chat cooldowns, no idle polling, and bounded infrastructure retries. Permanent rejections require an explicit retry; sending/uncertain outcomes never resend automatically. Roster edits share the event lock with attendance, read stored descriptions/attendees, have a 15-second Telegram budget, and persist retry/parked state. Description changes use the same path. Status exposes pending/failed refreshes; authorised `/publish_event` can re-enable a parked edit. Missing posts remain retained without reposting or announcement edits. Tests cover atomic alert rollback, concurrent crossings/edits, settings isolation and overrides, selected destinations, cancellation/no replay, restart recovery, rate limits, uncertainty, idle timers, command parsing, and populated backup/restore. Declared the already installed grammY dependency `abort-controller@3.0.0` directly for compatible typed cancellation; no dependency versions upgraded. Docker Desktop was started locally for disposable tests. No live Telegram/Neon requests, production changes, push, or deployment. Step 9 remains pending.

- 2026-10-05: step 7 complete locally. `yarn lint`, 134 unit tests across 12 suites, 53 PostgreSQL tests across four suites, type checks, build, and diff checks passed. Migration 005 adds per-destination publication records, unique registration publication/update keys, and a known-deleted post flag; migrations 001–004 remain unchanged. Event confirmation atomically saves the event and its outgoing messages, then sends registration before announcements with final legacy-compatible buttons on the first message. Repeated confirmations return the same event; concurrent/repeated publishers skip sent/in-flight/uncertain records. Added independently configurable announcement text with venue/date/time placeholders and optional topic-aware signup links, per-event overrides, `/publication_status`, and safe explicit `/publish_event` retries. Telegram rejection/rate-limit outcomes are distinguished from uncertain network/server outcomes; `retry_after` is honoured. Success followed by database failure remains blocked from resending. Legacy `/event` now also persists before sending and deduplicates Telegram updates; obsolete send-before-save helpers were removed. Manually deleted posts are recognised on missing-message edit responses, retained in the database with attendance/history, and never reposted; announcements remain unchanged. Roster rendering reads the stored description rather than an old Telegram update. Verified partial destination failures, safe retries, concurrent sends, organisation/source/role checks, revoked roles, plain-text malicious markup, links/no-link basic groups, duplicate confirmations, preserved announcements for new events, deleted-post behaviour, queue rollback, populated publication backup/restore, and expiration of old step-6 previews that did not authorise publication. Documented commands and remaining limitations. No new dependencies, live Telegram/Neon calls, or production changes. Automatic pending-send recovery, notification configuration, and ordered roster refreshes remain step 8; manual development-chat verification still needs approved credentials/chats.

- 2026-10-05: clarified publication requirements with George. Manual deletion of an unwanted/potential duplicate post must not crash the bot; post recreation and announcement-link rewriting were not intended and are removed from the active scope. Registration-open announcements are separate customisable messages, optionally linking to the signup post; each new event gets a new announcement. Updated the canonical roadmap, step 7 checklist, and README. Documentation/diff checks only; no application changes or step 7 implementation.

- 2026-10-05: applied the requested repository-wide TypeScript readability pass separately from numbered v2 implementation steps. Added pinned development-only ESLint, Stylistic, TypeScript parser, and Prettier dependencies, plus `yarn lint:fix` and `yarn lint`. Formatted source/tests with blank lines before returns, between functions/methods and logical blocks, consistent two-space indentation, wrapped long lines, and braces around control flow. Compared 68 changed TypeScript syntax trees against the committed checkpoint, allowing redundant parentheses and single-statement control braces: no unexpected differences. Lint, 122 unit tests, 37 disposable PostgreSQL tests, type checks, build, and diff checks passed. Updated AGENTS.md and usage documentation. Step 7 remains pending; no production changes or deployment.

- 2026-10-05: corrected the workflow to commit each completed, verified step. Steps 2–6 accumulated as uncommitted changes under the previous instruction and are being saved together as one verified v2 checkpoint; their original step boundaries are not reconstructed artificially. Subsequent steps receive individual commits. No push or deployment is authorised by this workflow change.

- 2026-10-05: workflow setup only. Confirmed `codex/v2` exists; reviewed the installed skill (one Markdown file); added repo instructions and this checklist. No application code, dependencies, production services, or databases changed.
- 2026-10-05: reconciled the canonical roadmap and Codex plan snapshot, checked the checklist against the agreed scope, and added the source-of-truth rule to AGENTS.md. Step 1 remains pending.

- 2026-10-05: step 1 complete. Baseline and final `yarn build` passed on local Node 24.19.0. `yarn test` passed 40 tests across five suites; `yarn test:types` passed. Jest/ts-jest are dev-only dependencies; no existing dependency versions changed. Tests mock the database connection, file logger, and Telegram boundary; loading pg/dotenv or attempting Telegram network calls fails the suite. No production source changes or testability refactors were needed. Docker's Node 18 runtime was not tested; runtime alignment belongs to step 2.
- 2026-10-05: step 2 complete locally. `yarn test` passed 79 tests across seven suites; `yarn test:types`, `yarn build`, and `git diff --check` passed. Added pure configuration validation, explicit `.env.dev` launchers, development bot/database identity checks, and certificate verification for remote PostgreSQL connections. Node 24 is declared in `.nvmrc`, package engines, and Dockerfile; no dependency versions changed. Compose configuration validated using placeholder settings, and the compiled development launcher rejected missing development identity settings even with inherited production mode. Secret environment files are excluded from Docker builds. Production Compose and deployment workflow remain unchanged; no live services were contacted. Docker image build/run remains unverified because the daemon is unavailable; live Neon and Telegram checks require separate development credentials. Changes remain uncommitted under the repository's no-auto-commit rule.
- 2026-10-05: step 3 complete. `yarn test` passed 80 unit tests across seven suites; `yarn test:integration` passed 10 tests against a disposable PostgreSQL 17 Docker container. `yarn test:types`, `yarn build`, and `git diff --check` passed. Verified fresh installation/replay, legacy data/ID/sequence preservation, existing constraints, concurrent runners, transactional failure rollback, edited/missing history rejection, pending migration detection, read-only startup validation, and the compiled development CLI without Telegram credentials. Native custom-format backup/restore preserved events, attendees/guests, admins, migration history, all three sequences, and tested foreign-key/unique constraints. Bot startup now checks migrations without schema writes. Development Compose uses a new PostgreSQL 17 volume; the old PostgreSQL 13 volume is retained. Added explicit host/Docker migration commands and Neon development setup/backup instructions. Docker image build and a network-disabled packaging smoke check passed, closing step 2's image-build gap; Compose validated with placeholders, and no disposable test containers remained. No new dependencies, live credentials, Neon resources, production databases, production Compose, or deployment workflow changes. Steps 2/3 remain uncommitted under the repository's no-auto-commit rule. Actual live migration/rollback remains step 11.

- 2026-10-05: step 4 complete locally. `yarn test` passed 102 unit tests across eight suites; `yarn test:integration` passed 14 tests in disposable PostgreSQL 17. Type checks, build, and diff checks passed. Migration 002 adds organisations, app-admin/org-admin roles, exact chat/topic destination bindings, and scoped event/message identity; migration 001 is unchanged. Legacy records and admin IDs remain intact without invented mappings or automatic role inheritance. Added private organisation/admin setup commands and current-chat/topic binding commands with Telegram permission checks and explicit privacy designation. Multiple destinations/purposes are supported; binding takeover and foreign destination IDs are rejected. Concurrent role changes preserve the last org-admin. Existing event commands require scoped admin access; replies/callbacks verify organisation/chat/topic/source identity, and scoped event writes propagate failures. Verified two-organisation isolation, topic routing, colliding message IDs, forged sources, cross-organisation writes, and role protection in real PostgreSQL; Telegram permissions and handlers use mocks. Removed the v2 startup's global 30-day deletion to retain history, and ordinary chat messages do not trigger destination lookups. Documented setup commands and groups/topics/private-chat support. No live Telegram/Neon resources or production deployment changes; manual development-chat verification remains pending. No new dependencies or commits. Transactional attendance/history remains step 5, and deleted-post recovery remains step 7.

- 2026-10-05: step 5 complete locally. `yarn test` passed 105 unit tests across nine suites; `yarn test:integration` passed 29 real PostgreSQL tests across two suites. Type checks, build, and diff checks passed. Migration 003 adds registered-user/manual-name uniqueness, guest-host integrity, positive capacity checks for new/updated rows, replay records, and retained attendance history. Replaced separate check/write attendance helpers with one event-locked transaction that rechecks organisation, source, and admin rights. Guests/manual players count toward capacity; capacity reductions share the event lock. Manual host removal also removes guests, while ambiguous names cause no deletion. Telegram bot/update keys make replay safe across restarts and backup restoration. Every changed participant has an actor/timestamp/snapshot history entry committed with attendance; no-op results do not create change history. Added private `/attendance_history` and `/cancellations` queries with cursor pagination, current Telegram visibility checks, and `/event_id` for admins. Verified final-place and duplicate-user races, guest replay, host-cancellation/guest-add races, manual capacity/removal, capacity reduction races, failed-history rollback, private/scoped history, and database constraints. Backup/restore now compares organisation and audit/replay tables; a dirty legacy migration fails without changing source records. Replaced mock-only attendance SQL assertions with real database outcome tests. Removed obsolete attendance mutation helpers and the unused destructive event-cleanup helper. No new dependencies, live Telegram/Neon calls, production changes, or commits. Telegram roster refresh ordering and persisted delivery recovery remain in steps 7/8; manual live checks still require development credentials.

- 2026-10-05: step 6 complete locally. `yarn test` passed 122 unit tests across 11 suites; `yarn test:integration` passed 37 PostgreSQL tests across three suites; type checks, build, and diff checks passed. Migration 004 adds saved venue records, organisation defaults/revisions, persisted actor-bound confirmation drafts, and event snapshots without changing migrations 001–003. Added `/event_settings`, `/event_defaults`, `/venue_save`, and `/event_preview` in configured admin destinations. Settings/venue/payment changes require an explicit preview confirmation; event values resolve explicit input > venue > organisation. Previews include exact registration/announcement topics, full text, payment details, and Toronto dates/times. Unknown or ambiguous venues, missing details, invalid/past dates, DST gaps/repeated times, foreign destinations, expired/stale drafts, revoked roles, and confirmation replay are rejected. Concurrent confirmations create exactly one event; failed persistence rolls back confirmation. Saved snapshots survive later defaults/venue changes. Backup/restore now preserves populated venue/configuration/draft records and confirms a pending draft after restoration. Added plain-text templates with bounded placeholders and escaped legacy event/description/attendee HTML. No sample roster is seeded. Commands use explicit JSON/date input; natural-language interpretation remains step 9. Confirmed structured events remain unpublished until step 7 connects publication; legacy `/event` remains available until that transition. No new dependencies, AI/Telegram/Neon calls, live changes, or commits. Manual development-chat checks remain pending.

## Known existing defects to address in later steps

These are source-review findings, not accepted behaviour or claims established by database integration tests. Add failing regression cases when implementing each fix.

- The previously recorded publication recovery and roster ordering defects are covered by step 8. Manual development-chat validation remains pending; local tests use mocked Telegram.

Real PostgreSQL coverage now verifies migrations, organisation isolation, attendance concurrency, history, and current constraints. Venue/draft behaviour is covered in step 6 and publication/deletion behaviour in step 7. Notification and automatic delivery-recovery behaviour is covered in step 8; live provider behaviour remains unverified.


## Checkpoint 8.1 schema assessment

Reviewed migrations 001–006 and actual attendance, draft, publication, notification,
history and recovery queries. The existing normalised ownership/attendance tables,
composite organisation foreign keys, guest-host constraint, event/update uniqueness,
retained audit rows and atomic delivery intents are appropriate for the expected small
workload. JSONB defaults/snapshots are appropriate for flexible settings; no speculative
GIN indexes, queues or schema rewrite are warranted. This is a correctness/query review,
not a high-load benchmark.

- **8.2:** publication `destination_id` and its organisation/chat/topic currently have
  separate foreign keys, allowing inconsistent destination tuples at the database level.
  Existing services validate ownership, but add one composite destination constraint.
- **8.2:** event dates exist only inside snapshots. Add typed start/end timestamps and
  an organisation/date index with browsing, backfilling only explicit stored instants.
  Keep legacy events without structured dates discoverable without guessing.
- **8.2:** audit operations retain actor IDs but not actor display snapshots; destinations
  retain configured labels but not group titles. Add the agreed names and event-card
  message mappings with the corresponding UI queries. History's existing scoped index
  and event/update uniqueness already support current lookups; adjust history indexes
  only for the new operation-based pagination.
- **8.3:** no personal-chat organisation/form state exists. Add bounded actor/chat-scoped
  state; do not overload destination bindings or mistake selected organisation for access.
- **8.4:** pin outcome/retry intent needs persistence alongside successful publication;
  it must never cause another send. Use the existing worker, not a new queue framework.
- **Migration rehearsal:** legacy event IDs use INTEGER while attendee references use
  BIGINT; legacy `created_at` has no timezone. These are not urgent low-load defects.
  Preserve compatibility and establish original timestamp semantics before conversion.
  Validate the existing NOT VALID capacity constraint after checking dirty legacy rows.
- Organisation/event locks intentionally serialise relevant mutations, including the
  bounded roster edit. This is acceptable for the current workload; do not introduce
  speculative distributed locks or remove authorisation/capacity protections.
- Current retry/event scans are acceptable at this volume. Evaluate a partial dirty-roster
  index and expired-draft retention when measured query volume or an actual cleanup
  operation warrants them; do not add timers that poll an idle Neon database.
