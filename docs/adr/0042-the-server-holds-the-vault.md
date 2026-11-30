# 0042 — The server holds the vault's original: one worker on the VM publishes, converts, ingests, maps and indexes; the Mac only transcribes and downloads recording links

- Status: accepted (2026-11-30, KBC-198, the owner's decision: "o original deve ser o servidor, sempre")
- Amends: [0010](0010-deploy-oracle-cloud-always-free.md) (the vault is written on the VM, by one service, and backed up; the Mac no longer syncs it), [0035](0035-tracks-as-kb-documents.md) §3 and §9 (track documents are published on the VM; the index goes to the API on the same machine), [0039](0039-collection-map.md) §1, §8 and §12 (kb-map runs on the VM; there is no sync for `kb-map check` to guard), [0040](0040-source-conversion-and-document-uploads.md) §1 and §10 (conversion and doc-ingest run on the VM), [0041](0041-adding-content-from-one-page.md) §4 and §6 (recording links are downloaded by a paired transcriber, documents by the VM)
- Keeps: Q7 (the API never writes the vault: its mount stays read-only), [0017](0017-ai-keys-sealed-at-rest.md) (kb's keys never pass through the API; the house key is never handed out), [0031](0031-processing-location-per-step.md) (transcription, voices and voice prints still need a paired computer until phase 3)
- Drivers: the owner's requests of 2026-11-30 ("todo o processamento de arquivos inseridos (ingest, classificação, links do LLM Wiki, mapa) … sem usar nada do mac local, usando somente a estrutura do servidor"; "o original deve ser o servidor, sempre")

## Context

Until now the vault's original lived on the owner's Mac. A paired transcriber marked "Publica no acervo" did all the writing there: it published track documents, converted and ingested the documents sent from the app, kept the collection maps current and rebuilt the QMD index. Then `sync-vault.sh` copied the vault and the index to the VM with rsync. With the Mac asleep, nothing sent from the app entered the collection. And once anything else wrote on the VM, the next rsync with `--delete` would have undone it.

What was measured or read on 2026-11-30:

- The VM has 2 OCPUs, 11 GiB of RAM (about 1 GiB in use), 36 GB free on the root disk and 39 GB free on the data volume.
- `kb` 0.0.12 and `qmd` 2.8.3 already run in the API image on linux/arm64.
- The vault weighs 3.8 GB on the Mac, and 1.1 GB once compressed (without Whisper's models).
- YouTube refuses `yt-dlp` from the VM's address ("Sign in to confirm you're not a bot").

## Decision

1. **The VM's `/srv/kb-chat/vault` is the original.** `server-owns-vault.sh` makes the move once, as root:
   - the vault becomes the app's (uid 10001);
   - it creates the worker's folders, its token and the `vault` profile;
   - it writes the marker `vault/.server-owns-vault`, owned by root.

   `sync-vault.sh --final` is the last sync. It sends the maps as they are, without the check, together with kb's work folders (`_extract`, `_convert`, `_duplicates`, `_tools`), then runs `server-owns-vault.sh`. From then on `sync-vault.sh` refuses before it sends anything. For a copy on the Mac there is `pull-vault.sh` (read-only, by `sudo rsync`). A copy on the Mac never goes back to the server.
2. **One writer: the `vault-worker` service.** It runs the API image with another command, `transcriber serve-vault`:
   - It is the only container that mounts `/vault` read-write; the API keeps `:ro`.
   - It runs the transcriber's publishing side with no transcription model (no mlx, Senko or ECAPA): `kb-publish`, doc-ingest of documents, pages, folders and accepted refusals, removals (KBC-187), and the map's idle rounds (`kb-map update`/`backfill`).
   - Under the same vault lock (`.kb-chat-publish.lock`) it runs `kb-map convert`, which uses Docling on CPU (torch and torchvision from PyTorch's CPU index on Linux), MarkItDown, and LibreOffice for `.doc`/`.odt`/`.rtf` where macOS has `textutil`.
   - It also runs `kb classify`/`index`/`link`, then `kb index --embed=false` and `qmd embed -c`.
   - Python, uv, kb-map, the transcriber and yt-dlp live under `/opt`, built in the `vault-tools` stage from `tools/` only, so the API's own layers are unchanged.
3. **Its identity is a paired transcriber made from the environment.** `KB_CHAT_VAULT_WORKER_TOKEN` (32+ characters, not the media worker's) makes the API save, at start, the transcriber `server-vault` ("Servidor"). That transcriber has the kinds `['kb-publish']` and its token keyed by HMAC; a new token replaces the old one. With it set:
   - no other transcriber keeps or may get "Publica no acervo" (409);
   - the screen can neither change nor revoke it;
   - presence, waking and the masters' status work as for any paired transcriber.
4. **Recording links go to a computer that transcribes.** A doc-ingest lease takes only documents. Recordings and lists are leased through a new kind, `link-audio`, by a paired transcriber that transcribes and has yt-dlp. That transcriber downloads the sound (or reads the list) and gives it back, without touching any vault. The job itself stays a doc-ingest job. Its transcription needs that computer anyway (ADR 0031).
5. **The index goes to the API on the same machine.** The worker keeps a working index of its own in `qmd/work`, which the API never opens; the first run starts it as a copy of the API's. After a change, at most every two minutes and between jobs, a SQLite backup copy goes into `qmd/cache/index-<time>.sqlite` and the protocol of `install-index.sh --hot` follows:
   - `index.sqlite` is relinked to the copy by one rename;
   - the trigger names the copy;
   - the API answers in `.ack`.

   Without the answer in 60 s the link, the config and the trigger go back to the previous index. The result is reported as the old sync's was ("Última atualização do acervo na busca").
6. **The map is written where it is read.** The API reads `map/status.json` from the live vault, so `kb-map check` no longer gates a transfer. It stays the tool's own proof, run by hand or in a backfill.
7. **kb's keys come from the VM's `.env`.** `KB_WORKER_OPENROUTER_API_KEY`, `KB_WORKER_FIRECRAWL_API_KEY` and `KB_WORKER_JINA_API_KEY` reach only the worker's environment. `push-kb-keys.sh` carries them from the Mac's Keychain on ssh's standard input, never in an argument or the output. kb's spend still comes out of the media month, as before.
8. **The vault is backed up with the state.** It goes into an encrypted archive of its own: whole on Sundays, or when there is no record of the last one, and only the changes on other days (`tar --listed-incremental`). Thirty days of a 1.1 GB vault stay inside the free 20 GB.
9. **Room.** The worker is capped at 4 GB and 1.5 CPUs; the API's cap drops from 8 GB to 6 GB (it uses under 1 GB). Its state, caches, Docling's models and work files live in `/srv/kb-chat/vault-worker`, never in memory.

## Options considered

1. **One worker on the VM, the vault's only writer (chosen).** It needs no machine at home, keeps one writer and one lock, and reuses the tested publishing code and the hot swap.
2. **Write in the API itself.** That breaks Q7 and puts kb's keys, Docling's memory and long CPU work into the process that answers people.
3. **Keep the Mac as the writer and sync more often.** This is what the owner asked to stop.
4. **Let the worker write the API's open index in place.** A long embed would compete with searches on the same file; a copy and a swap never do.
5. **Download YouTube on the VM with cookies or a residential proxy.** Cookies put the owner's Google account at risk, and a proxy costs money. The Mac already has to transcribe what it downloads.

## Consequences

- Documents, pages and folders sent from the app enter the collection with the Mac off. A recording still needs a computer that transcribes, as before.
- The image grows by Python, Docling with torch on CPU, and LibreOffice Writer. Their layers change only when `tools/` does.
- The VM does the CPU work of OCR. A long scanned PDF takes minutes there, not seconds; NFR-1 of KBC-149 (≤ 15 min for 100 pages) is measured in production.
- kb's terminal reviews (`kb review`, `tree-review.md`) run on the VM, in the worker's container: runbook 7d gives the commands.
- A rebuilt VM gets its vault back from the backup (runbook 11, 12); a copy on the Mac is only a fallback.
- Revisit when: the VM's memory or disk runs short with the worker on; Oracle's shape changes; phase 3 brings transcription to the server.
- Compliance:
  - API tests: the server transcriber (AC-1, AC-2), lease scopes (AC-3, AC-4), and `sync-vault.sh` refusing and `--final` (AC-8);
  - transcriber tests: publish-only kinds, the environment's token and keys, `link-audio` on the Mac, and the index install with its rollback (AC-5 to AC-7);
  - kb-map test: LibreOffice on Linux;
  - the image's own build check (`transcriber serve-vault --help`).
