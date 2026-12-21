import type { EvidenceSpan, Skill } from "../types.js";
import { expandImpliedSkills, matchTechSkills } from "../structure/tech-skills.js";

type MentionClass = "affirmative_work" | "inventory" | "sandbox_training" | "negated" | "ambiguous";

const skillsHeader = /^(?:(?:technical|core|professional|key) )?(?:skills|competencies|technologies|tools|tech stack)(?:\s*:\s*(.*))?$/i;
const endSkills = /^(?:experience|work experience|professional experience|education|employment|projects|summary|certifications|awards|languages|interests)\s*:?$/i;
const workSection = /^(?:(?:professional|work|career|employment|relevant)\s+)?(?:experience|employment|work history|career history)$/i;
const projectSection = /^projects?$/i;
const educationSection = /^(?:education|academic background)$/i;
const summarySection = /^(?:(?:professional\s+)?summary|profile|objective|about(?:\s+me)?)$/i;
const dateRange = /\b(?:19|20)[0-9]{2}\s*(?:[-–—−]|\bto\b)\s*(?:(?:19|20)[0-9]{2}|present|current|ongoing|now)\b|(?:present|ongoing)\b/i;
const roleDateRange = /\b(?:19|20)[0-9]{2}\s*(?:[-–—−]|\bto\b)\s*(?:(?:19|20)[0-9]{2}|present|current|ongoing|now)\b/i;
const role = /\b(?:engineer|developer|manager|designer|analyst|consultant|trainee|lead|tester|specialist|instructor|professor|researcher|founder|director|officer|cto|staff|intern|associate|technician|architect)\b/i;
const workVerb = /\b(?:built|build|building|maintained|maintain|operated|operate|deployed|deploy|managed|manage|led|lead|implemented|implement|shipped|ship|migrated|migrate|administered|administer|wrote|write|created|create|designed|design|engineered|architected|automated|supported|support|ran|run|owned|own|delivered|deliver|configured|configure|integrated|integrate|optimized|optimize|reduced|improved|scaled|launched|launch|coded|programmed|developed|develop|tested|test|analyzed|analyze|consulted|coordinated|researched|taught|used|using)\b/i;
const sandboxCue = /\b(?:bootcamp|course(?:work)?|tutorial|class\s+project|capstone|practice\s+(?:project|exercise|run|session|cluster|environment)|sandbox|staging\s+only|qa\s+environment|hackathon|exercise|exercises|currently\s+learning|learning\s+the\s+basics|(?:self|online|classroom|internal|bootcamp)\s+training|(?:training|practice)\s+exercise|(?:home|school|class|university)\s+lab|lab\s+(?:assignment|exercise)|studying|study|school|university\s+project|personal\s+project|prototype|proof\s+of\s+concept|poc|shadow(?:ed|ing)?|assisted\s+(?:a|with\s+a|in\s+a)\s+(?:class|course|bootcamp|student|research)\s+project|workshop|(?:side|personal|class|school)\s+experiment(?:s)?|experimental\s+(?:setup|only|project)|academic|student)\b/i;
const productionCue = /\b(?:production|prod\b|customers?|customer-facing|live\s+(?:service|system|traffic|billing)|revenue|enterprise)\b/i;
const denialPatterns = [
  /\bno\s+(?=(?:(?:production|commercial|professional|enterprise|hands[\s-]?on|industry|practical|working)\s+)?(?:[A-Za-z0-9_.+#-]+\s+){0,4}(?:experience|background|exposure|knowledge|skills?|proficiency|familiarity)\b)/i,
  /\bno\s+(?=(?:production|commercial|professional|enterprise|hands[\s-]?on|industry|practical|working)\b)/i,
  /\bwithout\s+(?=(?:experience\b|(?:[A-Za-z0-9_.+#-]+\s+){0,3}(?:experience|background|exposure|knowledge)\b))/i,
  /\bnever\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed)\b/i,
  /\b(?:have|has|had|'ve|’ve)\s+not\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed)\b/i,
  /\b(?:haven|hasn|hadn|isn|aren|wasn|weren|don|doesn|didn)['’]t\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed|experienced|proficient|familiar|skilled|comfortable)\b/i,
  /\bnot\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed|experienced|proficient|familiar|skilled|comfortable)\b(?:\s+(?:with|in|using|of))?/i,
  /\b0\s*(?:years?|yrs?)\s+(?:of|with|in)(?:\s+experience\s+(?:with|in))?\b/i,
];

function normalizeHeader(line: string): string {
  let value = line.trim().replace(/^#{1,6}\s*/, "");
  value = value.replace(/^(?:\*\*|__|\*|_)\s*/, "");
  value = value.replace(/\s*(?:\*\*|__|\*|_)\s*:/, ":");
  value = value.replace(/:\s*(?:\*\*|__|\*|_)\s*/, ": ");
  value = value.replace(/\s*(?:\*\*|__|\*|_)\s*$/, "");
  value = value.replace(/^(?:\*\*|__|\*|_)\s*/, "");
  value = value.replace(/\s*(?:\*\*|__|\*|_)\s*$/, "");
  return value.trim();
}

function splitClauses(text: string): string[] {
  const clauses: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?](?=\s|$)|;|\b(?:but|however|yet)\b/gi)) {
    const index = match.index ?? 0;
    const clause = text.slice(start, index).trim();
    if (clause) clauses.push(clause);
    start = index + match[0].length;
  }
  const tail = text.slice(start).trim();
  if (tail) clauses.push(tail);
  return clauses.length ? clauses : [];
}

function denialCue(text: string): { index: number; end: number } | null {
  let best: { index: number; end: number } | null = null;
  for (const pattern of denialPatterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    if (!best || match.index < best.index) best = { index: match.index, end: match.index + match[0].length };
  }
  return best;
}

interface Mention { id: string; className: MentionClass; version: string | null; lineNumber: number; productionClause?: boolean }

function analyzeSkill(requirement: string, resume: string) {
  const skills = matchTechSkills(requirement);
  const required = new Map(skills.map((skill) => [skill.id, skill]));
  const mentions: Mention[] = [];
  const denied = new Set<string>();
  const majorVersions = new Map<string, Set<string>>();
  const denials: EvidenceSpan[] = [];
  const denialLines = new Set<number>();
  let inSkills = false;
  let section = "other";
  let offset = 0;
  const bare = /^(?:(?:must have |(?:experience|proficiency|knowledge|familiarity) (?:with|in|of) ))?([\p{L}][\p{L}\p{N}_.+#-]*(?: [\p{L}\p{N}_.+#-]+){0,2})[.!]?$/iu.exec(requirement)?.[1];
  const literal = !required.size && bare ? new RegExp(`(?<![\\p{L}\\p{N}_.+#-])${bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_+#-]|\\.[\\p{L}\\p{N}])`, "giu") : null;
  for (const [i, raw] of resume.split("\n").entries()) {
    const line = raw.trim();
    const normalized = normalizeHeader(line);
    const header = skillsHeader.exec(normalized);
    let body = line;
    if (header) {
      inSkills = true;
      section = "skills";
      body = header[1] ?? "";
    } else if (endSkills.test(normalized) || (line && roleDateRange.test(line) && (role.test(line) || /\bat\b/i.test(line) || line.includes("|")) && !/^(?:skills?|tools?|technologies?)\s*:/i.test(line))) {
      inSkills = false;
      section = workSection.test(normalized) ? "experience" : projectSection.test(normalized) ? "projects"
        : educationSection.test(normalized) ? "education" : summarySection.test(normalized) ? "summary"
          : roleDateRange.test(line) ? "experience" : "other";
      if (endSkills.test(normalized)) body = "";
    } else if (workSection.test(normalized)) {
      inSkills = false;
      section = "experience";
      body = "";
    } else if (projectSection.test(normalized)) {
      inSkills = false;
      section = "projects";
      body = "";
    } else if (educationSection.test(normalized)) {
      inSkills = false;
      section = "education";
      body = "";
    } else if (summarySection.test(normalized)) {
      inSkills = false;
      section = "summary";
      body = "";
    } else if (inSkills && workVerb.test(line) && !sandboxCue.test(line)) {
      inSkills = false;
      section = "experience";
    }
    for (const clauseText of splitClauses(body)) {
      const matches: { id: string; start: number; end: number; version: string | null }[] = [];
      for (const hit of matchTechSkills(clauseText)) {
        matches.push({ id: hit.id, start: hit.start, end: hit.end, version: hit.version });
      }
      if (literal) {
        literal.lastIndex = 0;
        for (const match of clauseText.matchAll(literal)) {
          matches.push({ id: "", start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, version: null });
        }
      }
      if (!matches.length) continue;
      matches.sort((a, b) => a.start - b.start);
      const cue = denialCue(clauseText);
      if (cue) {
        let recordedDenial = false;
        for (const match of matches) {
          if (match.start < cue.end) continue;
          mentions.push({ id: match.id, className: "negated", version: match.version, lineNumber: i + 1 });
          if (required.has(match.id) || !match.id) {
            denied.add(match.id);
            recordedDenial = true;
          }
        }
        if (recordedDenial && !denialLines.has(i + 1)) {
          denialLines.add(i + 1);
          const charStart = offset + raw.length - raw.trimStart().length;
          denials.push({ quote: line, charStart, charEnd: charStart + line.length,
            lineNumber: i + 1, attentionMass: 0, source: "explicit_denial" });
        }
        continue;
      }
      const sandbox = sandboxCue.test(clauseText) && !productionCue.test(clauseText);
      let className: MentionClass;
      if (inSkills) className = "inventory";
      else if (sandbox || section === "projects" && !productionCue.test(clauseText)) className = "sandbox_training";
      else if (section === "experience" || workVerb.test(clauseText) ||
        role.test(clauseText) && (dateRange.test(clauseText) || /\bat\b/i.test(clauseText)) ||
        (dateRange.test(clauseText) && /\bat\b/i.test(clauseText))) className = "affirmative_work";
      else className = "ambiguous";
      const productionClause = productionCue.test(clauseText);
      for (const match of matches) {
        mentions.push({ id: match.id, className, version: match.version, lineNumber: i + 1, productionClause });
      }
    }
    offset += raw.length + 1;
  }
  const work = new Set(mentions.filter((mention) => mention.className === "affirmative_work" && mention.id).map((mention) => mention.id));
  const inventory = new Set(mentions.filter((mention) => mention.className === "inventory" && mention.id).map((mention) => mention.id));
  for (const mention of mentions) {
    if (mention.className === "negated" || !mention.id) continue;
    const major = /^[0-9]+/.exec(mention.version ?? "")?.[0];
    if (major) {
      const versions = majorVersions.get(mention.id) ?? new Set<string>();
      versions.add(major);
      majorVersions.set(mention.id, versions);
    }
  }
  const workIds = new Set(expandImpliedSkills(work));
  const inventoryIds = new Set(expandImpliedSkills(inventory));
  const subSkills = [...required.values()].map(({ id, canonical }) => ({
    id, label: canonical, presentInWork: workIds.has(id),
    presentInSkillsOnly: inventoryIds.has(id) && !workIds.has(id),
  }));
  const rules = [...required.values()].flatMap(({ id, version }) => {
    const major = /^[0-9]+/.exec(version ?? "")?.[0];
    const actual = majorVersions.get(id);
    return major && actual?.size && !actual.has(major) ? [`major_version_mismatch:${id}`] : [];
  });
  const productionRequirement = /\b(?:production|commercial)\b/i.test(requirement);
  const alternative = /\b(?:or|either|such as|including|one of|e\.g\.)\b/i.test(requirement);
  let productionAffirmative = false;
  if (productionRequirement && required.size) {
    const targetIds = new Set(required.keys());
    const targetMentions = mentions.filter((mention) => targetIds.has(mention.id));
    if (targetMentions.length &&
        targetMentions.every((mention) => mention.className === "sandbox_training" || mention.className === "inventory") &&
        !targetMentions.some((mention) => mention.className === "affirmative_work")) {
      rules.push("non_production_scope_cap");
    }
    const blocked = rules.some((rule) => rule.startsWith("major_version_mismatch:") || rule === "non_production_scope_cap") ||
      [...targetIds].some((id) => !workIds.has(id));
    if (!blocked) {
      const affirmative = (id: string) => mentions.some((mention) => mention.id === id &&
        mention.className === "affirmative_work" && mention.productionClause === true);
      productionAffirmative = alternative ? [...targetIds].some(affirmative) : [...targetIds].every(affirmative);
    }
  }
  const explicitDenial = required.size ? !alternative && [...denied].some((id) => !workIds.has(id)) : denied.has("");
  return { subSkills, denials: explicitDenial ? denials.slice(0, 3) : [], rules, productionAffirmative };
}

export function skillGuard(requirement: string, resume: string): {
  subSkills: Skill[]; denials: EvidenceSpan[]; rules: string[];
} {
  const { subSkills, denials, rules } = analyzeSkill(requirement, resume);
  return { subSkills, denials, rules };
}

export function productionScopeRescue(requirement: string, resume: string): boolean {
  return analyzeSkill(requirement, resume).productionAffirmative;
}
