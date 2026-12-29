# Prepare v2, test it, then switch

Keep the existing DigitalOcean server and old bot running. Switch only after the
October 25 event and George's explicit approval. Work through these stops in order.

## 1. Agent prepares the setup, then stops

Prepare ignored, mode-600 `.env.staging` and `.env.prod`. Reuse the existing test token,
Gemini settings and securely retrieved real token; leave only DATABASE_URL empty.
Prepare isolated staging/production release targets and repeatable club setup.
No live migration, consumer restart or deployment in this step.

**STOP: give George links to both local files and the next instructions.**

## 2. George creates the databases

1. Open Neon and create a project named **soulful-v2**, using PostgreSQL 17.
2. Name the initial branch **production**.
3. While it is empty, create a branch named **testing** from it.
4. Open **Connect**, select **testing**, and turn **Connection pooling off**.
   Paste its connection string between the quotes after `DATABASE_URL=` in `.env.staging`.
5. Repeat for **production**, using `.env.prod`.
6. Save both files and say **“The database URLs are ready.”**

Keep URLs in the files, not chat. No other settings need changing.
[Neon connection instructions](https://neon.com/docs/connect/connect-from-any-app).

**STOP until George confirms.**

## 3. Agent presets the club and deploys the test bot

Migrate and set up both databases. Verify distinct database endpoints and bot IDs before
any connection/start. Implement new-event default-venue selection in menus and AI:
High Park when omitted, explicit venue wins, existing-event edits retain their venue.
The default-venue column/seed is prepared in step 1; runtime selection is step 3.

**Organisation:** Soulful Mafclub. George is app admin. Organisation admins:

| Name | Telegram ID |
| --- | --- |
| George | 462255780 |
| Oleh Korolov | 241464217 |
| Anastasia Rodimushkina | 5017425358 |
| Anastasiia Koroleva | 8535279915 |

**Defaults:** $20 CAD; e-transfer to soulfulmafiaclubtoronto@gmail.com; 11–25 players;
Toronto time; approved “Записываемся!” copy without the Friday deadline.

| Venue | Hours | Parking |
| --- | --- | --- |
| **50 High Park Ave — default** | 5–10 pm | Паркинг в билдинге (пишите @alinka12110 ) |
| 90 Stadium Road | 6–11 pm | Паркинг в билдинге (пишите @George_vesper ) |

Deploy the tested image to staging on the existing host, leaving production stopped.
Stop any previous process using the test token first. Never stop the legacy real bot
here. Recover test destinations where possible and propose real registration,
announcement and administration destinations; ask only for missing mappings.
No legacy events/attendees or test messages/delivery jobs go into production.

**STOP: show George the test bot link and destination list to confirm/correct.**

## 4. George tests; agent finishes preparation

**George:**
1. Open the test bot and check the admins, venues and defaults.
2. Create an event without a venue: it should use High Park, 5–10 pm.
3. Publish only to the confirmed test chat. Try signup, adding a guest and cancellation.
4. Confirm the real groups/topics for registrations, announcements and administration.
5. Report problems, or say **“Testing is done.”**

**Agent:** fix issues; preset confirmed production destinations; verify real-bot
permissions using read-only calls. Verify setup reruns preserve later edits and create
no duplicates; production has no events/pending deliveries. Run unit/integration tests,
lint/types/build and image smoke checks, including menu/AI default-venue behaviour.
Retain the exact tested image. No production test messages.

**STOP: report “Ready to switch” and wait for George after the October 25 event.**

## 5. Agent switches after “Switch to v2”

Stop legacy and staging consumers. Start the same tested image using `.env.prod`
(real token, production database, approved destinations). Verify stable polling without
a test message. George opens the real menu to confirm the club.

If startup fails, stop v2. Restart legacy only if it is verified that v2 processed no
production changes; otherwise report first. Preserve the old container and database.
George does not need to change tokens manually.

## Agent commands and checks

A pull request runs checks and does not deploy. After those checks pass, a push to
`codex/v2` builds the image in GitHub Actions, loads it on the host, and deploys
only the staging target: container `soulful-bot-v2-staging`, env file `.env.staging`,
test bot, and staging database. That path migrates the staging database and does
not run club setup. It refuses to continue if the staging token or database matches
live v1 or v2 production, and it fails if the live v1 containers change.

Manual staging commands remain available from the reviewed checkout. Transfer the
two private env files securely to `~/soulful-bot-v2` on the host when deploying;
keep mode 600. Never print their contents. Do not push `main` to deploy staging.

```bash
IMAGE="soulful-bot:$(git rev-parse HEAD)"
RELEASE_TARGET=staging bash scripts/release.sh build "$IMAGE"
RELEASE_TARGET=staging bash scripts/release.sh migrate "$IMAGE" --production
RELEASE_TARGET=staging bash scripts/release.sh setup "$IMAGE" --production
RELEASE_TARGET=staging bash scripts/release.sh check "$IMAGE"
# Only at step 3, after stopping any other test-token consumer:
RELEASE_TARGET=staging bash scripts/release.sh deploy "$IMAGE" --activate
```

Use `RELEASE_TARGET=production` for production migration/setup/check. Never deploy
production before step 5. Both targets use production runtime validation; the flag
`--production` explicitly authorises offline database writes, not Telegram activation.
`setup` requires current migrations and an empty database; a completed setup reruns
as a no-op so later admin/default edits survive. It creates no destinations/events/jobs.

| Target | Default file | Compose project | Container |
| --- | --- | --- | --- |
| staging | .env.staging | soulful-v2-staging | soulful-bot-v2-staging |
| production | .env.prod | soulful-v2 | soulful-bot-v2 |

Use the matching target for `stop`, `status` and `logs`; these work without a valid env
file. Each target has its own `.release-TARGET.lock`. If a crash leaves a lock, verify
no release is running before removing that empty directory. Shell exports override
Compose env files: do not carry BOT_TOKEN/DATABASE_URL exports from another environment.

Local checks: `yarn lint`, `yarn test:types`, `yarn build`, `yarn test`,
`yarn test:integration`, `TEST_PG_VERSION=18 yarn test:integration`, and
`node scripts/test-deployment.cjs IMAGE` on both PostgreSQL versions. Smoke checks use
synthetic credentials and no external network. Never run the bot entrypoint for them.
