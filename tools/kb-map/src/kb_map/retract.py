"""Taking a source's sections out of the tree and the dossiers, by code (KBC-142 BR-4).

Used for a deleted source, for the old sections of a changed source before its new ones are
placed, and for a source the update could not finish (left pending). No model call: a dossier
loses the keys, the statements left with no citation, the aspects left empty and the source's
hash, which keeps it exactly the dossier of its node's remaining sections. The article is then
re-rendered from it by `compile_dossiers`, which finds it current and calls no model.
"""

from typing import Any

from .layout import MapLayout, read_json, write_json
from .tree import Tree


def doc_of(key: str) -> str:
    return key.rpartition("#")[0]


def keys_of(tree: Tree, docs: set[str]) -> set[str]:
    return {key for key in tree.assignments if doc_of(key) in docs}


def _strip_statements(items: Any, gone: set[str]) -> list[dict[str, Any]]:
    kept = []
    for statement in items if isinstance(items, list) else []:
        cites = [k for k in statement.get("cites", []) if k not in gone]
        if cites:
            kept.append({**statement, "cites": cites})
    return kept


def strip_dossier(dossier: dict[str, Any], docs: set[str]) -> bool:
    """Removes every section of `docs` from a dossier; True when something changed."""
    gone = {k for k in dossier.get("sections", []) if doc_of(k) in docs}
    for aspect in dossier.get("aspects", []):
        gone |= {k for k in aspect.get("sections", []) if doc_of(k) in docs}
    hashes = dossier.get("source_hashes") or {}
    if not gone and not docs.intersection(hashes):
        return False
    dossier["sections"] = [k for k in dossier.get("sections", []) if k not in gone]
    aspects = []
    for aspect in dossier.get("aspects", []):
        sections = [k for k in aspect.get("sections", []) if k not in gone]
        if not sections:
            continue
        views = {
            group: _strip_statements(statements, gone)
            for group, statements in (aspect.get("views") or {}).items()
        }
        central = [k for k in aspect.get("central", []) if k not in gone]
        aspects.append({**aspect, "sections": sections, "central": central, "views": views})
    dossier["aspects"] = aspects
    for name in ("agreements", "divergences"):
        dossier[name] = _strip_statements(dossier.get(name), gone)
    remaining = {doc_of(k) for k in dossier["sections"]}
    dossier["source_hashes"] = {d: h for d, h in hashes.items() if d in remaining}
    return True


def retract(layout: MapLayout, tree: Tree, docs: set[str]) -> set[str]:
    """Takes `docs` out of the tree (in memory) and out of every dossier (on disk).

    Returns the nodes whose sections or dossier changed. The caller saves the tree.
    """
    touched: set[str] = set()
    for key in keys_of(tree, docs):
        touched.update(tree.assignments.pop(key).nodes)
    if layout.dossiers_dir.is_dir():
        for path in sorted(layout.dossiers_dir.glob("*.json")):
            dossier = read_json(path)
            if dossier and strip_dossier(dossier, docs):
                write_json(path, dossier)
                touched.add(path.stem)
    return touched
