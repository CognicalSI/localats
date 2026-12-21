import re

from ..structure.tech_skills import expand_implied_skills, match_tech_skills

_SKILLS_HEADER = re.compile(r"^(?:(?:technical|core|professional|key) )?(?:skills|competencies|technologies|tools|tech stack)(?:\s*:\s*(.*))?$", re.I)
_END_SKILLS = re.compile(r"^(?:experience|work experience|professional experience|education|employment|projects|summary|certifications|awards|languages|interests)\s*:?$", re.I)
_WORK_SECTION = re.compile(r"^(?:(?:professional|work|career|employment|relevant)\s+)?(?:experience|employment|work history|career history)$", re.I)
_PROJECT_SECTION = re.compile(r"^projects?$", re.I)
_EDUCATION_SECTION = re.compile(r"^(?:education|academic background)$", re.I)
_SUMMARY_SECTION = re.compile(r"^(?:(?:professional\s+)?summary|profile|objective|about(?:\s+me)?)$", re.I)
_DATE_RANGE = re.compile(r"\b(?:19|20)[0-9]{2}\s*(?:[-–—−]|\bto\b)\s*(?:(?:19|20)[0-9]{2}|present|current|ongoing|now)\b|(?:present|ongoing)\b", re.I)
_ROLE_DATE_RANGE = re.compile(r"\b(?:19|20)[0-9]{2}\s*(?:[-–—−]|\bto\b)\s*(?:(?:19|20)[0-9]{2}|present|current|ongoing|now)\b", re.I)
_ROLE = re.compile(r"\b(?:engineer|developer|manager|designer|analyst|consultant|trainee|lead|tester|specialist|instructor|professor|researcher|founder|director|officer|cto|staff|intern|associate|technician|architect)\b", re.I)
_WORK_VERB = re.compile(r"\b(?:built|build|building|maintained|maintain|operated|operate|deployed|deploy|managed|manage|led|lead|implemented|implement|shipped|ship|migrated|migrate|administered|administer|wrote|write|created|create|designed|design|engineered|architected|automated|supported|support|ran|run|owned|own|delivered|deliver|configured|configure|integrated|integrate|optimized|optimize|reduced|improved|scaled|launched|launch|coded|programmed|developed|develop|tested|test|analyzed|analyze|consulted|coordinated|researched|taught|used|using)\b", re.I)
_SANDBOX_CUE = re.compile(
    r"\b(?:bootcamp|course(?:work)?|tutorial|class\s+project|capstone|"
    r"practice\s+(?:project|exercise|run|session|cluster|environment)|sandbox|"
    r"staging\s+only|qa\s+environment|hackathon|exercise|exercises|"
    r"currently\s+learning|learning\s+the\s+basics|"
    r"(?:self|online|classroom|internal|bootcamp)\s+training|"
    r"(?:training|practice)\s+exercise|"
    r"(?:home|school|class|university)\s+lab|lab\s+(?:assignment|exercise)|"
    r"studying|study|school|university\s+project|personal\s+project|"
    r"prototype|proof\s+of\s+concept|poc|shadow(?:ed|ing)?|"
    r"assisted\s+(?:a|with\s+a|in\s+a)\s+(?:class|course|bootcamp|student|research)\s+project|"
    r"workshop|(?:side|personal|class|school)\s+experiment(?:s)?|experimental\s+(?:setup|only|project)|"
    r"academic|student)\b",
    re.I,
)
_PRODUCTION_CUE = re.compile(r"\b(?:production|prod\b|customers?|customer-facing|live\s+(?:service|system|traffic|billing)|revenue|enterprise)\b", re.I)
_DENIAL_PATTERNS = [
    re.compile(r"\bno\s+(?=(?:(?:production|commercial|professional|enterprise|hands[\s-]?on|industry|practical|working)\s+)?(?:[A-Za-z0-9_.+#-]+\s+){0,4}(?:experience|background|exposure|knowledge|skills?|proficiency|familiarity)\b)", re.I),
    re.compile(r"\bno\s+(?=(?:production|commercial|professional|enterprise|hands[\s-]?on|industry|practical|working)\b)", re.I),
    re.compile(r"\bwithout\s+(?=(?:experience\b|(?:[A-Za-z0-9_.+#-]+\s+){0,3}(?:experience|background|exposure|knowledge)\b))", re.I),
    re.compile(r"\bnever\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed)\b", re.I),
    re.compile(r"\b(?:have|has|had|'ve|’ve)\s+not\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed)\b", re.I),
    re.compile(r"\b(?:haven|hasn|hadn|isn|aren|wasn|weren|don|doesn|didn)['’]t\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed|experienced|proficient|familiar|skilled|comfortable)\b", re.I),
    re.compile(r"\bnot\s+(?:used|worked\s+with|worked\s+in|deployed|written|wrote|touched|shipped|built|programmed|coded|developed|managed|experienced|proficient|familiar|skilled|comfortable)\b(?:\s+(?:with|in|using|of))?", re.I),
    re.compile(r"\b0\s*(?:years?|yrs?)\s+(?:of|with|in)(?:\s+experience\s+(?:with|in))?\b", re.I),
]
_CLAUSE_BREAK = re.compile(r"[.!?](?=\s|$)|;|\b(?:but|however|yet)\b", re.I)
_BARE = re.compile(r"(?:(?:must have |(?:experience|proficiency|knowledge|familiarity) (?:with|in|of) ))?([^\W\d_][\w.+#-]*(?: [\w.+#-]+){0,2})[.!]?", re.I)
_PRODUCTION_REQUIREMENT = re.compile(r"\b(?:production|commercial)\b", re.I)
_ALTERNATIVE = re.compile(r"\b(?:or|either|such as|including|one of|e\.g\.)\b", re.I)


def _normalize_header(line):
    value = line.strip()
    value = re.sub(r"^#{1,6}\s*", "", value)
    value = re.sub(r"^(?:\*\*|__|\*|_)\s*", "", value)
    value = re.sub(r"\s*(?:\*\*|__|\*|_)\s*:", ":", value)
    value = re.sub(r":\s*(?:\*\*|__|\*|_)\s*", ": ", value)
    value = re.sub(r"\s*(?:\*\*|__|\*|_)\s*$", "", value)
    value = re.sub(r"^(?:\*\*|__|\*|_)\s*", "", value)
    value = re.sub(r"\s*(?:\*\*|__|\*|_)\s*$", "", value)
    return value.strip()


def _split_clauses(text):
    clauses = []
    start = 0
    for match in _CLAUSE_BREAK.finditer(text):
        clause = text[start:match.start()].strip()
        if clause:
            clauses.append(clause)
        start = match.end()
    tail = text[start:].strip()
    if tail:
        clauses.append(tail)
    return clauses


def _denial_cue(text):
    best = None
    for pattern in _DENIAL_PATTERNS:
        match = pattern.search(text)
        if not match:
            continue
        if best is None or match.start() < best[0]:
            best = (match.start(), match.end())
    return best


def _analyze_skill(requirement, resume):
    required = {skill["id"]: skill for skill in match_tech_skills(requirement)}
    mentions = []
    denied = set()
    versions = {}
    denials = []
    denial_lines = set()
    in_skills = False
    section = "other"
    bare = _BARE.fullmatch(requirement)
    literal = re.compile(r"(?<![\w.+#-])" + re.escape(bare[1]) + r"(?![\w+#-]|\.[^\W_])", re.I) if not required and bare else None
    offset = 0
    for i, raw in enumerate(resume.split("\n"), 1):
        line = raw.strip()
        normalized = _normalize_header(line)
        header = _SKILLS_HEADER.fullmatch(normalized)
        body = line
        if header:
            in_skills = True
            section = "skills"
            body = header[1] or ""
        elif _END_SKILLS.fullmatch(normalized) or (
                line and _ROLE_DATE_RANGE.search(line)
                and (_ROLE.search(line) or re.search(r"\bat\b", line, re.I) or "|" in line)
                and not re.match(r"^(?:skills?|tools?|technologies?)\s*:", line, re.I)):
            in_skills = False
            section = ("experience" if _WORK_SECTION.fullmatch(normalized)
                       else "projects" if _PROJECT_SECTION.fullmatch(normalized)
                       else "education" if _EDUCATION_SECTION.fullmatch(normalized)
                       else "summary" if _SUMMARY_SECTION.fullmatch(normalized)
                       else "experience" if _ROLE_DATE_RANGE.search(line) else "other")
            if _END_SKILLS.fullmatch(normalized):
                body = ""
        elif _WORK_SECTION.fullmatch(normalized):
            in_skills = False
            section = "experience"
            body = ""
        elif _PROJECT_SECTION.fullmatch(normalized):
            in_skills = False
            section = "projects"
            body = ""
        elif _EDUCATION_SECTION.fullmatch(normalized):
            in_skills = False
            section = "education"
            body = ""
        elif _SUMMARY_SECTION.fullmatch(normalized):
            in_skills = False
            section = "summary"
            body = ""
        elif in_skills and _WORK_VERB.search(line) and not _SANDBOX_CUE.search(line):
            in_skills = False
            section = "experience"
        for clause_text in _split_clauses(body):
            matches = [dict(id=hit["id"], start=hit["start"], end=hit["end"], version=hit.get("version"))
                       for hit in match_tech_skills(clause_text)]
            if literal:
                for match in literal.finditer(clause_text):
                    matches.append(dict(id="", start=match.start(), end=match.end(), version=None))
            if not matches:
                continue
            matches.sort(key=lambda item: item["start"])
            cue = _denial_cue(clause_text)
            if cue is not None:
                recorded = False
                cue_end = cue[1]
                for match in matches:
                    if match["start"] < cue_end:
                        continue
                    mentions.append(dict(id=match["id"], className="negated", version=match["version"], lineNumber=i))
                    if match["id"] in required or not match["id"]:
                        denied.add(match["id"])
                        recorded = True
                if recorded and i not in denial_lines:
                    denial_lines.add(i)
                    char_start = offset + len(raw) - len(raw.lstrip())
                    denials.append(dict(quote=line, charStart=char_start, charEnd=char_start + len(line),
                                        lineNumber=i, attentionMass=0, source="explicit_denial"))
                continue
            sandbox = bool(_SANDBOX_CUE.search(clause_text)) and not _PRODUCTION_CUE.search(clause_text)
            if in_skills:
                class_name = "inventory"
            elif sandbox or (section == "projects" and not _PRODUCTION_CUE.search(clause_text)):
                class_name = "sandbox_training"
            elif (section == "experience" or _WORK_VERB.search(clause_text)
                  or _ROLE.search(clause_text) and (_DATE_RANGE.search(clause_text) or re.search(r"\bat\b", clause_text, re.I))
                  or (_DATE_RANGE.search(clause_text) and re.search(r"\bat\b", clause_text, re.I))):
                class_name = "affirmative_work"
            else:
                class_name = "ambiguous"
            production_clause = bool(_PRODUCTION_CUE.search(clause_text))
            for match in matches:
                mentions.append(dict(id=match["id"], className=class_name, version=match["version"],
                                     lineNumber=i, productionClause=production_clause))
        offset += len(raw) + 1
    work = {mention["id"] for mention in mentions if mention["className"] == "affirmative_work" and mention["id"]}
    inventory = {mention["id"] for mention in mentions if mention["className"] == "inventory" and mention["id"]}
    for mention in mentions:
        if mention["className"] == "negated" or not mention["id"]:
            continue
        major = re.match(r"[0-9]+", mention["version"] or "")
        if major:
            versions.setdefault(mention["id"], set()).add(major[0])
    work_ids, inventory_ids = set(expand_implied_skills(work)), set(expand_implied_skills(inventory))
    subs = [dict(id=key, label=skill["canonical"], presentInWork=key in work_ids,
                 presentInSkillsOnly=key in inventory_ids and key not in work_ids)
            for key, skill in required.items()]
    rules = []
    for key, skill in required.items():
        major = re.match(r"[0-9]+", skill["version"] or "")
        if major and versions.get(key) and major[0] not in versions[key]:
            rules.append(f"major_version_mismatch:{key}")
    alternative = bool(_ALTERNATIVE.search(requirement))
    production_affirmative = False
    if _PRODUCTION_REQUIREMENT.search(requirement) and required:
        target_ids = set(required)
        target_mentions = [mention for mention in mentions if mention["id"] in target_ids]
        if (target_mentions
                and all(mention["className"] in ("sandbox_training", "inventory") for mention in target_mentions)
                and not any(mention["className"] == "affirmative_work" for mention in target_mentions)):
            rules.append("non_production_scope_cap")
        blocked = (any(rule.startswith("major_version_mismatch:") or rule == "non_production_scope_cap" for rule in rules)
                   or any(skill_id not in work_ids for skill_id in target_ids))
        if not blocked:
            def affirmative(skill_id):
                return any(mention["id"] == skill_id and mention["className"] == "affirmative_work"
                           and mention.get("productionClause") for mention in mentions)
            production_affirmative = (any(affirmative(skill_id) for skill_id in target_ids) if alternative
                                      else all(affirmative(skill_id) for skill_id in target_ids))
    explicit = (not alternative and any(skill_id not in work_ids for skill_id in denied)) if required else "" in denied
    return dict(subSkills=subs, denials=denials[:3] if explicit else [], rules=rules,
                productionAffirmative=production_affirmative)


def skill_guard(requirement, resume):
    result = _analyze_skill(requirement, resume)
    return dict(subSkills=result["subSkills"], denials=result["denials"], rules=result["rules"])


def production_scope_rescue(requirement, resume):
    """True when a production-scoped requirement has affirmative production evidence for its skills.

    Non-alternative requirements need every required skill backed by affirmative work in a production
    clause; alternative requirements need any one. Conflicting versions, non-production caps or missing
    required work evidence always block the rescue.
    """
    return bool(_analyze_skill(requirement, resume)["productionAffirmative"])
