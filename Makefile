COMPOSE := docker compose -f deploy/docker-compose.yml --env-file deploy/.env

.PHONY: help up down restart logs ps test eval-search lint build deploy reauth

help: ## List commands
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

up: ## Start the stack
	$(COMPOSE) up -d --build

down: ## Stop the stack
	$(COMPOSE) down

restart: ## Restart one service: make restart s=lavalink
	$(COMPOSE) restart $(s)

logs: ## Tail logs (all, or one: make logs s=bot)
	$(COMPOSE) logs -f --tail=100 $(s)

ps: ## Show service status
	$(COMPOSE) ps

test: ## Run all unit tests
	cd services/bot && python -m pytest tests/ -q
	cd services/guardian && python -m pytest tests/ -q
	cd services/token-minter && python -m pytest tests/ -q

eval-search: ## Score the catalog's search on a fixed test set (calls OpenAI; needs OPENAI_API_KEY)
	cd services/bot && PYTHONPATH=src python -m evals.search_eval

lint: ## Ruff over all services
	ruff check services/bot services/guardian services/token-minter

build: ## Build all images without starting
	$(COMPOSE) build

lock: ## Re-resolve the pinned Python packages (changes files only; review, test, then deploy)
	./scripts/lock-deps.sh

deploy: ## Production deploy (run on the host)
	git pull origin master && $(COMPOSE) up -d --build

reauth: ## YouTube OAuth device flow for the v2 stack (playbook F2)
	./scripts/reauth-v2.sh
