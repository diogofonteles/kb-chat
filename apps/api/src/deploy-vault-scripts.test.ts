/**
 * The scripts that move the vault's original to the server (KBC-198, ADR 0042), run against
 * temporary folders with fake docker, ssh, rsync, security and oci: nothing reaches a VM.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 20_000 });

const SCRIPTS = fileURLToPath(
  new URL('../../../deploy/scripts', import.meta.url),
);

interface Run {
  readonly code: number;
  readonly output: string;
}

function run(
  script: string,
  options: {
    args?: readonly string[];
    env: Record<string, string>;
    input?: string;
  },
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'bash',
      [join(SCRIPTS, script), ...(options.args ?? [])],
      {
        env: { ...process.env, ...options.env },
      },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, output }));
    child.stdin.end(options.input ?? '');
  });
}

async function fakeBin(dir: string, name: string, body: string) {
  const file = join(dir, name);
  await writeFile(file, `#!/usr/bin/env bash\n${body}\n`);
  await chmod(file, 0o755);
}

const read = (path: string) => readFile(path, 'utf8').catch(() => '');

/** A VM's /srv/kb-chat as root sees it: a vault, a running release, docker and install faked. */
async function aVm(env: string) {
  const root = await mkdtemp(join(tmpdir(), 'kbchat-vault-vm-'));
  const bin = join(root, 'bin');
  const log = join(root, 'calls.log');
  await mkdir(bin);
  await mkdir(join(root, 'vault'), { recursive: true });
  await mkdir(join(root, 'deploy'), { recursive: true });
  await writeFile(join(root, 'vault', 'kb.toml'), '');
  await writeFile(join(root, 'deploy', '.env'), env);
  await writeFile(join(root, 'deploy', 'release.env'), 'KB_CHAT_TAG=abc\n');
  await writeFile(join(root, 'deploy', 'compose.yml'), 'services: {}\n');
  await fakeBin(bin, 'id', `[ "$1" = -u ] && echo 0 || /usr/bin/id "$@"`);
  await fakeBin(bin, 'chown', `echo "chown $*" >>"${log}"`);
  // install -d [-o -g -m] dirs… | install -m mode src dst, without changing owners.
  await fakeBin(
    bin,
    'install',
    [
      'dirs=0; args=()',
      'while [ $# -gt 0 ]; do case "$1" in -d) dirs=1; shift ;; -o|-g|-m) shift 2 ;; *) args+=("$1"); shift ;; esac; done',
      'if [ "$dirs" = 1 ]; then mkdir -p "${args[@]}"; else cp "${args[0]}" "${args[1]}"; fi',
    ].join('\n'),
  );
  await fakeBin(
    bin,
    'docker',
    [
      `echo "docker $*" >>"${log}"`,
      'case "$*" in *"config --services"*) printf "api\\nvault-worker\\n" ;; esac',
      'case "$*" in *" up "*) [ -n "${FAKE_UP_FAILS:-}" ] && exit 1 ;; esac',
      'exit 0',
    ].join('\n'),
  );
  return {
    root,
    log,
    env: {
      KB_CHAT_ROOT: root,
      KB_CHAT_LOCKED: '1',
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    },
    envFile: join(root, 'deploy', '.env'),
    marker: join(root, 'vault', '.server-owns-vault'),
  };
}

describe('server-owns-vault.sh (KBC-198, ADR 0042)', () => {
  it('makes the VM the original: token, profile replaced (quotes off), folders, and the marker last', async () => {
    const vm = await aVm('KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES="codex,media"\n');

    const done = await run('server-owns-vault.sh', { env: vm.env });

    expect(done.code, done.output).toBe(0);
    const env = await read(vm.envFile);
    expect(env).toMatch(/^KB_CHAT_VAULT_WORKER_TOKEN=\S{32,}$/m);
    expect(env.match(/^COMPOSE_PROFILES=.*$/gm)).toEqual([
      'COMPOSE_PROFILES=codex,media,vault',
    ]);
    expect(done.output).not.toMatch(/KB_CHAT_VAULT_WORKER_TOKEN=\S/);
    expect(existsSync(vm.marker)).toBe(true);
    expect(existsSync(join(vm.root, 'vault-worker', 'tmp'))).toBe(true);
    expect(existsSync(join(vm.root, 'qmd', 'work', 'cache'))).toBe(true);
    expect(await read(vm.log)).toContain(
      `chown -R 10001:10001 ${vm.root}/vault`,
    );
    expect(await read(vm.log)).toMatch(
      /docker compose .* up -d --wait .*api vault-worker/,
    );
    expect(await read(join(vm.root, 'deploy', '.env.before-vault'))).toBe(
      'KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES="codex,media"\n',
    );
  });

  it('a second run changes nothing: the same token, one profile line', async () => {
    const vm = await aVm('KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES=media\n');
    await run('server-owns-vault.sh', { env: vm.env });
    const first = await read(vm.envFile);
    const again = await run('server-owns-vault.sh', { env: vm.env });
    expect(again.code, again.output).toBe(0);
    expect(await read(vm.envFile)).toBe(first);
  });

  it('refuses with the media library off, and changes nothing', async () => {
    const vm = await aVm('COMPOSE_PROFILES=codex\n');
    const done = await run('server-owns-vault.sh', { env: vm.env });
    expect(done.code).not.toBe(0);
    expect(done.output).toContain('KB_CHAT_MEDIA=on is needed');
    expect(await read(vm.envFile)).toBe('COMPOSE_PROFILES=codex\n');
    expect(existsSync(vm.marker)).toBe(false);
    expect(await read(vm.log)).not.toContain('chown');
  });

  it('when the API and the worker do not come up, .env goes back and there is no marker', async () => {
    const vm = await aVm('KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES=media\n');
    const done = await run('server-owns-vault.sh', {
      env: { ...vm.env, FAKE_UP_FAILS: '1' },
    });
    expect(done.code).not.toBe(0);
    expect(await read(vm.envFile)).toBe(
      'KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES=media\n',
    );
    expect(existsSync(vm.marker)).toBe(false);
  });

  it('review 2: a later run that fails puts back its own .env, never the one before the first', async () => {
    const vm = await aVm('KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES=media\n');
    await run('server-owns-vault.sh', { env: vm.env });
    await writeFile(
      vm.envFile,
      `${await read(vm.envFile)}KB_WORKER_OPENROUTER_API_KEY='k'\n`,
    );
    const before = await read(vm.envFile);
    const done = await run('server-owns-vault.sh', {
      env: { ...vm.env, FAKE_UP_FAILS: '1' },
    });
    expect(done.code).not.toBe(0);
    expect(await read(vm.envFile)).toBe(before);
  });

  it('QA-10: an --undo that fails says what is left, and keeps the marker', async () => {
    const vm = await aVm('KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES=media\n');
    await run('server-owns-vault.sh', { env: vm.env });
    const done = await run('server-owns-vault.sh', {
      args: ['--undo'],
      env: { ...vm.env, FAKE_UP_FAILS: '1' },
    });
    expect(done.code).not.toBe(0);
    expect(done.output).toContain('--undo stopped half way');
    expect(existsSync(vm.marker)).toBe(true);
  });

  it('--undo: the token and the profile go, the worker stops, the marker goes', async () => {
    const vm = await aVm('KB_CHAT_MEDIA=on\nCOMPOSE_PROFILES=media\n');
    await run('server-owns-vault.sh', { env: vm.env });
    const done = await run('server-owns-vault.sh', {
      args: ['--undo'],
      env: vm.env,
    });
    expect(done.code, done.output).toBe(0);
    const env = await read(vm.envFile);
    expect(env).not.toContain('KB_CHAT_VAULT_WORKER_TOKEN');
    expect(env.match(/^COMPOSE_PROFILES=.*$/gm)).toEqual([
      'COMPOSE_PROFILES=media',
    ]);
    expect(existsSync(vm.marker)).toBe(false);
    expect(await read(vm.log)).toMatch(/stop vault-worker/);
    // review 2: the Mac's sync writes as the SSH user again.
    expect(await read(vm.log)).toContain(
      `chown -R ubuntu:ubuntu ${vm.root}/vault`,
    );
  });
});

describe('push-kb-keys.sh (KBC-198)', () => {
  it("puts kb's keys in the VM's .env, quoted, through ssh's input only, never shown", async () => {
    const home = await mkdtemp(join(tmpdir(), 'kbchat-keys-'));
    const bin = join(home, 'bin');
    const log = join(home, 'calls.log');
    await mkdir(bin);
    await mkdir(join(home, 'vm', 'deploy'), { recursive: true });
    const envFile = join(home, 'vm', 'deploy', '.env');
    await writeFile(envFile, 'KEEP=1\nKB_WORKER_OPENROUTER_API_KEY=old\n');
    await fakeBin(
      bin,
      'security',
      [
        'name=""; while [ $# -gt 0 ]; do [ "$1" = -a ] && name="$2"; shift; done',
        'case "$name" in OPENROUTER_API_KEY) echo "sk-or-v1-s3cr\\$t" ;; FIRECRAWL_API_KEY) echo "fc-key" ;; *) exit 44 ;; esac',
      ].join('\n'),
    );
    // ssh host sudo bash -c <command>: the command runs here, its input passed on.
    await fakeBin(
      bin,
      'ssh',
      [
        `echo "ssh $*" >>"${log}"`,
        'shift; cmd="$*"; cmd="${cmd#sudo }"',
        'eval "$cmd"',
      ].join('\n'),
    );

    const done = await run('push-kb-keys.sh', {
      args: ['--host', 'ubuntu@vm'],
      env: {
        PATH: `${bin}:${process.env['PATH'] ?? ''}`,
        KB_CHAT_REMOTE_ROOT: join(home, 'vm'),
      },
    });

    expect(done.code, done.output).toBe(0);
    const env = await read(envFile);
    expect(env).toContain('KEEP=1\n');
    expect(env).toContain("KB_WORKER_OPENROUTER_API_KEY='sk-or-v1-s3cr$t'\n");
    expect(env).toContain("KB_WORKER_FIRECRAWL_API_KEY='fc-key'\n");
    expect(env).not.toContain('=old');
    expect(done.output).not.toContain('s3cr');
    expect(await read(log)).not.toContain('s3cr');
  });
});

describe('pull-vault.sh (KBC-198)', () => {
  it("only reads from the server, with sudo there, and --delete spares this Mac's _* folders", async () => {
    const home = await mkdtemp(join(tmpdir(), 'kbchat-pull-'));
    const bin = join(home, 'bin');
    const log = join(home, 'calls.log');
    await mkdir(bin);
    await fakeBin(
      bin,
      'rsync',
      `printf 'rsync' >>"${log}"; printf ' [%s]' "$@" >>"${log}"; echo >>"${log}"`,
    );
    const done = await run('pull-vault.sh', {
      args: ['--host', 'ubuntu@vm', '--vault', join(home, 'copy'), '--delete'],
      env: { PATH: `${bin}:${process.env['PATH'] ?? ''}` },
    });
    expect(done.code, done.output).toBe(0);
    const line = await read(log);
    expect(line).toContain('[--rsync-path=sudo rsync]');
    expect(line).toContain('[--delete]');
    expect(line).toContain('[--filter=P /_*/]');
    expect(line).toContain(
      `[ubuntu@vm:/srv/kb-chat/vault/] [${join(home, 'copy')}/]`,
    );
  });
});

/** A Mac with a vault, a QMD index and fakes, ready for sync-vault.sh --final. */
async function aMac() {
  const home = await mkdtemp(join(tmpdir(), 'kbchat-final-'));
  const bin = join(home, 'bin');
  const log = join(home, 'calls.log');
  const vault = join(home, 'vault');
  await mkdir(bin);
  await mkdir(join(vault, 'hermetismo', 'map'), { recursive: true });
  await writeFile(join(vault, 'kb.toml'), '');
  await writeFile(join(vault, 'hermetismo', 'topic.yaml'), 'title: H\n');
  await mkdir(join(home, '.cache', 'qmd'), { recursive: true });
  await writeFile(
    join(home, '.cache', 'qmd', 'index.sqlite'),
    'SQLite format 3\0',
  );
  await mkdir(join(home, '.config', 'qmd'), { recursive: true });
  await writeFile(
    join(home, '.config', 'qmd', 'index.yml'),
    `collections:\n  hermetismo:\n    path: ${vault}/hermetismo\n`,
  );
  const profiles = join(
    home,
    'Library',
    'Application Support',
    'nova-alexandria-transcriber',
  );
  await mkdir(profiles, { recursive: true });
  await fakeBin(
    bin,
    'ssh',
    [
      `echo "ssh $*" >>"${log}"`,
      'if [ "$2" = test ]; then exit 1; fi',
      'if [ "$2" = grep ]; then exit 0; fi',
    ].join('\n'),
  );
  await fakeBin(
    bin,
    'rsync',
    `printf 'rsync' >>"${log}"; printf ' [%s]' "$@" >>"${log}"; echo >>"${log}"`,
  );
  await fakeBin(
    bin,
    'sqlite3',
    `touch "$(echo "$2" | sed "s/.backup '\\(.*\\)'/\\1/")"`,
  );
  await fakeBin(
    bin,
    'kb-map',
    [
      `echo "kb-map $*" >>"${log}"`,
      'case "$3" in',
      '  hold) shift 3; out=""',
      '    while [ "$1" != "--" ]; do case "$1" in --busy-out) out="$2"; shift 2 ;; --wait) shift 2 ;; *) shift ;; esac; done',
      '    shift; printf "%s" "${FAKE_MAP_BUSY:-}" >"$out"; exec "$@" ;;',
      'esac',
    ].join('\n'),
  );
  return {
    home,
    log,
    vault,
    profiles,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      KB_VAULT: vault,
      KB_MAP: join(bin, 'kb-map'),
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    },
  };
}

describe('sync-vault.sh --final (KBC-198, review round 1)', () => {
  it("at the end, this Mac's profiles that synced to that host neither publish nor sync again", async () => {
    const mac = await aMac();
    const production = join(mac.profiles, 'config-producao.json');
    const local = join(mac.profiles, 'config.json');
    await writeFile(
      production,
      JSON.stringify({
        api_url: 'https://x',
        sync_host: 'ubuntu@vm',
        vault_path: mac.vault,
      }),
    );
    await writeFile(
      local,
      JSON.stringify({
        api_url: 'http://localhost:3000',
        vault_path: mac.vault,
      }),
    );

    const done = await run('sync-vault.sh', {
      args: ['--host', 'ubuntu@vm', '--hot', '--final'],
      env: mac.env,
    });

    expect(done.code, done.output).toBe(0);
    expect(JSON.parse(await read(production))).toEqual({
      api_url: 'https://x',
    });
    expect(JSON.parse(await read(local))).toEqual({
      api_url: 'http://localhost:3000',
      vault_path: mac.vault,
    });
  });

  it("review 2: the profile's LaunchAgent is written again without the vault", async () => {
    const mac = await aMac();
    await writeFile(
      join(mac.profiles, 'config-producao.json'),
      JSON.stringify({ sync_host: 'ubuntu@vm', vault_path: mac.vault }),
    );
    const agents = join(mac.home, 'Library', 'LaunchAgents');
    await mkdir(agents, { recursive: true });
    await writeFile(
      join(agents, 'br.com.nova-alexandria.transcriber.producao.plist'),
      '',
    );
    const transcriber = join(mac.home, 'bin', 'transcriber');
    await fakeBin(
      join(mac.home, 'bin'),
      'transcriber',
      `echo "transcriber $* vault=\${KB_CHAT_VAULT:-none}" >>"${mac.log}"`,
    );
    const done = await run('sync-vault.sh', {
      args: ['--host', 'ubuntu@vm', '--hot', '--final'],
      env: {
        ...mac.env,
        KB_TRANSCRIBER: transcriber,
        KB_CHAT_VAULT: mac.vault,
      },
    });
    expect(done.code, done.output).toBe(0);
    expect(await read(mac.log)).toContain(
      'transcriber --profile producao service install vault=none',
    );
  });

  it('review 2: says so when no profile here synced to that host', async () => {
    const mac = await aMac();
    const done = await run('sync-vault.sh', {
      args: ['--host', 'ubuntu@vm', '--hot', '--final'],
      env: mac.env,
    });
    expect(done.code, done.output).toBe(0);
    expect(done.output).toContain(
      'no transcriber profile here synced to ubuntu@vm',
    );
  });

  it('refuses while a map is being written, and sends nothing', async () => {
    const mac = await aMac();
    const done = await run('sync-vault.sh', {
      args: ['--host', 'ubuntu@vm', '--hot', '--final'],
      env: { ...mac.env, FAKE_MAP_BUSY: 'hermetismo' },
    });
    expect(done.code).not.toBe(0);
    expect(done.output).toContain('a map is being written');
    expect(await read(mac.log)).not.toContain('rsync');
  });

  it('refuses while a publication holds the vault, and sends nothing', async () => {
    const mac = await aMac();
    const holder: ChildProcess = spawn('python3', [
      '-c',
      'import fcntl,sys,time\nf=open(sys.argv[1],"a+")\nfcntl.flock(f,fcntl.LOCK_EX)\nprint("held",flush=True)\ntime.sleep(30)',
      join(mac.vault, '.kb-chat-publish.lock'),
    ]);
    await new Promise<void>((resolve) =>
      holder.stdout?.once('data', () => resolve()),
    );
    try {
      const done = await run('sync-vault.sh', {
        args: ['--host', 'ubuntu@vm', '--hot', '--final'],
        env: mac.env,
      });
      expect(done.code).not.toBe(0);
      expect(done.output).toContain('a publication is under way');
      expect(await read(mac.log)).not.toContain('rsync');
    } finally {
      holder.kill();
    }
  });
});

/** GNU tar's --listed-incremental: the VM's tar; macOS's bsdtar has none. */
const gnuTar = (() => {
  try {
    return execFileSync('tar', ['--version'], { encoding: 'utf8' }).includes(
      'GNU',
    );
  } catch {
    return false;
  }
})();
const hasFlock = (() => {
  try {
    execFileSync('flock', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!gnuTar || !hasFlock)(
  'backup-state.sh and the vault (KBC-198, AC-9)',
  () => {
    async function aBackupVm(options: { marker: boolean }) {
      const root = await mkdtemp(join(tmpdir(), 'kbchat-backup-'));
      const bin = join(root, 'bin');
      const log = join(root, 'calls.log');
      await mkdir(bin);
      await mkdir(join(root, 'state'), { recursive: true });
      await writeFile(join(root, 'state', 'people.json'), '[]');
      await mkdir(join(root, 'vault', 'hermetismo'), { recursive: true });
      await writeFile(join(root, 'vault', 'hermetismo', 'a.md'), '# A\n');
      if (options.marker)
        await writeFile(join(root, 'vault', '.server-owns-vault'), 'x');
      await mkdir(join(root, 'deploy'), { recursive: true });
      await writeFile(
        join(root, 'deploy', 'backup.env'),
        'BACKUP_BUCKET=b\nBACKUP_NAMESPACE=n\nBACKUP_AGE_RECIPIENT=age1x\n',
      );
      await fakeBin(
        bin,
        'age',
        [
          'out=""; in=""; while [ $# -gt 0 ]; do case "$1" in --output) out="$2"; shift 2 ;; --recipient) shift 2 ;; --encrypt) shift ;; *) in="$1"; shift ;; esac; done',
          'if [ -n "$in" ]; then cp "$in" "$out"; else cat >"$out"; fi',
        ].join('\n'),
      );
      await fakeBin(
        bin,
        'oci',
        [
          `echo "oci $*" >>"${log}"`,
          'case "$*" in *"--name vault/"*) [ -n "${FAKE_VAULT_PUT_FAILS:-}" ] && exit 1 ;; esac',
          'exit 0',
        ].join('\n'),
      );
      await fakeBin(
        bin,
        'install',
        '/usr/bin/install "$@" 2>/dev/null || touch "${@: -1}"',
      );
      return {
        root,
        log,
        record: join(root, 'deploy', 'vault-backup.snar'),
        env: {
          KB_CHAT_ROOT: root,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
        },
      };
    }

    it('without the marker the vault is not saved', async () => {
      const vm = await aBackupVm({ marker: false });
      const done = await run('backup-state.sh', { env: vm.env });
      expect(done.code, done.output).toBe(0);
      expect(await read(vm.log)).not.toContain('vault/');
    });

    it('saves the whole vault first, after the state, and keeps the record only after the upload', async () => {
      const vm = await aBackupVm({ marker: true });
      const done = await run('backup-state.sh', { env: vm.env });
      expect(done.code, done.output).toBe(0);
      const calls = (await read(vm.log)).split('\n').filter(Boolean);
      expect(calls[0]).toContain('--name state/');
      expect(calls[1]).toMatch(
        /--name vault\/kb-chat-vault-.*-(whole|changes)\.tar\.zst\.age/,
      );
      expect(existsSync(vm.record)).toBe(true);
    });

    it('a failed vault upload keeps the state saved, the record unchanged, and fails the run', async () => {
      const vm = await aBackupVm({ marker: true });
      const done = await run('backup-state.sh', {
        env: { ...vm.env, FAKE_VAULT_PUT_FAILS: '1' },
      });
      expect(done.code).not.toBe(0);
      expect(await read(vm.log)).toContain('--name state/');
      expect(existsSync(vm.record)).toBe(false);
    });
  },
);
