# transcriber

The Nova Alexandria transcriber (KBC-036, [ADR 0023](../../docs/adr/0023-transcription-pull-worker-on-the-owners-mac.md)):
a pull worker that runs on the owner's Mac. It leases `transcribe` jobs from the API over
HTTPS, downloads the job's 16 kHz FLAC, transcribes it with mlx-whisper large-v3-turbo,
Silero VAD and the term list in every chunk, and uploads the raw result. Nothing on the Mac
listens on the network. The parameters live in [`src/transcriber/config.py`](src/transcriber/config.py)
(bump `PARAMETERS_VERSION` when changing one).

## Setup (Apple silicon Mac)

```bash
brew install uv ffmpeg
uv sync --project tools/transcriber          # first run downloads the model (~1.6 GB) on first job
```

Pair in the app: **Configurações → Transcritores → Parear transcritor**. The token is shown
once. On the Mac, run the command the screen shows and paste the token when asked:

```bash
uv run --project tools/transcriber transcriber pair --api-url https://<app-origin>
```

The API URL must be `https://` (plain `http://` is accepted only for `localhost`), and the
worker never follows a redirect, so the token is never sent anywhere else. The token goes to
the macOS Keychain (service `nova-alexandria-transcriber`, written through `security -i`, so it
is never in a process's arguments), and the API URL
and name to `~/Library/Application Support/nova-alexandria-transcriber/config.json` (0600).
Alternatively set `KB_CHAT_TRANSCRIBER_TOKEN_FILE` to a file with mode 0600; never keep the
token in the repository. `KB_CHAT_API_URL` and `KB_CHAT_TRANSCRIBER_NAME` override the config.

## Separating voices (KBC-064)

The same worker separates the voices of a transcribed recording ("Voz 1", "Voz 2"…) when
the `diarize` extra is installed and the transcriber is marked **Separa vozes** in
Transcritores. The engine is [Senko](https://github.com/narcotic-sh/senko) (MIT, commit
`1bcb090`, CoreML on Apple silicon), the best measured on our Portuguese recordings
(`docs/research/2026-11-03-audio-editing-test-speakers.md`): a few seconds per hour of audio.

```bash
uv sync --project tools/transcriber --extra diarize
```

Only start, end and a voice name per turn go to the API (ADR 0029 §1). The engine's voice
centroids stay in memory, are used only to join voices down to the number a person
announced (or 10), and are dropped when the job ends; nothing is written to disk.
`transcriber run --no-diarize` keeps the worker to transcriptions. The engine sits behind
the `Diarizer` protocol in [`src/transcriber/diarize.py`](src/transcriber/diarize.py), so
pyannote `community-1` can come in as another engine (it needs a Hugging Face token).

## Voice profiles (KBC-071)

**Biometric data: off unless you turn it on, at both ends.** The worker handles voice prints only with the `voiceprint` extra (ECAPA, SpeechBrain), and the API gives prints only to a transcriber marked **Perfis de voz** in Transcritores, which starts unmarked.

```bash
uv sync --project tools/transcriber --extra diarize --extra voiceprint
```

The API sends a print only for a profile with a recorded consent, in the collection of the job, during the lease. Prints stay in memory and are never logged or written to disk. The main arrays are zeroed when the job ends; the JSON a print arrives in and the float list of an upload are plain Python objects, released but not zeroed. With no profile for the job's collection, no vector is computed at all. The worker uploads only the closest profile and the score per voice. `transcriber run --no-voice-profiles` keeps the worker out of it. The first job downloads the model weights once from Hugging Face; no audio or print goes there.

A revocation reaches a running job: each heartbeat (15 s) names the prints held, and the arrays are zeroed as soon as the API answers that one was revoked, without waiting for the job, which stops at the next batch. With no answer from the API for 40 s they are zeroed too. A separation then goes on without the comparison; a print job stops with nothing uploaded. A suspended Mac does this when it wakes.

The recipe is the one measured in KBC-063, not a calibrated one (threshold 0.4 at the API; margin 0.1 and at least 10 s of speech here, in `config.py`).

## Track documents in the collection (KBC-099)

**kb spends on the owner's key, under the media monthly cap.** Publishing is on by default (KBC-114): with a vault path (`transcriber pair --vault ~/dev/personal/hermetismo`, `service install --vault`, or `KB_CHAT_VAULT`) and `kb` on PATH, the worker asks for `kb-publish` jobs, and the API gives them to a transcriber marked **Publica no acervo** in Transcritores, which a new pairing is by default. `transcriber run --no-kb-publish` (or unmarking it in Transcritores) keeps a Mac out of it. A job carries a collection's rendered track documents; the worker takes `<vault>/.kb-chat-publish.lock`, writes each one under `<vault>/<collection>/raw/media/`, then runs `kb classify <collection>`, `kb link <collection>` and `kb index --topic <collection>`, each with `--budget` (what is left of the media monthly cap, at most US$ 0.50). A step that fails fails the job with kb's output; the files stay and the next job runs kb again. `transcriber run --no-kb-publish` keeps the worker out of it. The owner's `sync-vault.sh` takes the documents to production.

**The collection's folder is made here (KBC-114).** A collection created in the app has no
folder in the vault until its first document. Each `kb-publish` job carries the collection's
`title`, `domain` and `parent`; under the lock, before writing, the worker checks
`<vault>/<collection>/topic.yaml` and, only when it is missing, runs
`kb topic new <slug> <title> <domain>` (a sub-collection `parent/child` inside its parent's
folder, the parent first when it is missing too, as kb lays out `udv/palavra-do-mestre`). A
folder with `topic.yaml` is never scaffolded again; a folder without it, a slug that is not a
collection's, a parent that does not match or a path outside the vault fails the job with the
reason and writes nothing.

**Pending:** the commands follow ADR 0035 §3; the flags, the receipts' spend format and whether kb 0.0.12 classifies a file it did not ingest are checked by the owner's spike on a vault copy (it spends money). If it does not, the fallback is `kb ingest file --force` (ADR 0035 option 5).

## Documents and links sent from the app (KBC-149)

A Mac that publishes (above) also takes the documents and links people send from the app
(`doc-ingest` jobs, ADR 0040): no other marking. With `uv` on PATH and `tools/kb-map` next to
this tool, the worker asks for them with `kb-publish` and, under the same vault lock:

- a file (fetched from the API) or a web link goes through
  `uv run --project tools/kb-map --extra convert kb-map convert <collection> <file|url> --json`
  (Docling, MarkItDown, Firecrawl or Jina; the original kept in `raw/_originals/`; the Markdown
  handed to `kb ingest file`), then `kb classify`, `index`, `link`, `index`, then
  `kb-map sections --doc` when the collection has a map; the app is told each step and the
  result, or why it failed (the converter's or kb's words, for masters);
- a YouTube link has its audio downloaded with `yt-dlp` (when on PATH) and sent back to the
  API, where it becomes the sender's recording and follows the media path.

The first run installs the converters (Docling brings torch), once. An API from before
KBC-149 answers 400 to `doc-ingest`: the worker then stops asking for it until restarted.

## On the server: the vault's only writer (KBC-198, ADR 0042)

In production the vault's original is on the VM. The `vault-worker` service there runs `transcriber serve-vault`. It publishes track documents, converts and ingests what is sent from the app, keeps the collection maps current, and hands each new index to the API. It never transcribes. Everything comes from its container's environment:

- `KB_CHAT_API_URL` with `KB_CHAT_API_INTERNAL_HOSTS`;
- `KB_CHAT_TRANSCRIBER_TOKEN`, which is the API's `KB_CHAT_VAULT_WORKER_TOKEN`;
- `KB_CHAT_VAULT`, `KB_CHAT_LIVE_INDEX` and `KB_MAP_PROJECT`;
- kb's keys.

See `deploy/compose.yml` and runbook 7d. With the server holding the vault, no Mac may publish. A Mac that transcribes and has `yt-dlp` on PATH also asks for `link-audio`: it downloads the sound of recording links (the video sites refuse the VM) and writes no vault.

## The kb's AI keys (KBC-117)

`kb classify` and `kb link` need `OPENROUTER_API_KEY` (and read `ANTHROPIC_API_KEY` and
`OPENAI_API_KEY` when present). Under launchd no shell runs, so a key your `~/.zshrc` exports
never reaches kb. The transcriber gets them itself: `transcriber keys set` stores each one in
the macOS Keychain (service `nova-alexandria-transcriber-kb`, the variable's name as the
account), written through `security -i`, so the value is never in a process's arguments,
never echoed, logged or written to a file. The worker reads them when it starts and passes
them only in the environment of the `kb` it runs. A key the process already has wins.

```bash
uv run --project tools/transcriber transcriber keys set            # asks each one, no echo (Enter skips)
uv run --project tools/transcriber transcriber keys set --from-env # once: what this shell exports (~/.zshrc)
uv run --project tools/transcriber transcriber keys status         # where each one is; never its value
uv run --project tools/transcriber transcriber keys delete
```

`keys set` starts the service (`launchctl kickstart`, never `-k`) so it tells the app it can
publish again; a worker already running reads the Keychain again every 30 s while the key is
missing, and publishes once it is there. Without `OPENROUTER_API_KEY` the worker does not ask for `kb-publish` and its
status says why (`unavailable`: "chave da IA do kb ausente"); masters see it in Transcritores.
If kb still fails for a missing key, the job goes back as `not-configured`: it spends no
attempt (unless kb spent something first: then it counts), and this run stops asking for
`kb-publish`. An invalid or revoked key (the provider's 401) is a plain failure: those
documents come back with **Tentar de novo**. Documents that died of it before (four
failed runs, under **Falhou**) go back to the queue by themselves when a transcriber reports
it can publish; **Tentar de novo** in Transcritores → Falhou also takes one back. `service
install` still works with the keys only in the shell, and then says to run `keys set
--from-env` once.

## In the background (KBC-114)

The worker runs as a LaunchAgent, only when needed (the owner's rule: never on for nothing): launchd runs `transcriber run --exit-when-idle` once at login, with no `KeepAlive`; it drains the queue, waits 30 s for the next stage and exits (also after 3 lease errors in a row, or at once with a revoked token), telling the app it `stopped`. An API on the same Mac (`KB_CHAT_LOCAL_TRANSCRIBER=1`) starts it again with `launchctl kickstart` whenever a job waits. `transcriber pair` installs it.

```bash
uv run --project tools/transcriber transcriber service install --vault ~/dev/personal/hermetismo
uv run --project tools/transcriber transcriber service status
tail -f ~/Library/Logs/nova-alexandria-transcriber/service.log
uv run --project tools/transcriber transcriber service uninstall
```

`install` writes `~/Library/LaunchAgents/br.com.nova-alexandria.transcriber.plist` (label
`br.com.nova-alexandria.transcriber`, `RunAtLoad`, no `KeepAlive`, `ExitTimeOut` 300 s) and loads it
with `launchctl bootstrap gui/$UID`; installing again replaces it: it boots the old agent out,
waits until `launchctl print` no longer shows it (at most 10 s), bootstraps again after a
refusal (error 5 while launchd settles, 3 tries) and prints what `launchctl print` then says
(KBC-117), so "Carregado no launchd: sim" is only ever what launchd has. The plist runs this
checkout with `uv run --extra diarize --extra voiceprint` (`--extra` is repeatable and
replaces the default): `uv run` installs a missing extra by itself before the worker starts,
and the worker tells the app it is getting ready while the models load. The label is the one
the owner's Mac already runs; installing again updates that agent, and one left under the old
label (`com.nova-alexandria.transcriber`) is stopped and removed. It sets `KB_CHAT_VAULT` (from
`--vault`, which is also kept in the config, or the paired one) and a `PATH` with the folders
of `uv`, `kb` and `ffmpeg`. The token is never in it: it stays in the Keychain. `--no-load`
only writes the file. To restart it: `launchctl kickstart -k gui/$(id -u)/br.com.nova-alexandria.transcriber`.

The worker tells the app what it is doing (`POST /api/v1/media-worker/status`): idle, working
on a job (with its progress), waiting (the vault's lock held by another publication) or an
error, with its version, the last 10 jobs, counts since it started, the last error, the vault
path and kb's version. It sends it on every change and every 30 s; masters see it in
**Configurações → Transcritores** and where publishing is triggered.

## Run

```bash
uv run --project tools/transcriber transcriber run                  # until stopped
uv run --project tools/transcriber transcriber run --once           # at most one job
uv run --project tools/transcriber transcriber run --exit-when-idle # until the queue is empty
```

To keep it on in the background, install the macOS service (next section).

SIGTERM (launchctl bootout, Ctrl-C) stops between chunks without uploading; the job's lease
expires and the API puts it back in the queue. A track transcribed whole (under 40 % speech,
no VAD) is one call to the model, so the stop waits for it: the plist gives it 300 s
(`ExitTimeOut`) before launchd kills it.

## Revoke

Revoke the transcriber on the **Transcritores** screen. Its next call gets 401 and the log
says `Token revogado; pareie de novo.`; it keeps polling slowly and picks up a new token
once you pair again (no restart needed).

## Development

```bash
cd tools/transcriber
uv run ruff check && uv run ruff format --check && uv run pytest
```

Tests use a fake model and a fake API; the sung-track test (AC-3) runs the real Silero VAD
on a synthetic signal. With the `diarize` extra on a Mac, `test_senko_two_voices.py` runs
the real Senko on a conversation synthesized with `say` (skipped elsewhere).
