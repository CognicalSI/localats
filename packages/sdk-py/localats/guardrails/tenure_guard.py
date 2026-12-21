import re

from ..structure.tech_skills import expand_implied_skills, match_tech_skills

_ONES = "one two three four five six seven eight nine".split()
_TEENS = "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
_TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
_AMOUNT = rf"(?:[0-9]+(?:\.[0-9]+)?|(?:{'|'.join(_TENS)})(?:[ \t-]+(?:{'|'.join(_ONES)}))?|(?:{'|'.join(_ONES + _TEENS)}))"
_QUANTITY = rf"(?:\b{_AMOUNT}(?:\s*\({_AMOUNT}\))?|\({_AMOUNT}\))"
_YEARS = re.compile(
    rf"({_QUANTITY})(?:\s*(?:[-–—−]|\bto\b)\s*{_QUANTITY}|\s*\+|\s+or\s+more)?\s*(years?|yrs?|months?|mos?)\b",
    re.I,
)
_NEGATIVE_TAIL = re.compile(
    r"(?:\bup\s+to|\bwithin(?:\s+(?:the|last|past))*|\bover\s+the\s+(?:last|past)|\bduring\s+the\s+(?:last|past)|"
    r"\bin\s+the\s+(?:last|past)|\bfor\s+the\s+(?:last|past)|\b(?:for\s+a\s+)?duration\s+of|\bcelebrat(?:e|es|ed|ing)|\banniversary|\bafter|\bbefore|\bnext|\bevery|\bper)$",
    re.I,
)
_NEGATIVE_HEAD = re.compile(
    r"^\s*[-]?\s*(?:old\b|of\s+age\b|ago\b|degree\b|diploma\b|bachelor|master|ph\.?d|warranty\b|contract\b|program\b|course\b|curriculum\b|anniversary\b)",
    re.I,
)
_VERIFIED_TENURE_CLAUSE = re.compile(
    r"^\s*(?:(?:at\s+least|minimum(?:\s+of)?|over|more\s+than)\s+)?"
    r"(?:[0-9]+(?:\.[0-9]+)?|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ \t-]+(?:one|two|three|four|five|six|seven|eight|nine))?|"
    r"(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen))"
    r"\s*(?:\+|\s+or\s+more)?\s*(?:years?|yrs?)\s+(?:of\s+)?"
    r"(?:(?:hands[\s-]?on|professional|production|commercial|industry|working|relevant|engineering|software|technical)\s+){0,4}"
    r"experience\s+(?:with|in|of|using)\s+[^\n.;!?]+[.!]?\s*$",
    re.I,
)
_UNVERIFIED_TENURE_EXTRA = re.compile(
    r"\b(?:including|includes|plus|preferred|preferably|ideally|desirable|degree|bachelor|master|phd|doctorate|"
    r"equivalent|such\s+as|e\.g\.|i\.e\.|as\s+well\s+as|"
    r"and\s+(?:experience|knowledge|ability|familiarity|proficiency)|building|developing|designing|leading|managing|supporting|operating)\b",
    re.I,
)


def _clean_verified_tenure_clause(text):
    return bool(_VERIFIED_TENURE_CLAUSE.match(text)) and not bool(_UNVERIFIED_TENURE_EXTRA.search(text))


_ROLE_TERM = re.compile(
    r"\b(?:engineer(?:ing)?|developer|manager|management|designer|analyst|consultant|lead|leadership|tester|specialist|"
    r"instructor|professor|researcher|founder|director|officer|cto|staff|intern(?:ship)?|associate|technician|architect|"
    r"software|backend|frontend|full[- ]stack|data|devops|platform|security|support|sales|cashier|operations|finance|design|product)\b",
    re.I,
)


def _match_value(match):
    quantity = match[1]
    unit = (match[2] or "years").lower()
    before = match.string[:match.start()].rstrip()
    after = match.string[match.end():]
    if _NEGATIVE_TAIL.search(before) or _NEGATIVE_HEAD.search(after):
        return None
    value = quantity.lower()
    value = value[1:-1] if value.startswith("(") else value.split("(")[0].strip()
    if value[:1].isdigit():
        number = float(value)
    else:
        first, *rest = re.split(r"[ \t-]+", value)
        if first in _TENS:
            number = (_TENS.index(first) + 2) * 10 + (_ONES.index(rest[0]) + 1 if rest else 0)
        elif first in _ONES:
            number = _ONES.index(first) + 1
        else:
            number = _TEENS.index(first) + 10
    if unit.startswith(("mo",)):
        number /= 12
    return number


def _year_matches(text):
    values = []
    for match in _YEARS.finditer(text):
        value = _match_value(match)
        if value is not None:
            values.append(value)
    return values


def minimum_years(text):
    values = _year_matches(text)
    return values[0] if values else None


def alternative(text):
    return bool(re.search(r"\b(?:degree|bachelor|master|doctorate|phd|diploma)\b", text, re.I)
                and re.search(r"\b(?:or(?!\s+more\b)|equivalent|in lieu)\b", text, re.I))


def _union_months(intervals):
    end = months = 0
    for row in sorted(intervals, key=lambda entry: entry["startMonth"]):
        months += max(0, row["endMonth"] - max(end, row["startMonth"]))
        end = max(end, row["endMonth"])
    return months


def _role_block(resume, all_intervals, row):
    line_start = resume.rfind("\n", 0, row["charStart"]) + 1
    line_end_index = resume.find("\n", row["charStart"])
    line_end = len(resume) if line_end_index == -1 else line_end_index
    before = sorted((entry for entry in all_intervals
                     if entry["charStart"] < row["charStart"] and entry["charEnd"] > line_start),
                    key=lambda entry: entry["charStart"])
    same_line_before = before[-1] if before else None
    following = sorted((entry for entry in all_intervals if entry["charStart"] > row["charStart"]),
                       key=lambda entry: entry["charStart"])
    next_row = following[0] if following else None
    start = max(line_start, same_line_before["charEnd"]) if same_line_before else line_start
    if next_row is not None:
        if next_row["charStart"] < line_end:
            end = next_row["charStart"]
        else:
            end = max(row["charEnd"], resume.rfind("\n", 0, next_row["charStart"]) + 1)
    else:
        end = len(resume)
    if not same_line_before and start > 0:
        previous_end = start - 1
        previous_start = resume.rfind("\n", 0, previous_end - 1) + 1
        previous = resume[previous_start:previous_end]
        if (previous and not re.match(r"^\s*(?:[-*•]|[0-9]+[.)])\s+", previous)
                and not re.search(r"[.!?]\s*$", previous)
                and not any(previous_start <= entry["charStart"] < start for entry in all_intervals)
                and _ROLE_TERM.search(previous)):
            start = previous_start
    return resume[max(0, start):max(row["charEnd"], end)]


def _verified_work_years(requirement, timeline, resume, required_ids):
    work = [row for row in timeline["intervals"] if row["kind"] == "work"]
    if not work:
        return 0.0
    all_intervals = sorted(list(timeline["intervals"]) + list(timeline["excludedIntervals"]),
                           key=lambda entry: entry["charStart"])
    if required_ids:
        matching = []
        for row in work:
            block = _role_block(resume, all_intervals, row)
            present = set(expand_implied_skills([hit["id"] for hit in match_tech_skills(block)]))
            if all(skill_id in present for skill_id in required_ids):
                matching.append(row)
        return _union_months(matching) / 12
    terms = []
    for term in _ROLE_TERM.findall(requirement.lower()):
        normalized = term.replace("engineering", "engineer").replace("management", "manager").replace("leadership", "lead")
        if normalized not in terms:
            terms.append(normalized)
    if not terms:
        return 0.0
    matching = []
    for row in work:
        block = _role_block(resume, all_intervals, row).lower()
        if any(term in block for term in terms):
            matching.append(row)
    return _union_months(matching) / 12


def tenure_guard(label, requirement, timeline, context=None):
    context = context or {}
    matches = _year_matches(requirement)
    minimum = matches[0] if matches else None
    if minimum is None:
        return {"label": label}
    years, confidence = timeline["careerYears"], timeline["confidence"]
    duration = dict(years=years, required=minimum, timelineConfidence=confidence)
    total_years = years + timeline["internshipYears"]
    if label in ("supported", "partial"):
        if confidence == "complete" and not alternative(requirement):
            if total_years < minimum * 0.85 and (years <= 0 or context.get("denied")):
                return {"label": "contradicted", "duration": duration, "rule": "tenure_contradiction"}
            if label == "supported" and years < minimum:
                return {"label": "partial", "duration": duration, "rule": "tenure_shortfall"}
    elif (label == "contradicted" and not context.get("denied") and confidence == "complete"
          and not alternative(requirement) and len(matches) == 1 and context.get("resume")):
        required_ids = list(dict.fromkeys(context.get("requiredSkillIds") or [hit["id"] for hit in match_tech_skills(requirement)]))
        if _verified_work_years(requirement, timeline, context["resume"], required_ids) >= minimum:
            if required_ids and _clean_verified_tenure_clause(requirement):
                return {"label": "supported", "duration": duration, "rule": "tenure_verified_work_rescue"}
            return {"label": "partial", "duration": duration, "rule": "tenure_verified_work_rescue"}
    return {"label": label, "duration": duration}
