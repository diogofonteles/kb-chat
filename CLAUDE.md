# CLAUDE.md

Operational facts only; decisions live in `docs/` (product, design, architecture and ADRs, backlog).

## Rules (reference)

- Harness goal routine: [`.claude/CLAUDE.devflow.md`](.claude/CLAUDE.devflow.md) (imported via `.claude/CLAUDE.md`)
- Package manager: **pnpm only** (never npm/yarn)
- Languages: chat and work artifacts (`docs/product`, `docs/design`, `docs/research`, `docs/backlog`, `work/`) in pt-BR; code, comments, commits, branches, file names and `docs/architecture`/`docs/adr` in English; UI text pt-BR via `$localize`/`i18n`
- Commits: Conventional Commits in English, no AI mentions
- Branches: `feature/*`, `fix/*`, `chore/*`, `docs/*` from updated `develop` → PR to `develop`; `develop → main` is the owner's release decision

## Architecture (reference)

- [`docs/architecture/overview.md`](docs/architecture/overview.md) — drivers, C4, modules, contracts, threat model
- ADRs: [`docs/adr/`](docs/adr/) — 0001 Nx/Angular/Fastify · 0002 QMD MCP search · 0003 frontmatter catalog · 0004 grounded AI answers · 0005 local-first auth seam (superseded) · 0006 research agent · 0007 AI providers and local settings · 0008 Google login and permissions · 0009 faster research (profiles, auto-escalation, streaming with retract) · 0010 production on OCI Always Free (Compose, Caddy) · 0011 access requests and one-time codes (Resend, SMS off) · 0012 Gmail SMTP as the free email provider · 0013 exhaustive research (grep-like tools, paging, filters, exhaustive profile, compaction) · 0014 research sub-agents (orchestrator, parallel workers) · 0015 authorship in the catalog, search contract and research tools (Mestre Laércio × other authors) · 0016 the house AI plan, the AI access policy, no AI defaults in production · 0017 AI keys sealed at rest (`KB_CHAT_SECRETS_KEY`) · 0018 one's own AI (Gemini, OpenRouter on free models by OAuth, guided setup) · 0019 the owner lends his Claude subscription to chosen people · 0020 Codex runs in a sandbox container, through a runner · 0021 the exhaustive profile's app-driven sweep and coverage measured by the app · 0030 authors per collection in the app's state, with one main author · 0032 voice prints in sealed files outside the database and the backup, and a permission that comes with the master role · 0033 resumable uploads: the tus core on the item, the file's hash in the browser · 0035 transcribed tracks become kb documents in the vault (written on the Mac, classified, linked and indexed by kb), cited with the player (supersedes 0024 §4) · 0037 learning from transcript corrections: rules with context applied to new versions on the API, learned terms appended to the term list (supersedes 0034 amendment 9) · 0038 media moves from the Mac to production by a verified, incremental import (package, ledger, nothing deleted, levels fail closed) · 0039 the collection map: a compiled wiki over the raw sources by `tools/kb-map` on the Mac (sections, subject tree, dossiers as wiki articles), proved complete by `kb-map check` before every sync, kept current on every insert (`kb-map update`/`add`, kb-publish, doc-ingest) and backfilled (`kb-map backfill`) · 0040 from a source to `raw/`: `kb-map convert`/`reconvert` (Docling, MarkItDown, Firecrawl/Jina), originals kept in `raw/_originals/<sha256>`, provenance in the frontmatter, "Ver original"; documents and links sent from the app through a doc-ingest job on the publishing Mac · 0041 adding content from one page (inclusions with a ceiling, folders, recordings from links and lists, a web search that goes on and never repeats), documents before recordings on the Mac · 0042 the server holds the vault's original: one `vault-worker` on the VM publishes, converts, ingests, maps and indexes (`transcriber serve-vault`, `KB_CHAT_VAULT_WORKER_TOKEN`); the Mac only transcribes and downloads recording links (`link-audio`); `sync-vault.sh` refuses after `--final`, `pull-vault.sh` makes a copy
- Screens: [`docs/design/screens.md`](docs/design/screens.md) (T10: request access, code sign-in) · Backlog: [`docs/backlog/README.md`](docs/backlog/README.md)

## Stack

- `libs/contracts` — zod schemas shared by api and web (`@kb-chat/contracts`)
- `apps/api` — Fastify 5 + zod; reads the kb vault read-only, searches through a long-lived `qmd mcp` (fallback: `kb search`)
- `apps/web` — Angular 21 standalone, zoneless, signals + `httpResource`
- `e2e` — Playwright against the API on `apps/api/test/fixtures/vault` (in-process index)

## Run

Node: the exact version in [`.nvmrc`](.nvmrc) (`nvm use`); the media library needs SQLite with FTS5, which Node 22.13 lacks. `pnpm gates` and `pnpm e2e` check it first ([`tools/check-node.mjs`](tools/check-node.mjs)).

```bash
pnpm install
pnpm dev:api     # http://127.0.0.1:3000/health (reads the root .env; KB_VAULT default ~/dev/personal/hermetismo)
pnpm dev:web     # http://localhost:4200 (proxies /api to :3000)
```

Variables: [`.env.example`](.env.example), loaded from the repository root `.env` (gitignored). `GOOGLE_CLIENT_ID` and `KB_CHAT_OWNER_EMAIL` are required: sign-in with Google is mandatory (KBC-010, ADR 0008), and Google only accepts the button on the client's authorized origins (`http://localhost:4200`). A git worktree has no `.env`: copy the main checkout's. Access requests and one-time code sign-in (KBC-014, ADR 0011/0012) send email through Gmail SMTP with an app password (`SMTP_USER`, `SMTP_PASSWORD`; `SMTP_HOST`/`SMTP_PORT` default `smtp.gmail.com`/465) or, without that pair, Resend (`RESEND_API_KEY`, `KB_CHAT_EMAIL_FROM`); with neither the codes are printed in the API log (development only). With `NODE_ENV=production` the API refuses to start without one complete provider, and half of the SMTP pair stops it in any environment. SMS is off (`KB_CHAT_SMS=off`; `log` for development). The AI provider is chosen in ⚙ Configurações (KBC-007, ADR 0007); a master lends the app's AI in "IA da aplicação" (KBC-022, ADR 0016). With nothing chosen, the old local defaults (the Claude subscription when `claude` is on PATH, then `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) apply only with `KB_CHAT_AI_DEFAULTS=local` in `.env` (refused in production). The Mac transcriber runs in the background as a LaunchAgent (`uv run --project tools/transcriber transcriber service install --vault <vault>`, KBC-114); `KB_CHAT_LOCAL_TRANSCRIBER=1` (development, API on the same Mac; refused hosted) lets masters start it from the app. AI keys on disk are sealed with `KB_CHAT_SECRETS_KEY` (base64, 32 bytes; locally, without it, `<KB_CHAT_STATE_DIR>/secrets.key` is created once).

## Deploy (production, ADR 0010)

- Production only: one OCI Always Free A1 VM (2 OCPU, 12 GB); the Mac is staging. Merge to `main` (the owner's decision) runs [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml): arm64 images in GHCR tagged by SHA, SSH deploy, smoke, automatic rollback.
- Files: [`deploy/`](deploy/) (compose, Caddyfile, cloud-init, scripts, `oci/` provisioning), `apps/api/Dockerfile`, `apps/web/Dockerfile`. Step by step: [`docs/deploy/runbook.md`](docs/deploy/runbook.md).
- The vault's original is on the VM (`/srv/kb-chat/vault`, ADR 0042): only the `vault-worker` service writes it (profile `vault`, the API image with `transcriber serve-vault`); its keys are `KB_WORKER_*` in the VM's `.env` (`deploy/scripts/push-kb-keys.sh`). Never sync a vault from the Mac to production.
- Local image smoke (ports 8080/8443; fixture vault indexed by QMD in the container, see the runbook):

```bash
docker build -f apps/api/Dockerfile -t kb-chat-api:local . && docker build -f apps/web/Dockerfile -t kb-chat-web:local .
KB_CHAT_TAG=local KB_CHAT_REGISTRY=docker.io/library KB_CHAT_DOMAIN=localhost KB_CHAT_DATA=<dir> HTTP_PORT=8080 HTTPS_PORT=8443 \
  WEB_ORIGIN=https://localhost:8443 GOOGLE_CLIENT_ID=<id> KB_CHAT_OWNER_EMAIL=<email> KB_CHAT_SECRETS_KEY="$(openssl rand -base64 32)" \
  SMTP_USER=smoke@example.com SMTP_PASSWORD=unused docker compose -f deploy/compose.yml up -d --wait
SMOKE_INSECURE=1 deploy/scripts/smoke.sh https://localhost:8443
```

## Quality

Gates and E2E wait their turn in one queue per machine, across worktrees ([`tools/heavy.sh`](tools/heavy.sh); `KBC_HEAVY_SKIP=1` skips it, CI skips by itself). Test runs keep their temp files out of the system temp directory, and a heavy run needs free disk: the rule and its limits are in the header of [`tools/heavy.sh`](tools/heavy.sh); a test config that does not go through it calls [`tools/test-temp.mjs`](tools/test-temp.mjs). On a pull request into `develop`, CI runs what the changed paths touch and reports in the `CI verdict` check ([`tools/ci/select-jobs.mjs`](tools/ci/select-jobs.mjs): the rule table, and `--explain [--base main] <path>...` to ask); `push` to `develop` and `main` runs everything. WebKit (the media WebKit shards) runs only on `push` to `develop`/`main` and on pull requests into `main`: a pull request into `develop` runs Chromium and Google Chrome, and the verdict passes without the WebKit shards (KBC-169).

```bash
pnpm gates                                  # lint, typecheck, test, build, format:check (coverage floor 80%)
pnpm tutorial:screenshots                   # regenerates the /tutorial pictures (KBC-032, README)
pnpm e2e                                    # Playwright, ports 3117/4317 (KBC_E2E_API_PORT/KBC_E2E_WEB_PORT to move them), desktop 1440 + mobile 390
pnpm --filter @kb-chat/api latency          # p95 per search mode against a running API (Q1/Q2)
pnpm --filter @kb-chat/api exec tsx src/scripts/media-search-latency.ts   # media search p95 on 2,000 h of synthetic transcripts (KBC-039 NFR-1, ≤ 150 ms; KBC-096 NFR-1: the library search over tracks, ≤ 400 ms)
(cd tools/transcriber && uv run ruff check && uv run ruff format --check && uv run pytest)   # the Mac transcriber (KBC-036, Python with uv)
(cd tools/kb-map && uv run ruff check && uv run ruff format --check && uv run pytest)   # the collection map (KBC-139–143, ADR 0039; fake provider, never a model)
pnpm --filter @kb-chat/api exec tsx src/scripts/transcript-calibration.ts <raw-dir>   # post-filter and confidence over raw transcripts (manual, ADR 0023)
KBC_NFR_STRICT=1 pnpm --filter @kb-chat/api exec vitest run src/modules/access-levels/people-levels-scale.test.ts   # people's levels in bulk: 500 people ≤ 1 s, one write of people.json (KBC-109 NFR-1; the gates hold it to 5 s)
pnpm --filter @kb-chat/api exec tsx src/scripts/levels-recall.ts   # recall@10 and p95 of the adaptive budget per visible share (KBC-111 FR-3); --qmd <index> [--qmd-bin <patched qmd>] for the real QMD, see the header
```
