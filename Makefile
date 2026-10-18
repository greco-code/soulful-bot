# ============================================================================
# Production Commands
# ============================================================================

# Production activation is explicit; build/check never start Telegram polling.
up:
	@echo 'Use: bash scripts/release.sh deploy soulful-bot:COMMIT --activate (see docs/deployment.md)'
	@exit 1

build:
	bash scripts/release.sh build "$(IMAGE)"

check:
	bash scripts/release.sh check "$(IMAGE)"

down:
	bash scripts/release.sh stop "$(IMAGE)"

logs:
	bash scripts/release.sh logs "$(IMAGE)"

status:
	bash scripts/release.sh status "$(IMAGE)"

# ============================================================================
# Development Commands
# ============================================================================

# Start development containers (uses .env.dev)
dev:
	docker compose -f docker-compose.dev.yml --env-file .env.dev up -d --build

# Stop development containers
dev-down:
	docker compose -f docker-compose.dev.yml down

# Show development logs
dev-logs:
	docker logs -f soulful-bot-dev

# Show development container status
dev-status:
	@docker ps --filter "name=soulful.*dev"

# Explicit development migrations; no Telegram token is required.
dev-migrate:
	docker compose -f docker-compose.dev.yml --env-file .env.dev up -d --wait postgres
	docker compose -f docker-compose.dev.yml --env-file .env.dev run --build --rm --no-deps app node build/db/migrate.js

# ============================================================================
# Database Commands
# ============================================================================

# Connect to production database shell
db-shell:
	@echo 'Production uses Neon; use its SQL editor or a reviewed psql connection.'
	@exit 1

# Connect to development database shell
dev-db-shell:
	docker exec -it soulful-postgres-dev psql -U $(PGUSER) -d $(PGDATABASE)

# Reset development database
dev-db-reset:
	@make dev-down
	docker volume rm soulful-bot_my_pgdata_dev_v2 2>/dev/null || true
	@make dev-migrate
	@make dev

# ============================================================================
# Cleanup Commands
# ============================================================================

# Production resources are preserved; cleanup is never a release operation.
clean:
	@echo 'Production cleanup is disabled. See docs/deployment.md.'
	@exit 1

# Stop and remove development containers, networks, and volumes
dev-clean:
	docker compose -f docker-compose.dev.yml down -v

force-clean:
	@echo 'Cross-environment cleanup is disabled. Use scoped development commands.'
	@exit 1

# ============================================================================
# Help
# ============================================================================

help:
	@echo "Soulful Bot - Makefile Commands"
	@echo ""
	@echo "Production:"
	@echo "  Use docs/deployment.md for explicit activation"
	@echo "  make down IMAGE=soulful-bot:COMMIT - Stop v2 consumer"
	@echo "  make build IMAGE=soulful-bot:COMMIT - Build release without starting"
	@echo "  make logs IMAGE=soulful-bot:COMMIT - Show v2 logs"
	@echo "  make status IMAGE=soulful-bot:COMMIT - Show v2 status"
	@echo ""
	@echo "Development:"
	@echo "  make dev        - Start development containers (uses .env.dev)"
	@echo "  make dev-down   - Stop development containers"
	@echo "  make dev-logs   - Show development logs"
	@echo "  make dev-status - Show development container status"
	@echo "  make dev-migrate - Apply development database migrations"
	@echo ""
	@echo "Database:"
	@echo "  make db-shell      - Connect to production database shell"
	@echo "  make dev-db-shell  - Connect to development database shell"
	@echo "  make dev-db-reset  - Reset development database"
	@echo ""
	@echo "Cleanup:"
	@echo "  make check IMAGE=soulful-bot:COMMIT - Check configuration and database"
	@echo "  make dev-clean  - Stop and remove development containers/volumes"
	@echo "  Production cleanup commands are disabled"
	@echo ""
	@echo "  make help       - Show this help message"

.PHONY: up down build check logs status dev dev-down dev-logs dev-status dev-migrate db-shell dev-db-shell dev-db-reset clean dev-clean force-clean help
