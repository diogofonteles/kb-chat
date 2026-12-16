# 0043 — Study mode keeps each person's study state in its own SQLite database in the app's state directory

- Status: accepted (2026-12-15, KBC-200 D1, the recommended default; the owner can change it)
- Keeps: Q7 (the API never writes the vault), [0016](0016-house-ai-plan-and-access-policy.md) and [0019](0019-lend-owner-claude-subscription.md) (a lesson is paid by the AI the person already uses, under the same ceiling and quota), [0036](0036-access-levels-per-collection.md) (a lesson only reads what the person may see), [0039](0039-collection-map.md) (the map's tree and dossiers are read, never written)
- Drivers: KBC-200 BR-1 ("o estado de estudo é da pessoa e fica no estado do app, nunca no vault"), BR-6 (a lesson is generated once and kept), the Es.tudo proposal (study mode inside Nova Alexandria)

## Context

Study mode adds state that belongs to one person and one collection: a goal with its purpose answers and its goal card, the lessons generated for subjects of the collection map, and where the person stopped. None of it is content of the collection, so it cannot go into the vault (Q7), and it grows with use (one lesson per subject per person). The app already keeps relational state in SQLite files under `KB_CHAT_STATE_DIR` (`media.db`, the media library), opened with `node:sqlite` and versioned migrations, and backed up with the state directory.

## Decision

1. **One file, `study.db`, in the state directory**, opened by the API with the same migration helper as `media.db`. Tables: `goals` (person, topic, purpose answers, goal card, created and updated), `lessons` (goal, subject node id, the lesson text with its sources, the engine and cost, created), `progress` (goal, the last lesson closed, the person's summary, the tutor's comment, the next step, when).
2. **Keyed by the person's id and the collection's slug.** Nobody else reads a person's study state, a master included. The one exception is "Ver como" ([0027](0027-masters-act-as-a-person.md)): a master acting as the person sees what the person sees, without running the person's own AI. Deleting a goal deletes its lessons and progress and nothing else.
3. **A lesson is stored once it is complete** and served from the file afterwards, with no new AI call (BR-6). A lesson cut by an error is not stored.
4. **The vault stays read-only.** The subjects come from `<topic>/map/tree.json` and a subject's sources from its dossier; when the map changes, stored lessons keep the sources they cited.
5. **What is served is held to today's level.** A subject whose dossier points only at documents above the person's level is not listed. A stored lesson citing a document the person no longer sees is dropped and written again from what is visible.
6. **A master can hide study mode from a collection** (KBC-200 D2). A table `study_hidden` holds the collection's slug. Members then read only that it is off: no goal, subjects or lessons, no writes; the sidebar no longer offers it. Masters are not refused. The flag is per collection: hiding a collection does not hide its sub-collections, which a master hides one by one.
7. **A source is judged where it lives**, as research judges it: a sub-collection's document by its own collection and id (ADR 0028), one gone from the catalog open without a scale and closed with one. Whether a subject is named comes from the tree's placements (`tree.json` assignments, a node and the nodes under it), read once per request; a dossier only for a subject the tree places nothing in.
8. **The study path (KBC-201) is two tables, the generated path and the person's edits.** `study_paths` keeps the last path the person's AI made (its origin, its subjects in order with needs, depth and goals, and the documents the person saw then); `study_path_edits` keeps each edit in order. The path shown is the generated one with the edits applied, so a new generation never undoes an edit, and an edit of a subject no longer there is skipped. The path changes only when the person accepts the collection's changes.
9. **A lesson's activities (KBC-202) live with the lesson; the answer key never leaves the server.** `study_lessons.activities` keeps each activity (kind, text and its key); the page gets the activities without keys, and the lesson's stream holds each line that could start the key's heading and stops at it, whatever its heading level or markup. `study_corrections` keeps the last correction of each exercise (grade, kind of error, comment, sources); `study_interleaved` keeps the person's last interleaved list, whose answers sit under the node `#intercalada`. `study_closed` marks a subject as studied, and keeps it so when its lesson is written again: a closed lesson opens with retrieval, and two closed subjects with one parent in the map, or one needing the other on the path, offer the interleaved list. Rewriting a lesson drops its corrections. Asking for more, correcting and the list are held to today's level as the lesson is: a lesson or list citing a document the person no longer sees is not used.

## Consequences

- The study state travels with the state directory's backup and restore, like `media.db`.
- A second file means a second migration list; it is small and owned by the study module alone.
- If study mode is dropped, removing `study.db` removes it without touching anything else.
