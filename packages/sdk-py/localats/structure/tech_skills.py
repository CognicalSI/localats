"""Deterministic tech-skill matching and one-way hierarchy DAG (zero neural parameters)."""
import json
import re
from functools import lru_cache
from importlib.resources import files
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

_WORD_CHAR_RE = re.compile(r"[A-Za-z0-9_]")
_END_BLOCKER_RE = re.compile(r"[A-Za-z0-9_+#]")

class _TrieNode:
    __slots__ = ("children", "outputs")

    def __init__(self) -> None:
        self.children: Dict[str, "_TrieNode"] = {}
        self.outputs: List[Tuple[Dict[str, Any], str, bool]] = []


def _normalize_for_match(text: str) -> str:
    return "".join(" " if ch.isspace() else ch.lower() if len(ch.lower()) == 1 else ch for ch in text)


def _normalize_case_sensitive(text: str) -> str:
    return "".join(" " if ch.isspace() else ch for ch in text)


def _insert_alias(root: _TrieNode, skill: Dict[str, Any], alias: str, case_sensitive: bool) -> None:
    key = _normalize_case_sensitive(alias) if case_sensitive else _normalize_for_match(alias)
    if not key:
        return
    node = root
    for ch in key:
        child = node.children.get(ch)
        if child is None:
            child = _TrieNode()
            node.children[ch] = child
        node = child
    node.outputs.append((skill, alias, case_sensitive))


@lru_cache(maxsize=None)
def _version_pattern_regex(pattern: str):
    if not pattern:
        return None
    try:
        return re.compile("^(?:" + str(pattern) + ")")
    except re.error:
        return None


def validate_implication_graph(skills: Sequence[Dict[str, Any]]) -> Dict[str, int]:
    """Validate that skill `implies` edges form a one-way DAG.

    Edges always point from a narrower concept/framework to a broader parent
    (for example Next.js -> React and React -> JavaScript). The validator is
    pure data validation: it performs zero neural inference and never loads a
    model. A missing target, duplicate edge, self edge or any cycle (including
    a direct reverse pair) raises ``ValueError`` with an actionable path.
    """
    by_id: Dict[str, Dict[str, Any]] = {}
    for skill in skills:
        skill_id = str(skill.get("id") or "")
        if not skill_id:
            raise ValueError("Tech skill is missing a non-empty id")
        if skill_id in by_id:
            raise ValueError(f"Duplicate tech skill id: {skill_id}")
        implies = skill.get("implies")
        if implies is None:
            implies = []
        if not isinstance(implies, list):
            raise ValueError(f"{skill_id}: implies must be a list of skill ids")
        by_id[skill_id] = skill

    edges = 0
    for skill_id in sorted(by_id):
        seen: set = set()
        for target in by_id[skill_id].get("implies") or []:
            if not isinstance(target, str) or not target:
                raise ValueError(f"{skill_id}: implication target must be a non-empty string")
            if target == skill_id:
                raise ValueError(f"{skill_id}: self implication is not allowed")
            if target not in by_id:
                raise ValueError(f"{skill_id}: implies unknown skill {target!r}")
            if target in seen:
                raise ValueError(f"{skill_id}: duplicate implication edge to {target!r}")
            seen.add(target)
            edges += 1

    state: Dict[str, int] = {}
    stack: List[str] = []

    def visit(node: str) -> None:
        state[node] = 1
        stack.append(node)
        for target in sorted(by_id[node].get("implies") or []):
            status = state.get(target, 0)
            if status == 1:
                cycle = stack[stack.index(target):] + [target]
                raise ValueError(
                    "Tech implication graph must be one-way; cycle: " + " -> ".join(cycle))
            if status == 0:
                visit(target)
        stack.pop()
        state[node] = 2

    for skill_id in sorted(by_id):
        if state.get(skill_id, 0) == 0:
            visit(skill_id)
    return {"skills": len(by_id), "edges": edges}


@lru_cache(maxsize=1)
def _skill_index() -> Tuple[_TrieNode, _TrieNode, Dict[str, Dict[str, Any]], Tuple[Dict[str, Any], ...]]:
    skills = json.loads(files("localats").joinpath("tech-skills.json").read_text(encoding="utf-8"))
    validate_implication_graph(skills)
    ci = _TrieNode()
    cs = _TrieNode()
    by_id: Dict[str, Dict[str, Any]] = {}
    for skill in skills:
        by_id[str(skill["id"])] = skill
        cs_aliases = set(str(a) for a in (skill.get("caseSensitiveAliases") or []))
        canonical = str(skill.get("canonical") or "")
        if canonical and canonical not in cs_aliases:
            _insert_alias(ci, skill, canonical, False)
        for alias in (skill.get("aliases") or []):
            alias_s = str(alias)
            if alias_s and alias_s not in cs_aliases:
                _insert_alias(ci, skill, alias_s, False)
        for alias in (skill.get("caseSensitiveAliases") or []):
            alias_s = str(alias)
            if alias_s:
                _insert_alias(cs, skill, alias_s, True)
    return ci, cs, by_id, tuple(skills)


def _is_start_boundary(text: str, pos: int) -> bool:
    if pos <= 0:
        return True
    return not _WORD_CHAR_RE.match(text[pos - 1])


def _is_end_boundary(text: str, end: int) -> bool:
    if end >= len(text):
        return True
    return not _END_BLOCKER_RE.match(text[end])


def _has_blocked_continuation(text: str, end: int, blockers: Sequence[str]) -> bool:
    if not blockers:
        return False
    remaining = re.sub(r"^[\s\-_/]+", "", text[end:]).lower()
    for raw in blockers:
        blocker = str(raw).lower()
        if not blocker:
            continue
        if remaining.startswith(blocker):
            after = remaining[len(blocker):]
            if not after or not _WORD_CHAR_RE.match(after[0]):
                return True
            if len(str(raw)) > 1 and str(raw)[-1].isalnum():
                return True
    return False


def _match_at(root: _TrieNode, chars: str, start: int) -> List[Tuple[Tuple[Dict[str, Any], str, bool], int]]:
    found: List[Tuple[Tuple[Dict[str, Any], str, bool], int]] = []
    node = root
    for i in range(start, len(chars)):
        child = node.children.get(chars[i])
        if child is None:
            break
        node = child
        if node.outputs:
            for entry in node.outputs:
                found.append((entry, i + 1))
    return found


def match_tech_skills(text: str) -> List[Dict[str, Any]]:
    """Return canonical tech-skill matches with exact char spans (TS trie parity)."""
    if not text:
        return []
    ci, cs, _by_id, _skills = _skill_index()
    lower_chars = _normalize_for_match(text)
    cs_chars = _normalize_case_sensitive(text)
    matches: List[Dict[str, Any]] = []
    pos = 0
    while pos < len(text):
        if not _is_start_boundary(text, pos):
            pos += 1
            continue
        best: Optional[Tuple[Dict[str, Any], str, bool, int, Optional[str]]] = None
        candidates: List[Tuple[Tuple[Dict[str, Any], str, bool], int, bool]] = []
        candidates.extend((entry, end, False) for entry, end in _match_at(ci, lower_chars, pos))
        candidates.extend((entry, end, True) for entry, end in _match_at(cs, cs_chars, pos))
        for entry, end, is_cs in candidates:
            skill, _alias, entry_cs = entry
            raw_version = None
            version_match = _version_pattern_regex(str(skill.get("versionPattern") or ""))
            if version_match is not None:
                found = version_match.match(text[end:])
                if found and found.group(0):
                    raw_version = re.sub(r"^v", "", found.group(0).strip(),
                                         flags=re.IGNORECASE)
                    if raw_version:
                        end += len(found.group(0))
            if not _is_end_boundary(text, end):
                continue
            if _has_blocked_continuation(text, end, skill.get("blockParentFalseMatches") or []):
                continue
            if best is None or end > best[3] or (
                    end == best[3] and is_cs and not best[2]):
                best = (skill, _alias, entry_cs, end, raw_version)
        if best is not None:
            skill, _alias, _entry_cs, end, version = best
            matches.append({
                "id": str(skill["id"]),
                "canonical": str(skill["canonical"]),
                "matched_text": text[pos:end],
                "start": pos,
                "end": end,
                "version": version,
            })
            pos = end
        else:
            pos += 1
    return matches


def expand_implied_skills(ids: Iterable[str]) -> List[str]:
    _ci, _cs, by_id, _skills = _skill_index()
    closure: set = set()
    queue = list(ids)
    while queue:
        current = str(queue.pop())
        if current in closure:
            continue
        closure.add(current)
        skill = by_id.get(current)
        if skill:
            for implied in (skill.get("implies") or []):
                implied_s = str(implied)
                if implied_s not in closure and implied_s in by_id:
                    queue.append(implied_s)
    return sorted(closure)
