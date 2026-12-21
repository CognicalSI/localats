// Deterministic tech-skill trie and one-way implication DAG (zero neural parameters).
import rawSkills from "./tech-skills.json" with { type: "json" };

export interface TechSkill {
  id: string;
  canonical: string;
  aliases: string[];
  caseSensitiveAliases: string[];
  blockParentFalseMatches: string[];
  implies: string[];
  versionPattern: string | null;
}

export interface SkillMatch {
  id: string;
  canonical: string;
  matchedText: string;
  start: number;
  end: number;
  version: string | null;
}

interface AliasEntry {
  skill: TechSkill;
  alias: string;
  caseSensitive: boolean;
  versionPattern: RegExp | null;
}

interface TrieNode {
  children: Map<string, TrieNode>;
  outputs: AliasEntry[];
}

const TECH_SKILLS = rawSkills as unknown as TechSkill[];

function newTrieNode(): TrieNode {
  return { children: new Map(), outputs: [] };
}

function normalizeForMatch(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const lower = ch.toLowerCase();
    out += /\s/.test(ch) ? " " : lower.length === 1 ? lower : ch;
  }
  return out;
}

function normalizeCaseSensitive(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    out += /\s/.test(text[i]) ? " " : text[i];
  }
  return out;
}

function buildTries(skills: TechSkill[]): { ci: TrieNode; cs: TrieNode } {
  const ci = newTrieNode();
  const cs = newTrieNode();

  const insert = (root: TrieNode, alias: string, entry: AliasEntry) => {
    const key = entry.caseSensitive ? normalizeCaseSensitive(alias) : normalizeForMatch(alias);
    if (!key) return;
    let node = root;
    for (const ch of key) {
      let child = node.children.get(ch);
      if (!child) {
        child = newTrieNode();
        node.children.set(ch, child);
      }
      node = child;
    }
    node.outputs.push(entry);
  };

  for (const skill of skills) {
    const csAliases = new Set(skill.caseSensitiveAliases);
    const versionPattern = skill.versionPattern ? new RegExp(`^(?:${skill.versionPattern})`) : null;
    // Canonical is case-insensitive unless listed as case-sensitive.
    if (!csAliases.has(skill.canonical)) {
      insert(ci, skill.canonical, {
        skill, alias: skill.canonical, caseSensitive: false, versionPattern,
      });
    }
    for (const alias of skill.aliases) {
      if (!csAliases.has(alias)) {
        insert(ci, alias, { skill, alias, caseSensitive: false, versionPattern });
      }
    }
    for (const alias of skill.caseSensitiveAliases) {
      insert(cs, alias, { skill, alias, caseSensitive: true, versionPattern });
    }
  }
  return { ci, cs };
}

export function validateImplicationGraph(skills: readonly TechSkill[]): { skills: number; edges: number } {
  const byId = new Map<string, TechSkill>();
  for (const skill of skills) {
    const id = typeof skill.id === "string" ? skill.id : "";
    if (!id) throw new Error("Tech skill is missing a non-empty id");
    if (byId.has(id)) throw new Error(`Duplicate tech skill id: ${id}`);
    if (!Array.isArray(skill.implies)) throw new Error(`${id}: implies must be a list of skill ids`);
    byId.set(id, skill);
  }
  let edges = 0;
  for (const id of Array.from(byId.keys()).sort()) {
    const seen = new Set<string>();
    for (const target of byId.get(id)!.implies) {
      if (typeof target !== "string" || !target) {
        throw new Error(`${id}: implication target must be a non-empty string`);
      }
      if (target === id) throw new Error(`${id}: self implication is not allowed`);
      if (!byId.has(target)) throw new Error(`${id}: implies unknown skill ${JSON.stringify(target)}`);
      if (seen.has(target)) throw new Error(`${id}: duplicate implication edge to ${JSON.stringify(target)}`);
      seen.add(target);
      edges += 1;
    }
  }
  const state = new Map<string, number>();
  const stack: string[] = [];
  const visit = (node: string): void => {
    state.set(node, 1);
    stack.push(node);
    for (const target of [...byId.get(node)!.implies].sort()) {
      const status = state.get(target) ?? 0;
      if (status === 1) {
        const cycle = [...stack.slice(stack.indexOf(target)), target];
        throw new Error(`Tech implication graph must be one-way; cycle: ${cycle.join(" -> ")}`);
      }
      if (status === 0) visit(target);
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const id of Array.from(byId.keys()).sort()) {
    if ((state.get(id) ?? 0) === 0) visit(id);
  }
  return { skills: byId.size, edges };
}

validateImplicationGraph(TECH_SKILLS);
const TRIES = buildTries(TECH_SKILLS);
const SKILL_BY_ID = new Map<string, TechSkill>(TECH_SKILLS.map((s) => [s.id, s]));

const WORD_CHAR = /[A-Za-z0-9_]/;
const END_BLOCKER = /[A-Za-z0-9_+#]/;

function isStartBoundary(text: string, pos: number): boolean {
  if (pos <= 0) return true;
  return !WORD_CHAR.test(text[pos - 1]);
}

function isEndBoundary(text: string, end: number): boolean {
  if (end >= text.length) return true;
  return !END_BLOCKER.test(text[end]);
}

function hasBlockedContinuation(text: string, end: number, blockers: string[]): boolean {
  if (!blockers.length) return false;
  const remaining = text.slice(end).replace(/^[\s\-_/]+/, "").toLowerCase();
  for (const raw of blockers) {
    const blocker = raw.toLowerCase();
    if (!blocker) continue;
    if (remaining.startsWith(blocker)) {
      const after = remaining.slice(blocker.length);
      if (after.length === 0 || !WORD_CHAR.test(after[0])) return true;
      // e.g. React Native (blocker "Native") followed by end/space.
      if (raw.length > 1 && /^[A-Za-z0-9]/.test(raw[raw.length - 1])) return true;
    }
  }
  return false;
}

function matchAt(
  root: TrieNode,
  chars: string,
  start: number,
  aliasLengthCheck: number | null,
): Array<{ entry: AliasEntry; end: number }> {
  const found: Array<{ entry: AliasEntry; end: number }> = [];
  let node = root;
  for (let i = start; i < chars.length; i += 1) {
    const child = node.children.get(chars[i]);
    if (!child) break;
    node = child;
    if (node.outputs.length) {
      const baseEnd = i + 1;
      for (const entry of node.outputs) {
        const expectedLen = entry.caseSensitive
          ? normalizeCaseSensitive(entry.alias).length
          : normalizeForMatch(entry.alias).length;
        if (aliasLengthCheck !== null && expectedLen !== baseEnd - start) continue;
        found.push({ entry, end: baseEnd });
      }
    }
  }
  return found;
}

export function matchTechSkills(text: string): SkillMatch[] {
  if (!text) return [];
  const lowerChars = normalizeForMatch(text);
  const csChars = normalizeCaseSensitive(text);
  const matches: SkillMatch[] = [];
  let pos = 0;
  while (pos < text.length) {
    if (!isStartBoundary(text, pos)) {
      pos += 1;
      continue;
    }
    let best: { entry: AliasEntry; end: number } | null = null;
    const candidates = [
      ...matchAt(TRIES.ci, lowerChars, pos, null).map((c) => ({ ...c, cs: false })),
      ...matchAt(TRIES.cs, csChars, pos, null).map((c) => ({ ...c, cs: true })),
    ];
    for (const candidate of candidates) {
      const entry = candidate.entry;
      let end = candidate.end;
      let version: string | null = null;
      if (entry.versionPattern) {
        const rest = text.slice(end);
        const m = entry.versionPattern.exec(rest);
        if (m && m[0].length > 0) {
          const rawVersion = m[0].trim().replace(/^v/i, "");
          if (rawVersion) {
            version = rawVersion;
            end += m[0].length;
          }
        }
      }
      if (!isEndBoundary(text, end)) continue;
      if (hasBlockedContinuation(text, end, entry.skill.blockParentFalseMatches)) continue;
      if (
        !best ||
        end > best.end ||
        (end === best.end && candidate.cs && !best.entry.caseSensitive)
      ) {
        best = { entry, end };
        // Stash version via property on a shallow copy below.
        (best as { entry: AliasEntry; end: number; version?: string | null }).version = version;
      }
    }
    if (best) {
      const version = (best as { version?: string | null }).version ?? null;
      const skill = best.entry.skill;
      matches.push({
        id: skill.id,
        canonical: skill.canonical,
        matchedText: text.slice(pos, best.end),
        start: pos,
        end: best.end,
        version,
      });
      pos = best.end;
    } else {
      pos += 1;
    }
  }
  return matches;
}

export function expandImpliedSkills(ids: Iterable<string>): string[] {
  const closure = new Set<string>();
  const queue = Array.from(ids);
  while (queue.length) {
    const current = queue.pop() as string;
    if (closure.has(current)) continue;
    closure.add(current);
    const skill = SKILL_BY_ID.get(current);
    if (skill) {
      for (const implied of skill.implies) {
        if (!closure.has(implied) && SKILL_BY_ID.has(implied)) queue.push(implied);
      }
    }
  }
  return Array.from(closure).sort();
}
