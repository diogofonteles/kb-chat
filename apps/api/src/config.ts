import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { z } from 'zod';

const expandHome = (path: string): string =>
  path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(path);

/**
 * Compose passes `NAME=` (or `${NAME:-}`) as an empty string: for the optional email
 * settings, blank means unset, so a deploy .env may leave the unused provider empty.
 */
const blankAsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

const csv = z
  .string()
  .transform((value) => value.split(',').map((item) => item.trim()))
  .pipe(z.array(z.string().min(1)));

/** The vault's worker (KBC-198): a token of its own, and the media library it leases from. */
function vaultWorkerIssues(
  config: {
    readonly KB_CHAT_VAULT_WORKER_TOKEN?: string | undefined;
    readonly KB_CHAT_MEDIA_WORKER_TOKEN?: string | undefined;
    readonly KB_CHAT_MEDIA: boolean;
  },
  context: z.RefinementCtx,
): void {
  const token = config.KB_CHAT_VAULT_WORKER_TOKEN;
  if (!token) return;
  const issue = (message: string) =>
    context.addIssue({
      code: 'custom',
      path: ['KB_CHAT_VAULT_WORKER_TOKEN'],
      message,
    });
  if (token === config.KB_CHAT_MEDIA_WORKER_TOKEN)
    issue(
      'The vault worker needs a token of its own, not the media worker one',
    );
  if (!config.KB_CHAT_MEDIA)
    issue('The vault worker leases from the media library: KB_CHAT_MEDIA=on');
}

export const configSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    /**
     * Interface the API listens on. Loopback by default (ADR 0005); the container sets
     * 0.0.0.0 so the reverse proxy on the private network reaches it (ADR 0010).
     */
    HOST: z.union([z.ipv4(), z.ipv6()]).default('127.0.0.1'),
    WEB_ORIGIN: z.url().default('http://localhost:4200'),
    ALLOWED_HOSTS: csv.default(['localhost', '127.0.0.1']),
    /**
     * Proxies whose X-Forwarded-For is trusted for request.ip (rate limits, ND-21), in
     * Fastify's trustProxy syntax (e.g. "uniquelocal"); unset trusts none.
     */
    TRUST_PROXY: z.string().min(1).optional(),
    KB_VAULT: z
      .string()
      .min(1)
      .default('~/dev/personal/hermetismo')
      .transform(expandHome),
    KB_BIN: z.string().min(1).default('kb'),
    QMD_BIN: z.string().min(1).default('qmd'),
    /**
     * The file install-index.sh --hot writes after swapping the QMD index (KBC-100 FR-5):
     * the API restarts only its `qmd mcp` and reads the catalog again. Default: in QMD's
     * cache folder, which the container mounts read-write.
     */
    KB_CHAT_INDEX_TRIGGER: z.string().min(1).optional(),
    /** How often the track documents' backstop runs (ADR 0035 §4: 10 minutes). */
    KB_CHAT_RECONCILE_MS: z.coerce
      .number()
      .int()
      .min(10)
      .max(24 * 60 * 60 * 1000)
      .default(10 * 60 * 1000),
    KB_CHAT_SEARCH: z.enum(['qmd', 'fixture']).default('qmd'),
    /** Topic opened by default; without it the web picks the largest topic. */
    KB_TOPIC: z.string().min(1).optional(),
    /** Searches per minute per client (local single user: generous, ND-22). */
    SEARCH_RATE_LIMIT: z.coerce.number().int().min(1).default(120),
    /** Research turns per minute per client: each may cost money (ND-22). */
    RESEARCH_RATE_LIMIT: z.coerce.number().int().min(1).default(20),
    /** Web search requests per minute per person (KBC-185): a large search is several. */
    WEB_SEARCH_RATE_LIMIT: z.coerce.number().int().min(1).default(60),
    /** Obsidian vault name for "Abrir no Obsidian"; default: the vault folder's name. */
    OBSIDIAN_VAULT: z.string().min(1).optional(),
    /** Paid provider key for the research agent; without it AI is disabled (LLM_NOT_CONFIGURED). */
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    /** Model of the research agent (needs tool calling); default deepseek/deepseek-v4-pro (ADR 0006). */
    KB_CHAT_MODEL: z.string().min(1).optional(),
    /** Model reasoning on each agent call; off by default (see OpenRouterAdapter). */
    KB_CHAT_REASONING: z
      .enum(['on', 'off'])
      .default('off')
      .transform((value) => value === 'on'),
    KB_CHAT_LLM: z.enum(['openrouter', 'stub']).default('openrouter'),
    /**
     * `local` restores ADR 0007's defaults for a person with no provider chosen (the Claude
     * CLI on PATH, then the env keys): the owner's Mac only. Off by default and refused in
     * production, which needs no AI key in .env (ADR 0016).
     */
    KB_CHAT_AI_DEFAULTS: z.enum(['off', 'local']).default('off'),
    /**
     * `1` when this API runs on the same Mac as the transcriber (development): masters get
     * "Ligar transcritor", which runs `launchctl kickstart` (KBC-114 BR-10). Refused hosted.
     */
    KB_CHAT_LOCAL_TRANSCRIBER: z
      .enum(['0', '1'])
      .default('0')
      .transform((value) => value === '1'),
    /**
     * Master key of the provider keys kept on disk (AES-256-GCM, ADR 0016): 32 random bytes in
     * base64 (`openssl rand -base64 32`). Required in production.
     */
    KB_CHAT_SECRETS_KEY: blankAsUnset(z.string().min(1).optional()),
    /** Per-token provider keys used while Settings do not set one (KBC-007 BR-4). */
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    OPENAI_API_KEY: z.string().min(1).optional(),
    /** Official CLIs for the subscriptions (KBC-007): a name looked up on PATH, or a path. */
    CLAUDE_BIN: z.string().min(1).default('claude'),
    CODEX_BIN: z.string().min(1).default('codex'),
    /**
     * The ChatGPT subscription through Codex stays off unless enabled: Codex cannot be
     * limited to the kb tools the way Claude Code is (ADR 0007).
     */
    KB_CHAT_CODEX: z
      .enum(['on', 'off'])
      .default('off')
      .transform((value) => value === 'on'),
    /**
     * The Codex sandbox runner (KBC-027, ADR 0020): Codex turns go there, never to a process
     * of this container. Required for Codex in production.
     */
    KB_CHAT_CODEX_RUNNER_URL: z.url().optional(),
    /** Addresses besides loopback the MCP endpoint answers (the Codex container), by token. */
    KB_CHAT_MCP_PEERS: csv.default([]),
    KB_CHAT_DAILY_CAP_USD: z.coerce.number().min(0).default(1),
    /** Tool steps of the exhaustive research profile (KBC-017, ADR 0013): a safety net. */
    KB_CHAT_EXHAUSTIVE_STEPS: z.coerce
      .number()
      .int()
      .min(10)
      .max(300)
      .default(80),
    /** Output tokens per model call of the exhaustive profile (long final answers). */
    KB_CHAT_EXHAUSTIVE_OUTPUT_TOKENS: z.coerce
      .number()
      .int()
      .min(2_000)
      .max(64_000)
      .default(16_000),
    /**
     * Model requests one exhaustive turn may make (KBC-030): planning, the sweep's batches
     * and the answer; past it the sweep stops and "Continuar varredura" resumes.
     */
    KB_CHAT_SWEEP_MAX_REQUESTS: z.coerce
      .number()
      .int()
      .min(10)
      .max(2_000)
      .default(250),
    /** Local state (spend ledger, usage log, settings). */
    KB_CHAT_STATE_DIR: z
      .string()
      .min(1)
      .default('~/.kb-chat')
      .transform(expandHome),
    /**
     * Google OAuth client id (public) of the "Entrar com Google" button (ADR 0008). The API
     * checks every ID token's audience against it; required to start the API (main).
     */
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    /** The owner's Google account: the first master, and the only one using subscriptions. */
    KB_CHAT_OWNER_EMAIL: z
      .email()
      .transform((email) => email.toLowerCase())
      .optional(),
    /** Sign-in attempts per minute per client. */
    AUTH_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
    /** `production` makes the API refuse to start without a real email provider (ADR 0011). */
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    /** Resend API key (secret) for one-time codes and access notices; empty → the API log (dev). */
    RESEND_API_KEY: blankAsUnset(z.string().min(1).optional()),
    /**
     * The sender. Resend: an address on a verified domain, "Nova Alexandria <nao-responda@example.com>".
     * SMTP: optional, default "Nova Alexandria <SMTP_USER>" (Gmail sends only as the account itself).
     */
    KB_CHAT_EMAIL_FROM: blankAsUnset(z.string().min(3).optional()),
    /** SMTP server of the free email path (KBC-015, ADR 0012): Gmail by default. */
    SMTP_HOST: blankAsUnset(z.string().min(1).default('smtp.gmail.com')),
    /** 465 speaks TLS from the start; any other port must offer STARTTLS. */
    SMTP_PORT: blankAsUnset(
      z.coerce.number().int().min(1).max(65535).default(465),
    ),
    /** The Gmail account that sends; set together with SMTP_PASSWORD. */
    SMTP_USER: blankAsUnset(z.email().optional()),
    /** Its app password (secret, myaccount.google.com/apppasswords); set with SMTP_USER. */
    SMTP_PASSWORD: blankAsUnset(z.string().min(1).optional()),
    /** SMS codes: off (default; no free provider for Brazil, ADR 0011) | log (development). */
    KB_CHAT_SMS: z.enum(['off', 'log']).default('off'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /**
     * The media library (phase 2, ADR 0022): off by default; with `on`, the API opens the
     * media database and refuses to start when it cannot (fail fast).
     */
    KB_CHAT_MEDIA: z
      .enum(['on', 'off'])
      .default('off')
      .transform((value) => value === 'on'),
    /** The media database and files: /data/media in production (ADR 0022). */
    KB_CHAT_MEDIA_DIR: z
      .string()
      .min(1)
      .default('~/.kb-chat-media')
      .transform(expandHome),
    /**
     * The media worker's token (secret, ADR 0022 §3): the API and the worker share it;
     * at least 32 characters (`openssl rand -base64 32`). Required with KB_CHAT_MEDIA=on.
     */
    KB_CHAT_MEDIA_WORKER_TOKEN: blankAsUnset(z.string().min(32).optional()),
    /**
     * The vault's writer on the server (KBC-198, ADR 0042; secret, `openssl rand -base64 32`):
     * set, the `vault-worker` service publishes into the vault and no paired transcriber may.
     */
    KB_CHAT_VAULT_WORKER_TOKEN: blankAsUnset(z.string().min(32).optional()),
    /** Media items created per minute per client, until the quotas of KBC-035. */
    MEDIA_CREATE_RATE_LIMIT: z.coerce.number().int().min(1).default(30),
    /** Documents a person may announce per minute (KBC-184): a folder has hundreds. */
    DOCUMENT_CREATE_RATE_LIMIT: z.coerce.number().int().min(1).default(300),
    /**
     * The model the app's AI proposes tracks with (KBC-067), on the house OpenRouter account
     * a master connected (ADR 0016); KBC-063 measured DeepSeek V4 Flash at US$ 0.005/h.
     */
    MEDIA_AI_MODEL: z.string().min(1).default('deepseek/deepseek-v4-flash'),
    /** The media monthly spend cap in US$ (ADR 0022 §7: US$ 10, owner 2026-10-28). */
    MEDIA_MONTHLY_CAP_USD: z.coerce.number().min(0).max(1000).default(10),
    /** The cap of one media AI run in US$ (ADR 0029, owner 2026-11-03: US$ 0.25). */
    MEDIA_AI_RUN_CAP_USD: z.coerce.number().min(0).max(100).default(0.25),
  })
  .superRefine((config, context) => {
    if (config.KB_CHAT_MEDIA && !config.KB_CHAT_MEDIA_WORKER_TOKEN)
      context.addIssue({
        code: 'custom',
        path: ['KB_CHAT_MEDIA_WORKER_TOKEN'],
        message:
          'KB_CHAT_MEDIA=on needs the media worker token: `openssl rand -base64 32`',
      });
    vaultWorkerIssues(config, context);
    // Half of the pair is a typo, not a choice: fail at boot in every environment.
    for (const [name, other] of [
      ['SMTP_USER', 'SMTP_PASSWORD'],
      ['SMTP_PASSWORD', 'SMTP_USER'],
    ] as const) {
      if (config[name] && !config[other])
        context.addIssue({
          code: 'custom',
          path: [other],
          message: `${name} is set without ${other}: set both or neither`,
        });
    }
  });

export type AppConfig = z.infer<typeof configSchema>;

interface SignInConfig {
  readonly GOOGLE_CLIENT_ID: string;
  readonly KB_CHAT_OWNER_EMAIL: string;
}

/** Sign-in is required (KBC-010): the API does not start without its two settings. */
export function assertSignInConfigured(
  config: AppConfig,
): asserts config is AppConfig & SignInConfig {
  const missing = (['GOOGLE_CLIENT_ID', 'KB_CHAT_OWNER_EMAIL'] as const).filter(
    (name) => !config[name],
  );
  if (missing.length > 0)
    throw new Error(
      `Sign-in is not configured: set ${missing.join(' and ')} in the repository's .env`,
    );
}

const LOOPBACK = new Set(['127.0.0.1', '::1']);

/** Production, or listening beyond loopback even when NODE_ENV was forgotten: fail closed. */
export const isHosted = (config: AppConfig): boolean =>
  config.NODE_ENV === 'production' || !LOOPBACK.has(config.HOST);

/**
 * Production picks no AI from the environment (ADR 0016): no env-key or CLI defaults, no
 * test stub, and the secrets key must be set (its format is checked when it is loaded).
 */
export function assertAiConfigured(config: AppConfig): void {
  if (!isHosted(config)) return;
  if (!config.KB_CHAT_SECRETS_KEY)
    throw new Error(
      'KB_CHAT_SECRETS_KEY is not set: generate it once with `openssl rand -base64 32` (docs/deploy/runbook.md)',
    );
  if (config.KB_CHAT_AI_DEFAULTS === 'local')
    throw new Error(
      'KB_CHAT_AI_DEFAULTS=local is for development: production chooses AI in the UI',
    );
  if (config.KB_CHAT_LLM === 'stub')
    throw new Error('KB_CHAT_LLM=stub is for tests: not in production');
  if (config.KB_CHAT_CODEX && !config.KB_CHAT_CODEX_RUNNER_URL)
    throw new Error(
      'KB_CHAT_CODEX=on runs Codex inside this container: production needs its sandbox, KB_CHAT_CODEX_RUNNER_URL (ADR 0020)',
    );
}

/** True when one email provider has everything it needs (ADR 0011, ADR 0012). */
function hasEmailProvider(config: AppConfig): boolean {
  const smtp = Boolean(config.SMTP_USER && config.SMTP_PASSWORD);
  const resend = Boolean(config.RESEND_API_KEY && config.KB_CHAT_EMAIL_FROM);
  return smtp || resend;
}

/**
 * Production sends real email (ADR 0011, ADR 0012): without Gmail SMTP or Resend the codes
 * would only reach the log, so the API does not start; the SMS log adapter is refused there
 * too.
 */
export function assertDeliveryConfigured(config: AppConfig): void {
  if (!isHosted(config)) return;
  if (!hasEmailProvider(config))
    throw new Error(
      'Email delivery is not configured for production: set SMTP_USER and SMTP_PASSWORD (Gmail), or RESEND_API_KEY and KB_CHAT_EMAIL_FROM',
    );
  if (config.KB_CHAT_SMS === 'log')
    throw new Error(
      'KB_CHAT_SMS=log writes codes to the log: not in production',
    );
}

/**
 * Starting the Mac's transcriber from the API only works on that Mac: production runs on the
 * VM, so the flag never boots there (KBC-114 BR-10).
 */
export function assertLocalTranscriber(config: AppConfig): void {
  if (config.KB_CHAT_LOCAL_TRANSCRIBER && isHosted(config))
    throw new Error(
      'KB_CHAT_LOCAL_TRANSCRIBER=1 is for an API on the same Mac as the transcriber: not hosted',
    );
}

/** Validates the environment once at boot; an invalid value stops the process. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid configuration: ${JSON.stringify(z.treeifyError(parsed.error))}`,
    );
  }
  return parsed.data;
}
