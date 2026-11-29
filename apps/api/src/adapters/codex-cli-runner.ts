import { chmod, copyFile, mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ResearchEvent } from '@kb-chat/contracts';
import { z } from 'zod';
import { KB_MCP_SERVER } from '../mcp/kb-mcp-server.js';
import type {
  ResearchInput,
  ResearchRunnerPort,
} from '../ports/research-runner.js';
import type { ResearchToolsFactory } from '../ports/research-tools.js';
import { cliFailureCode } from './claude-cli-runner.js';
import {
  CODEX_TOKEN_ENV,
  RUNNER_UNAVAILABLE,
  remoteCli,
} from './remote-cli.js';
import {
  runCliTurn,
  type CliDialect,
  type CliLine,
  type CliLaunch,
  type CliTurnOptions,
  type TurnAccess,
} from './cli-research-turn.js';
import { runCliSweepTurn } from './cli-sweep-turn.js';
import {
  readCodexDefaultModel,
  type CodexDefaultModel,
} from './codex-default-model.js';
import { subscriptionEnv } from './cli-process.js';
import {
  defaultSubscriptionPrompt,
  subscriptionTurnInput,
  type SubscriptionPrompt,
} from './subscription-prompt.js';

/**
 * `codex exec --json` events (Codex CLI ≥ 0.4x, per openai/codex#4525): thread.started,
 * turn.started, item.started/updated/completed (agent_message, reasoning, mcp_tool_call),
 * turn.completed with usage, turn.failed and error. Best effort: not installed here.
 */
const lineSchema = z.looseObject({
  type: z.string(),
  item: z
    .looseObject({ type: z.string(), text: z.string().optional() })
    .optional(),
  error: z.looseObject({ message: z.string().optional() }).optional(),
});

/** Maps one stdout line of `codex exec --json` (unknown lines: nothing). */
export function parseCodexLine(text: string): CliLine {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  const parsed = lineSchema.safeParse(json);
  if (!parsed.success) return {};
  const line = parsed.data;
  if (line.type === 'turn.completed') return { result: { ok: true } };
  // The sandbox runner did not run the turn: like a CLI that is not there (ADR 0020).
  if (line.type === RUNNER_UNAVAILABLE)
    return { result: { ok: false, code: 'CLI_MISSING' } };
  if (line.type === 'turn.failed')
    return {
      result: { ok: false, code: cliFailureCode(line.error?.message) },
    };
  const message =
    line.type === 'item.completed' && line.item?.type === 'agent_message'
      ? line.item.text
      : undefined;
  // Codex sends each message whole: one before a tool call is shown, then retracted when
  // the tool result arrives (ADR 0009).
  return message ? { text: `${message}\n\n` } : {};
}

/** Where Codex runs when it is sandboxed (ADR 0020). */
export interface CodexSandbox {
  /** The runner in the Codex container; it knows where the MCP endpoint is. */
  readonly url: string;
}

export interface CodexCliRunnerOptions extends Omit<CliTurnOptions, 'model'> {
  readonly model?: string;
  readonly tools?: ResearchToolsFactory;
  /** The research rules for a topic and profile; default: defaultSubscriptionPrompt. */
  readonly systemPrompt?: SubscriptionPrompt;
  /** Run every turn in the sandbox container (production); absent: a local process. */
  readonly runner?: CodexSandbox;
  readonly fetch?: typeof fetch;
  /**
   * Codex's own default model, for a pass with no model of its own (KBC-196): passed as
   * `--model` and named on the screen. Unknown or absent: Codex picks, and the turn says "codex".
   */
  readonly defaultModel?: CodexDefaultModel;
}

export { CODEX_TOKEN_ENV };

/**
 * Best-effort lock-down (ADR 0007, ADR 0020): the built-in tools Codex 0.164 lets us turn off,
 * no web search, no AGENTS.md, no history. Codex has no switch that turns off every built-in
 * tool and its set changes between versions, so the real boundary is the sandbox container.
 */
const CODEX_LOCKDOWN = [
  'features.shell_tool=false',
  'features.unified_exec=false',
  'features.view_image=false',
  'features.apply_patch_freeform=false',
  'features.browser_use=false',
  'features.browser_use_external=false',
  'features.in_app_browser=false',
  'features.computer_use=false',
  'features.apps=false',
  'features.plugins=false',
  'features.remote_plugin=false',
  'features.image_generation=false',
  'features.multi_agent=false',
  'features.memories=false',
  'web_search="disabled"',
  'project_doc_max_bytes=0',
  'history.persistence="none"',
] as const;

/** Read-only sandbox, no session kept, the kb tools over the turn's MCP endpoint. */
export function codexArgs(mcpUrl: string, model: string | undefined): string[] {
  const server = `mcp_servers.${KB_MCP_SERVER}`;
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    ...['--sandbox', 'read-only'],
    '--ephemeral',
    '--ignore-user-config',
    ...CODEX_LOCKDOWN.flatMap((setting) => ['-c', setting]),
    ...['-c', `${server}.url=${JSON.stringify(mcpUrl)}`],
    ...['-c', `${server}.bearer_token_env_var="${CODEX_TOKEN_ENV}"`],
    // "--model=x": a value can never be read as another flag.
    ...(model ? [`--model=${model}`] : []),
    // The prompt comes from stdin.
    '-',
  ];
}

const mtimeOf = async (path: string): Promise<number | null> =>
  stat(path).then(
    (info) => info.mtimeMs,
    () => null,
  );

/**
 * A CODEX_HOME of kb-chat's own (ADR 0007): the owner's ~/.codex/config.toml (other MCP
 * servers, profiles) is never loaded; only the login (auth.json) is copied in, again
 * whenever the owner's copy is newer (a fresh `codex login`).
 */
export async function privateCodexHome(
  workDir: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const home = join(workDir, 'home');
  await mkdir(home, { recursive: true, mode: 0o700 });
  const source = join(
    env.CODEX_HOME ?? join(env.HOME ?? homedir(), '.codex'),
    'auth.json',
  );
  const target = join(home, 'auth.json');
  const [sourceTime, targetTime] = await Promise.all([
    mtimeOf(source),
    mtimeOf(target),
  ]);
  if (sourceTime !== null && (targetTime === null || sourceTime > targetTime)) {
    await copyFile(source, target);
    await chmod(target, 0o600);
  }
  return home;
}

/**
 * Codex's default model read on the Mac (KBC-196): its private CODEX_HOME and only the
 * variables a turn gets (BR-7), never the API's keys.
 */
export async function localCodexDefaultModel(options: {
  readonly bin: string;
  readonly workDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<string | null> {
  const home = await privateCodexHome(options.workDir, options.env);
  return readCodexDefaultModel({
    bin: options.bin,
    cwd: options.workDir,
    env: { ...subscriptionEnv(options.env), CODEX_HOME: home },
  });
}

/** Research turns on the owner's ChatGPT plan through the Codex CLI (KBC-007 FR-4, BR-7). */
export class CodexCliRunner implements ResearchRunnerPort {
  readonly billing = 'subscription' as const;
  private readonly dialect: CliDialect;

  constructor(private readonly options: CodexCliRunnerOptions) {
    // Read ahead, so the first turn's `start` already names the model (KBC-196).
    if (options.model === undefined) void options.defaultModel?.get();
    const prompt = options.systemPrompt ?? defaultSubscriptionPrompt;
    this.dialect = {
      name: 'codex',
      launch: (access, input) => this.launch(access, input.model),
      // Codex has no system-prompt flag: the instructions lead the input.
      input: (input) =>
        input.override
          ? `${input.override.system}\n\n${input.override.input}`
          : `${prompt(input.topic, input.profile, input.canDeepen)}\n\n${subscriptionTurnInput(input.question, input.history, input.findings)}`,
      parse: parseCodexLine,
    };
  }

  /** Reads Codex's default before the turn's `start` names it (KBC-196 AC-1). */
  async resolveModel(): Promise<void> {
    await this.fallbackModel();
  }

  /** The chosen model, else Codex's default once read, else "codex" (KBC-196 BR-1, BR-2). */
  get model(): string {
    return this.options.model ?? this.options.defaultModel?.known() ?? 'codex';
  }

  configured(): boolean {
    return this.options.tools !== undefined;
  }

  private async launch(
    access: TurnAccess,
    model: string | undefined,
  ): Promise<CliLaunch> {
    const args = codexArgs(access.bearerUrl, model);
    // In the sandbox the runner builds the arguments and sets CODEX_HOME: only the model,
    // the input and the token travel (ADR 0020).
    if (this.options.runner)
      return { args, env: { [CODEX_TOKEN_ENV]: access.token }, model };
    const home = await privateCodexHome(this.options.workDir, this.options.env);
    return { args, env: { CODEX_HOME: home, [CODEX_TOKEN_ENV]: access.token } };
  }

  /**
   * The turn options: the sandbox's MCP address and spawn when Codex runs there, and Codex's
   * default in place of a model Settings left empty (the fast pass's and the deep one's).
   */
  private turnOptions(fallback: string | undefined): CliTurnOptions {
    const { runner, escalation } = this.options;
    const base = {
      ...this.options,
      model: this.options.model ?? fallback ?? this.model,
      ...(escalation && {
        escalation: { ...escalation, deep: escalation.deep ?? fallback },
      }),
    };
    return runner
      ? { ...base, spawn: remoteCli(runner.url, this.options.fetch) }
      : base;
  }

  /** Codex's default, asked only when a pass has no model; never fails the turn. */
  private async fallbackModel(): Promise<string | undefined> {
    const { model, escalation, defaultModel } = this.options;
    const needed =
      model === undefined || (escalation !== undefined && !escalation.deep);
    if (!needed || !defaultModel) return undefined;
    return (await defaultModel.get().catch(() => null)) ?? undefined;
  }

  async *run(input: ResearchInput): AsyncIterable<ResearchEvent> {
    const tools = this.options.tools?.(input.topic, input.view, input.tracks);
    if (!tools) {
      yield { type: 'error', code: 'LLM_NOT_CONFIGURED' };
      return;
    }
    if (input.signal.aborted) return;
    const run = input.profile === 'exhaustive' ? runCliSweepTurn : runCliTurn;
    const fallback = await this.fallbackModel();
    if (input.signal.aborted) return;
    yield* run(this.turnOptions(fallback), this.dialect, {
      ...input,
      tools,
      model: this.options.model ?? fallback,
    });
  }
}
