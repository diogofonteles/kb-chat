# 0039 — The collection map: a compiled wiki over kb's raw sources, written by `tools/kb-map` on the owner's Mac and proved complete by code before every sync

- Status: proposed (2026-11-16, KBC-139, KBC-140, KBC-141, KBC-142, KBC-143; the decisions are the recommended defaults of the analysis, and the owner can change them)
- Amends: [0010](0010-deploy-oracle-cloud-always-free.md) (`sync-vault.sh` checks the map before it sends it), [0003](0003-facets-from-frontmatter-catalog.md) (the wiki gets pages the catalog does not serve yet: `wiki/subjects`, `wiki/entities`)
- Keeps: Q7 (the API never writes to the vault), [0015](0015-authorship-in-catalog-and-tool-contracts.md) (`author_group` stays the owner's key; the map keeps Mestre Laércio's teaching apart from other authors'), [0035](0035-tracks-as-kb-documents.md) (a track is a document like a text; its `[m:ss]` anchors are its cut points), [0004](0004-grounded-answers-single-llm-call.md) (every compiled sentence cites its sections)
- Drivers: the owner's requests of 2026-11-16 (complete and correct answers from the Deep profile; follow the LLM Wiki pattern; keep the map current on every insert); [`docs/research/2026-11-16-complete-answers-deep.md`](../research/2026-11-16-complete-answers-deep.md) §2a, §3 and §4; [`docs/research/2026-11-16-source-to-raw.md`](../research/2026-11-16-source-to-raw.md)

## Context

The Deep profile decides at question time what to search and read, with a 15-step budget. In the Hermetismo collection (2,957 sources, 128 MB) completeness therefore depends on luck. kb classifies whole documents only, so a chapter inside a 255 KB book has no label of its own. Its 39 concepts are stubs, and one of them tags 66 % of the collection. The vault's `AGENTS.md` says it follows Karpathy's LLM Wiki pattern (immutable raw sources, a wiki the model compiles and keeps current, a schema, `index.md` and `log.md`, and the ingest/query/lint cycle). In practice it has only the structure: kb leaves the writing of articles to an agent ("Articles are still written by the agent"), and none has been written. kb's code is not on this machine, and kb owns the frontmatter keys it writes (`summary`, `concepts`, `related`, `affects`, `criterion`, `aliases`, ...).

## Decision

1. **A tool of this repository, run on the Mac.** `tools/kb-map` is Python run with uv, like `tools/transcriber`. It reads what kb writes and compiles the wiki. Only the Mac writes the map (KBC-139 BR-4). The API reads it later (KBC-144) and never writes it.

2. **Two layers, each with its owner.**
   - The **machine layer** is `<topic>/map/` and belongs to kb-map alone; kb only reads it:
     - `sections/<doc id>.json`, the sections of one source;
     - `tree.json`, the nodes and every section's placement;
     - `owner-edits.json`, the owner's fixed corrections;
     - `tree-review.md`, the owner's review file;
     - `review-queue.json`, what waits for a person;
     - `dossiers/<node>.json`, the exact section set and the aspects of each node;
     - `entities.json`, the exact section set of each entity page;
     - `affects.json`, the wiki pages each source supports.
   - The **readable layer** is the wiki, with these pages:
     - `<topic>/wiki/concepts/*.md`, kb's stubs, which become the roots' articles;
     - `<topic>/wiki/subjects/*.md`, one article per non-root node;
     - `<topic>/wiki/entities/*.md`, one page per author, figure, work or place;
     - `<topic>/index.md`, the generated catalog by category, one line per page with its section and source counts, which the agent reads first.

   Sections, propositions and the tree stay in JSON: they are data for code and checks, not pages for kb or QMD.

3. **What kb-map may write in the vault, and nothing else:**
   - Anything under `<topic>/map/`.
   - New pages in `wiki/subjects/`, `wiki/entities/` and `index.md`, created with kb's article keys (`title`, `type`, `stage`, `domain`, `tags`, `created`, `updated`, `sources`) and the marker key `kb_map`.
   - An existing page only when it is kb's untouched stub (`stage: stub`) or carries `kb_map`, and never one with `locked: true`. In that page kb-map replaces only the keys it owns (`stage: compiled`, `updated`, `sources`, `kb_map`, `kb_map_node`, `kb_map_entity`), line by line. Every other frontmatter line (kb's `criterion`, `aliases` and relations, the owner's keys) stays byte for byte, and the body is rewritten. Any other page is refused and reported.
   - New entries at the end of `<topic>/log.md`, kb's append-only log, in kb's format (`## [date] map | ...` for sections, tree and corrections; `## [date] compile | ...` for dossiers).
   - Never the sources (`raw/` is immutable, as the pattern requires), never `topic.yaml`, `AGENTS.md`, kb's index pages or kb's state.

4. **Sections (KBC-139).**
   - **Cut points.** The splitter cuts each body into blocks with no gap and no overlap. A Markdown heading is a block of its own and opens a unit, so a section never crosses a heading; KBC-148's structured Markdown makes these the chapters. A paragraph opening with `[m:ss]`/`[h:mm:ss]` is a block, with its time and its `**Speaker:**` label: a transcribed track is treated exactly like a text, cut at its anchors instead of its headings. Any other paragraph is a block, which is the fallback for plain text.
   - **The model's part.** Units are grouped into windows of at most 16,000 characters. For each window the model chooses which block edges to use and annotates each section with `context`, `propositions[]` (each with its `speaker`), `entities[]`, `speaker` and `status` (`ok` or `fora-do-mapa` with a `reason`).
   - **Validation.** The code checks that positions sit on block edges inside the window, that coverage runs contiguously from the window's first to its last character, and that every heading starts a section. It retries once; after a second failure the document goes to the review queue and nothing is written for it.
   - **Positions.** They are counted the way `read_document` counts them: UTF-16 units in the NFC body after the frontmatter.
   - **Authorship.** A speaker's group is the document's `author_group` when the speaker is its author, `mestre-laercio` for his names, and `outros-autores` for anyone else.
   - **Incremental.** A source whose body hash and extractor version did not change is never sent again.

5. **Providers and budget.**
   - **OpenRouter is the default.** It uses kb's own model from `kb.toml` `[generation]` (`model`, with `fallback_model` in OpenRouter's `models` list). The key comes from the environment or from the Keychain item `transcriber keys set` stores (service `nova-alexandria-transcriber-kb`, KBC-117). It is read with fixed arguments, used only in the request header, and never printed, logged, written or put in any argv.
   - **The subscriptions are alternatives.** The Claude Code CLI (`claude -p`) and Codex (`codex exec`) get the prompt on stdin and run in an empty temporary folder.
   - **The hard budget.** `--max-usd` refuses a call whose projected cost (the cost per character seen so far, plus 50 %) would pass the ceiling. A run therefore passes it by at most its first call. The run stops with exit 3 and keeps what it saved, and running again resumes. Codex reports no cost, so the budget cannot limit it.
   - **Tests** use a scripted fake provider and never reach a model, the network or the Keychain.

6. **The tree (KBC-140).**
   - **Building it.** The roots are kb's concepts. Subjects below them come from the model grouping the sections' propositions, and each subject gets a name, a description, a criterion and synonyms. A node holds 3 to 300 sections: a larger node is split, a smaller one is merged into its largest sibling unless the owner pinned it.
   - **Placement.** Each section is placed in one or more nodes. A section that fits none goes to review (`a-revisar`) on the nearest node, and a new-node proposal enters the queue.
   - **Stable ids.** Ids never change: a group proposed again is matched to the node it became, by every name that node ever had.
   - **Synonyms** are kept only when they occur in the node's own sections, so kb's English aliases are dropped.
   - **The owner's review** works through `map/tree-review.md` and a YAML file of `rename`, `merge`, `move`, `delete` and `pin` corrections. They are kept in `owner-edits.json` and re-applied on every rebuild. A deleted name is never re-created, and a merged name goes to its survivor.

7. **Dossiers as wiki articles (KBC-141).**
   - **The exact set.** Each node's dossier is compiled from all of its confirmed sections, which form its exact set; sections still to review stay out of the article until a person places them.
   - **Enforcing it.** Citations outside the set are dropped, and a statement without a citation is dropped. Sections the model forgot are sent back once to be placed in an aspect; forgotten twice, nothing is written and the node goes to the review queue.
   - **Authorship.** A statement is filed under the group of the sections it cites, and one that mixes Mestre Laércio with other authors is dropped. Comparisons belong in agreements and divergences.
   - **Entity pages** are built from the sections with no model call: what the collection says about the entity, each proposition cited, the two groups apart.
   - **Sources.** Each article lists them in `sources` and links each section as `[[raw/...|Title]] §n (m:ss)`. That is what `kb link` reads to write its `affects` relations. kb-map never writes `affects` itself (a kb-owned key on immutable sources); its own `map/affects.json` is the source of truth for recompiling (KBC-142).

8. **Completeness proved by code, before every sync.** `kb-map check <topic>` makes no model call. It exits 1 and names each problem:
   - a source with no sections, with sections of another content (hash), or with sections that do not cover its body;
   - an `ok` section in no node, or the tree placing a section that does not exist;
   - a node with no dossier, a dossier that does not cite exactly its node's confirmed sections, or a section in no aspect;
   - a dossier compiled from another content.

   `deploy/scripts/sync-vault.sh` runs it for every topic that has a `map/`. When it fails, the paths kb-map owns in that topic (`kb-map paths`: `map/`, `index.md` and every page with `kb_map`) are excluded from the transfer and not deleted on the VM, so production keeps its previous map. The log says why, and the rest of the vault is sent. During a backfill (KBC-143) the check fails until every source is mapped, which is the intended order: the map reaches production only when it is complete.

9. **A layout for parallel work.** One module per subcommand in `tools/kb-map/src/kb_map/commands/`, discovered by name. `convert` (KBC-148), `update` (KBC-142) and `lint` (KBC-147) are new modules that change no shared file.

10. **Keeping the map current (KBC-142).**
    - **`kb-map update <topic> [--doc <path>]...`** takes the sources given (a deleted one by its old path), or, without `--doc`, every source the map is behind on (new, changed by hash, deleted), plus every source an earlier run left pending. In order: a deleted source leaves the tree and every dossier by code; a changed one loses its old sections; the new sections are cut and placed; only the nodes whose sections changed are compiled again, with their parents' pages (they list their children). Every other dossier and article stays byte for byte. Then the entity pages, `affects.json`, `index.md`, `map/status.json`, the check and one `log.md` entry naming the sources, the nodes and the aspects added or removed.
    - **Taking a source out is code, not a model call.** A dossier loses the source's keys, the statements left with no citation, the aspects left empty and the source's hash, so it is still exactly its node's dossier and its page is re-rendered with no call. An entity page whose entity is gone is deleted, so no page cites a source that no longer exists.
    - **A source the update cannot finish is pending, never half mapped.** When the model is down, the budget runs out, another run holds the map or a dossier cannot be compiled, the source is taken out of the tree and the dossiers again (the tree is rolled back when it ran without the model) and listed in `map/status.json` `pending` with the reason. Its sections stay when they are current, so the next run does not pay for them again. `kb-map check` accepts a pending source, so the rest of the map still reaches production.
    - **`map/status.json`** lists every mapped source with the body hash its sections were cut from, and the pending ones. The API's catalog reads it and marks each `raw/` source `mapped` (same hash as the file it serves) or `pending` (marked, unknown, or edited since), and the research tools say so (`Mapa do acervo: ...`). A collection without a map gets no state, and nothing changes for it.
    - **`kb-map add <topic> <file>`** is the whole path for a text: `kb ingest file`, `kb classify`, `kb link`, the update, `kb index` and `sync-vault.sh`. The first step that fails stops it and is named; the map's step never stops it (the source goes on pending).
    - **The transcriber's kb-publish job** runs `kb-map update --json` for the job's documents (written and removed) after `kb link` and before the last `kb index`, within what is left of the job's budget, and books its spend with kb's. A track is a source like a text: same steps, cut at its time anchors. Any failure of the map (pending, a crash, no kb-map on the Mac) only logs "pending in the map"; the job never fails for it. The kb-result contract is unchanged: the API reads the state from the vault.
    - **The sync** runs `kb-map update --prune` (no model call) before the check on a real run, so a deletion leaves every dossier in the same sync; a dry run only checks.
    - **One writer at a time.** Every step that writes the map holds `<vault>/.kb-map.<topic>.lock` (the sync never sends root dotfiles). The update waits at most `--lock-wait` seconds (60 from the transcriber) and then leaves its sources pending.

11. **Mapping what already exists (KBC-143).** `kb-map backfill <topic>` runs on the Mac and never sends anything (the sync does, after the check).
    - **The subscription by default.** `--provider claude` (the default; `codex` is the alternative) routes the sections to the fastest model and the tree and dossiers to the strongest (Claude Code's `haiku` and `opus`, overridable with `--sections-model` and `--compile-model`). OpenRouter, a paid model, refuses to run without `--yes-paid` and `--max-usd`, and shows the estimate of what is left (from the cost per character measured so far).
    - **Usage limits.** The CLI providers recognise a usage-limit failure (Claude's `usage limit reached|<epoch>`, `resets 3pm`, Codex's `try again in 2 hours`) as `UsageLimit`, which every step lets through. The backfill records the pause in `map/backfill.json`, sleeps until the window opens (plus a minute) and retries the same step; after `--max-pauses` it exits 4 and the next run resumes. Anywhere else a usage limit exits 4.
    - **Resumable and idempotent.** Progress per source is in `map/backfill.json`; a source already cut is never sent again; the validated windows of a half-cut book are kept in `map/partial/` until the book is written; the tree saves every ten placement batches; finished dossiers are skipped.
    - **The pilot first.** `--pilot` maps the first `--pilot-docs` (50) sources kb classified under `--pilot-subject`, compiles that subject's dossiers and writes `map/pilot-report.md` (time, quota, coverage, the pages to read, where the KBC-138 measurement goes). The whole collection refuses to start until the owner runs `--approve-pilot`. `--status` shows the sources done and left, time, pauses and the estimate of what is left.
    - **Not done by the tool:** the accuracy on the KBC-138 benchmark before and after (measured with that benchmark, outside kb-map), the pilot and the full run themselves, and the check on the VM (manual, on the owner's Mac and in production).

12. **Every insert maps itself, for any collection, and one bad file never stops a run (amendment, 2026-11-29, the owner's request that inserting content needs no further step).**
    - **Documents sent from the app too.** The doc-ingest job (KBC-149, ADR 0040) runs the same `kb-map update` after `kb link`, instead of `kb-map sections` behind a built tree: the map never fails the job, and a document it cannot take enters "pending in the map". A document a master takes out of the collection, or brings back (KBC-187), leaves or rejoins the map in the same job.
    - **Nothing waits for a person, and nothing is paid for ever.** A job's update always maps the job's own sources, with the job's budget. It places only its own sources' sections: another source out of the tree (one that gave up, one an outage left out) is never placed at its expense, and a placement batch with no usable answer leaves out only the sources with a key in it (the good batches stay). With `--catch-up` (what the transcriber passes) it then maps at most `CATCH_UP_MAX_DOCS` (20) other sources, going round (never-tried sources and the oldest tries first, so a head that keeps failing never blocks the rest), within `CATCH_UP_MAX_SECONDS` (10 min), `CATCH_UP_MAX_CALLS` (100, for models that report no cost) and a ceiling of its own (`CATCH_UP_MAX_USD`, US$ 0.05, `--catch-up-max-usd`); the time and the calls hold in every phase (cutting, placing, compiling), as the ledger refuses the next call. That spend is never booked on the job, its documents or a person's inclusion: the transcriber only logs it (the house's key, bounded per job). The catch-up also compiles the nodes an earlier run left without an exact dossier.
    - **What a run paid for is kept.** The update saves the tree after every placement batch and keeps it when the budget or a usage limit stops it; every dossier compiled before a stop is written. A source placed in a node not compiled yet waits pending, and the map of that collection is held back by the check until a later run compiles the node.
    - **A collection with no tree is built by an update only when it is small.** With at most `BOOTSTRAP_MAX_SOURCES` (20) sources (a collection just made on the screen) and no backfill building it, the job's update and catch-up build its map. A larger one is never built by a job: its sources wait as "o acervo espera o mapeamento completo (backfill)", with no model call; while a backfill builds a map (`map/backfill.json`), sources wait for it, and a source it already cut is not marked. The backfill's end resolves what waited for it.
    - **A collection with no concept has the collection as its root.** kb's concepts are the roots (§6), but UDV, its sub-collection and every collection made on the screen have none, and their tree had no root: nothing was placed and the check could never pass. Such a collection gets one root, the collection itself (`origin: collection` in `tree.json`, its id the slug of `topic.yaml`'s title, stable once made). Every section is placed in it by code, with no model call, and the first split names the subjects below it (§6 as for any root). Its article is a kb-map page in `wiki/subjects/` (listed by `kb-map paths`), never a page in kb's `wiki/concepts/`. A collection with concepts is unchanged. kb's own way to give a collection concepts is `kb topic vocabulary <topic> --draft` then `--accept` (stubs in `wiki/concepts/`); when that is done, the concepts become roots beside the collection root.
    - **One bad source never stops a run.** A source that breaks in any unforeseen way in `update`, `sections` or `backfill` goes to the review queue with why (the update marks it pending), and the run goes on; a node whose dossier breaks goes to the queue and the others are compiled. A file with bytes that are not UTF-8 reads them as U+FFFD, as the API does. Only a failure of the content counts: an invalid answer for its sections, a placement answered with something unusable, sections left with no place, its node's dossier that does not close (the sources not in the node's last dossier are taken out). After `3` such failures on the same content it is no longer retried automatically (still pending, with the count and why); a new content or `--doc` tries it again. An outage of the provider (no connection, a timeout, HTTP 408/429/5xx, no credit (402), no key or a refused one (401, or 403 about the key, said as such), a command line that cannot run, a subscription's usage limit) never counts; HTTP 400, 403 (moderation), 413, 422 and an error object about the input are the content's fault and count: the source stays pending with why, and every next job or catch-up asks again, with no limit; a call that failed is not paid. The log says only what changed in a run, never the whole list of pending sources again.
    - **Sub-collections.** The lock file of `udv/palavra-do-mestre` is `.kb-map.udv__palavra-do-mestre.lock`, and the sync checks (and holds back) a sub-collection's map like a collection's.
    - **The sync holds the maps' locks.** `sync-vault.sh` runs itself under `kb-map hold <topics> -- …`, which takes the map lock of every collection with a map (the one the update and the backfill take) for the whole prune, check and transfer, so a new tree never travels with old dossiers. A lock still taken after `KB_CHAT_MAP_LOCK_WAIT_S` (120 s; a backfill's long step) holds back only that collection's map this round. Inside, a kb-map step on a held collection does not wait for the lock its ancestor holds (`KB_MAP_LOCK_HELD`).

## Options considered

1. **A tool here that compiles the wiki kb already lays out (chosen).** It follows the pattern fully and keeps kb as the owner of its keys and sources. It can move into kb later. The cost is a second writer in the vault, bounded by §3.
2. **Map only, in a folder apart, with no wiki pages.** Simpler, but the concept pages would stay stubs, `kb link`/`kb lint` would never see the compiled pages, and the student would get no readable map. This is the version the analysis moved away from (§2a).
3. **Change kb itself.** Its code is not on this machine; revisit if the owner wants the tool inside kb.
4. **Let the model choose character offsets freely.** Models are unreliable with offsets. Deterministic cut points make the validation cheap and the coverage provable.
5. **Write `affects` on the sources.** That breaks the immutability of `raw/` and takes a kb-owned key away from kb.

## Consequences

- Good: completeness is a property of the map, proved by `kb-map check`. The concept stubs become articles. Every sentence cites its section, and the two authorship groups stay apart.
- Good: production only ever has a complete map, and a failed check never blocks the rest of the vault.
- Bad: QMD indexes the new Markdown pages (`wiki/subjects`, `wiki/entities`, `index.md`, `map/tree-review.md`) like any topic file. The API's catalog serves only `raw/` and `wiki/concepts`, so search hits outside it are dropped until KBC-137/KBC-144 decide how the pages are shown.
- Bad: a page that disappears from the tree (merged or deleted node) stays in the wiki until a lint (KBC-147) reports it.
- Bad: the first full run costs money or subscription quota (the analysis estimates US$ 5–15 on the cheap model). `--max-usd` bounds it, and the pilot (KBC-139 AC-5, KBC-143) measures it before the whole collection runs.
