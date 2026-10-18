# Deploy Soulful Bot v2

## Decision and scope

Keep **DigitalOcean Droplet + Docker Compose + Neon**. One polling process needs a
persistent host, not a public web endpoint. Reuse the existing Droplet if it has capacity;
a separate directory/project/container keeps preparation independent of the legacy bot.
Do not run two consumers with the same Telegram token. No Kubernetes, reverse proxy,
domain, inbound application port or hosting migration is needed.

A managed worker platform is a possible alternative if you want to stop maintaining a
VM, but it adds a hosting migration and does not remove database, token or cutover checks.
Start with the existing provider. For a new host, 2 GiB RAM is a conservative starting
estimate for building locally, not a measured minimum; inspect build/runtime usage before
resizing. This guide does not quote unverified pricing.

Preparation is implemented on `codex/v2`. The existing legacy installation/database must
remain intact. The new Compose project is `soulful-v2`, container `soulful-bot-v2`.
The production image runs as `node`, contains compiled code/migrations, and has bounded logs.
Development uses the separate Docker `development` target.

## Release plan

1. Verify tests and build a tagged image without starting Telegram.
2. Provision a fresh production Neon database and save production secrets on the host.
3. Explicitly migrate that fresh database and run read-only readiness checks.
4. Complete the remaining development Telegram acceptance scenarios yourself.
5. During an approved cutover, stop the old consumer, then explicitly activate v2.
6. Observe successful polling and real user flows; preserve both databases and image tags.

Steps 1–3 never run the bot entrypoint. Activation can consume queued updates, send
messages and recover pending deliveries immediately. Do not activate merely to test
credentials. This preparation task does not authorise a Telegram-message smoke test.

## 1. Verify locally

From the repository on Node 24 with Docker running:

```bash
yarn install --frozen-lockfile
yarn lint
yarn test:types
yarn build
yarn test
yarn test:integration
TEST_PG_VERSION=18 yarn test:integration
docker build --target production -t soulful-bot:local-check .
node scripts/test-deployment.cjs soulful-bot:local-check
TEST_PG_VERSION=18 node scripts/test-deployment.cjs soulful-bot:local-check
```

The image smoke test starts disposable PostgreSQL with `--network none`; the app's
one-off commands share only its loopback network. It checks non-root execution, writable
logs, exclusion of secrets/source/dev tools, refusal before migration, the explicit
production flag, migration replay, and final database readiness. It never executes
`build/index.js`. Only its own disposable container is removed afterwards.

The `Verify deployment` GitHub workflow repeats these checks without production secrets.
Passing this is not live Telegram/Gemini acceptance.

## 2. Prepare the host

Use the existing Droplet's console to inspect capacity and the legacy consumer:

```bash
docker version
docker compose version
free -h
df -h
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'
```

Record the legacy container/service name, startup mechanism and database location
privately. Do not stop it yet. Never paste `docker inspect` environment output into a
chat or logs. If the old bot runs through systemd/PM2 instead of Docker, record that
service's exact stop/start commands before cutover.

If a new host is needed, create a Docker Droplet from DigitalOcean's
[Docker image](https://docs.digitalocean.com/products/marketplace/catalog/docker/).
Use an SSH key, restrict inbound SSH to your administration IP (and your chosen CI
access path), enable host security updates and DigitalOcean monitoring. Allow outbound
HTTPS for Telegram/Gemini and TCP 5432 to Neon; no inbound app/database port is needed.
Confirm Docker starts on boot. Docker access is effectively root access: protect the
SSH key accordingly. A GitHub-hosted runner also needs an allowed SSH network path;
if your firewall only permits your own IP, use the manual SSH procedure below.

Prepare a separate checkout, leaving the legacy directory alone:

```bash
git clone git@github.com:greco-code/soulful-bot.git ~/soulful-bot-v2
cd ~/soulful-bot-v2
git fetch origin codex/v2
git checkout --detach YOUR_REVIEWED_COMMIT_SHA
```

Replace `YOUR_REVIEWED_COMMIT_SHA` with the reviewed, pushed v2 commit. It must exist
on the remote first. For this public repository, HTTPS cloning is also available if the
host lacks a GitHub SSH key. Do not merge into `main` just to prepare the host.
This task leaves local commits unpushed; review and push `codex/v2` when ready to share.

## 3. Create fresh production settings

In Neon, create a **new empty project/database** for production, preferably near the
Droplet. Do not create it by branching populated development data. Select PostgreSQL
17 or 18, both covered by the tests. Record the exact project/branch/database and direct
hostname. Set a suitable restore-history window in Neon and confirm the selected plan
supports your recovery needs; retained history is not indefinite backup. Use Neon's
[connection guidance](https://neon.com/docs/connect/connect-from-any-app) to copy a
**direct**, TLS-enabled connection URL (without `-pooler` in the hostname).

The application uses a bounded pg pool and session-level timeout configuration; use
the same direct endpoint for migration and runtime. Keep development and production
credentials distinct. Existing legacy database rows and chat bindings are not imported.

On the host:

```bash
cd ~/soulful-bot-v2
umask 077
cp .env.prod.example .env.prod
chmod 600 .env.prod
nano .env.prod
```

Fill every `REPLACE_...` value and the Neon URL. `ADMIN_ID` is your numeric Telegram
**user** ID, not the bot ID. Use the intended production bot token and Gemini key.
The model must be one supported in `src/config/config.ts`; the template preserves the
current project default. Quote values as shown, especially passwords containing `$`.
Do not commit this file, put secrets in command arguments, or run shell tracing.
Do not `source` this file: Compose parses it. Run release commands from a clean shell
without exported BOT_TOKEN/DATABASE_URL/etc., since shell variables override env files.

No code reads your local `.env.dev` during production preparation. There is no bundled
production secret and no need to upload the environment file to GitHub.

## 4. Build, initialise and check without starting the bot

On the host, at the reviewed commit, use its full SHA as the release tag:

```bash
cd ~/soulful-bot-v2
RELEASE_SHA=$(git rev-parse HEAD)
IMAGE="soulful-bot:$RELEASE_SHA"
bash scripts/release.sh build "$IMAGE"
bash scripts/release.sh migrate "$IMAGE" --production
bash scripts/release.sh check "$IMAGE"
```

Review that `.env.prod` points to the fresh production database **before** migrating.
Migration is explicit, transactional and replay-safe; deployment never migrates
implicitly. A successful check prints current migrations and active timeout settings.
Build validates configuration offline. Check/migrate use only the database and do not
bootstrap admins, contact Telegram or start polling. App-admin bootstrap happens at
activation; organisation/venue/destination setup is done through the bot afterwards.

Do not reuse a release tag for different source, rebuild a retained rollback image, or
prune old images during release. Capture the previous v2 image, if one exists:

```bash
docker inspect -f '{{.Config.Image}} {{.Image}}' soulful-bot-v2
```

For later schema changes, review compatibility and the Neon recovery point first.
There are no automatic down migrations. The current guard rejects an older image when
its migration history does not match the database, rather than guessing compatibility.

## 5. Manual Telegram acceptance and cutover

Before production, use only the dedicated development bot and approved test chats to
finish the outstanding scenarios in `docs/v2-implementation.md`: menu/navigation,
permissions, exact topic routing, publication/signup/guest/cancellation/history,
AI interpretation/confirmation, missing-message behaviour and pin/restart recovery.
The operator must perform these because they send/edit messages.

At a planned cutover:

1. Confirm no active legacy signup needs to continue unchanged. The fresh v2 database
   cannot manage old event posts. Handle any participant communication/old buttons
   manually; do not delete legacy records or messages as part of these scripts.
2. Record the legacy restart command and preserve its directory, image and database.
3. Stop the **exact recorded legacy consumer** with its supervisor. For a Docker
   consumer, `docker stop EXACT_LEGACY_CONTAINER` preserves the container/data. Check
   it is stopped and cannot be restarted by another deployment during this window.
4. Activate v2 from the prepared checkout:

```bash
bash scripts/release.sh deploy "$IMAGE" --activate
bash scripts/release.sh status "$IMAGE"
bash scripts/release.sh logs "$IMAGE"
```

The flag acknowledges the old consumer is stopped. The script cannot detect another
consumer on a different machine. It validates config and database before replacement,
uses the existing image without rebuilding/pulling, and waits for successful polling
plus 20 seconds of stable observations. It rejects restart/exit, polling failure and
shutdown. On activation failure, it stops the new consumer and returns failure.

Using your production admin account, open `/menu`, create the organisation, set its
admins/venue/defaults, and bind the reviewed chats/topics. Recheck exact production
IDs and permissions; never copy development bindings by assumption. Confirm the
intended registrations, announcements and admin/notification destinations before
publishing anything. Start with an operator-approved production acceptance event.

## 6. Observe and recover

During release and the following day, inspect status/logs, Docker restarts, host RAM/disk,
Neon connections/compute/storage, authentication errors and Gemini quota/errors. Use
`/publication_status EVENT_ID` for delivery outcomes. Do not blindly retry uncertain
sends. The startup gate is not continuous uptime monitoring; configure host monitoring
and an operator review of bot responsiveness. Routine logs are bounded, but images can
accumulate. Retain the current and known-good rollback tags; review disk cleanup later.

Stop, status and log commands work even if `.env.prod` is missing or invalid.
To stop v2 without removing anything:

```bash
bash scripts/release.sh stop "$IMAGE"
```

To recover a previous **v2** image with the same compatible database/environment:

```bash
PREVIOUS_IMAGE='soulful-bot:PREVIOUS_REVIEWED_SHA'
bash scripts/release.sh check "$PREVIOUS_IMAGE"
bash scripts/release.sh deploy "$PREVIOUS_IMAGE" --activate
```

This preserves schema/data and uses the retained image. If checks fail, keep the bot
stopped and investigate; do not force a schema downgrade. For a Neon recovery, restore
to a separate recovery branch, inspect it, and explicitly choose the connection only
after deciding how to reconcile any later writes. Never restore over a live database
blindly. If v2 accepted writes or sent messages, reverting to the legacy bot requires
manual reconciliation: legacy cannot manage v2 events. Stop v2 before any legacy restart.

Concurrent release commands refuse while `.release.lock` exists. If a process crashed,
confirm no release is running, then remove only that empty lock directory with
`rmdir .release.lock`. Do not bypass an active release lock.

## 7. Optional manual GitHub deployment

Manual SSH is sufficient for the first cutover. `.github/workflows/deploy.yml` remains
manual-only and main-only, in `~/soulful-bot-v2`; v2 pushes cannot activate production.
Only after an approved promotion to main and first cutover should it be used. The
workflow deploys the exact dispatched main SHA, uses the same script, and never migrates.
Do not dispatch a historical main version carrying the old deployment workflow.

In GitHub → repository Settings → Environments → `production`:

1. The preparation created `production` with `greco-code` as required reviewer and
   only the `main` branch allowed. Self-review is enabled for solo manual releases.
   Confirm these controls are still present before release.
2. Confirm `DO_SERVER_IP` and `DO_SSH_KEY` refer to the intended host; repository-level
   secrets can be inherited. Existing names alone do not prove their values work.
3. Add `DO_KNOWN_HOSTS` containing the trusted host public key. Obtain the Ed25519
   public key through DigitalOcean's trusted console:
   `cat /etc/ssh/ssh_host_ed25519_key.pub`. Format the secret as
   `SERVER_IP ssh-ed25519 PUBLIC_KEY`. Do not trust an unauthenticated scan alone.
4. Confirm root SSH is the intended deployment account (the workflow currently uses
   it), that the host can fetch the repository, and that `.env.prod` is present there.
5. Use Actions → Deploy to DigitalOcean → Run workflow on `main`, then review/approve
   the production environment job. A failed preflight must not be bypassed.

At preparation time, repository secrets included `DO_SERVER_IP` and `DO_SSH_KEY` from
2024; their values are not readable through GitHub. The existing `soulful-bot` environment
was preserved. A protected `production` environment was created; `DO_KNOWN_HOSTS`
remains missing. No secrets were changed and no workflow was dispatched. Legacy PG* repository secrets are not used
by the new host-based environment; leave them intact until legacy retirement is approved.

## References

- [Docker Compose production deployment](https://docs.docker.com/compose/how-tos/production/)
- [DigitalOcean Docker Droplet](https://docs.digitalocean.com/products/marketplace/catalog/docker/)
- [Neon connection strings](https://neon.com/docs/connect/connect-from-any-app)
