import re
import unicodedata

from .date_parser import parse_date_ranges

_EDUCATION = re.compile(r"\b(?:bachelor|master(?:'s)? degree|associate(?:'s)? degree|doctoral|doctorate|degree|b\.?\s?s\.?|m\.?\s?s\.?|b\.?\s?a\.?|m\.?\s?a\.?|b\.?\s?(?:tech|sc|eng|a)\b|m\.?\s?(?:tech|sc|eng|ba)\b|ph\.?\s?d|mba|diploma|gpa|graduated|class of|coursework|high school)\b", re.I)
_INSTITUTION = re.compile(r"\b(?:university|college|institute(?: of technology)?|school|academy|polytechnic|stanford|harvard|berkeley|oxford|cambridge|massachusetts institute|california institute|carnegie mellon|georgia institute|université|universität)\b", re.I)
_CERTIFICATION = re.compile(r"\b(?:certified|certifications?|licenses?|credentials?|expires|valid through)\b", re.I)
_NON_WORK = re.compile(r"\b(?:volunteer(?:ing)?|career break|unpaid leave|sabbatical)\b", re.I)
_ROLE = re.compile(r"\b(?:engineer|developer|manager|designer|analyst|consultant|trainee|lead|tester|specialist|instructor|professor|researcher|founder|director|officer|cto|staff|intern|associate|technician|architect)\b", re.I)
_BULLET = re.compile(r"^\s*(?:[-*•▪◦‣]|[0-9]+[.)])\s+")
_HEADING = re.compile(r"^(?:(?:professional|work|career|employment|relevant|technical) )?(experience|employment|work history|career history|education|academic background|certifications?|licenses?|(?:technical |core )?skills|projects|volunteering|awards|summary|languages)\s*:?$", re.I)
_WORK = re.compile(r"(?:experience|employment|history)$", re.I)
_CAREER_BREAK = re.compile(r"\b(?:career break|unpaid leave|sabbatical)\b", re.I)
_SECTION_MARKER = re.compile(r"\b(?:(?:professional|work|career|employment|relevant|technical)\s+)?(?:experience|employment|work history|career history|education|academic background|certifications?|licenses?|skills|projects|volunteering|awards|summary|languages)\s*:", re.I)
_SENTENCE_END = re.compile(r"""[.!?]["')\]]*""")
_ABBREVIATION = re.compile(r"(?:\b(?:(?:e\.g|i\.e|vs)\.|(?:[a-z]\.){2,}|(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.)|(?:[a-z]\.){2,}[a-z]?\.?)$", re.I)


def _heading_text(line):
    value = line.strip()
    value = re.sub(r"^#{1,6}\s*", "", value)
    value = re.sub(r"^(?:\*\*|\*|__|_)\s*", "", value)
    value = re.sub(r"\s*(?:\*\*|\*|__|_)$", "", value)
    return value.strip()


def _years(intervals):
    end = months = 0
    for row in sorted(intervals, key=lambda entry: entry["startMonth"]):
        months += max(0, row["endMonth"] - max(end, row["startMonth"]))
        end = max(end, row["endMonth"])
    return months / 12


def _clause_chunks(text, line, intervals):
    raw = text[line["start"]:line["end"]]
    base = line["start"]
    line_intervals = [row for row in intervals if row["charEnd"] > line["start"] and row["charStart"] < line["end"]]

    def inside(position):
        return any(row["charStart"] <= position < row["charEnd"] for row in line_intervals)

    cuts = {0, len(raw)}
    for marker in _SECTION_MARKER.finditer(raw):
        if marker.start() > 0 and not inside(base + marker.start()):
            cuts.add(marker.start())
    for match in _SENTENCE_END.finditer(raw):
        punctuation = base + match.start()
        end_index = match.end()
        if inside(punctuation):
            continue
        rest = raw[end_index:]
        whitespace = re.match(r"^\s+", rest)
        if not whitespace:
            continue
        next_index = whitespace.end()
        if next_index >= len(rest):
            continue
        next_char = rest[next_index]
        category = unicodedata.category(next_char)
        if not (next_char.isupper() or category[0] == "N" or next_char in "\"'“”‘’("):
            continue
        if _ABBREVIATION.search(raw[max(0, match.start() - 12):match.start() + 1]):
            continue
        cuts.add(end_index)
    for index, char in enumerate(raw):
        if inside(base + index):
            continue
        if char == ";":
            cuts.add(index + 1)
        if char in "•▪◦‣":
            cuts.add(index)
    ordered = sorted(cuts)
    chunks = []
    for left, right in zip(ordered, ordered[1:]):
        if right > left:
            chunks.append((base + left, base + right))
    return chunks


def _local_clause(text, line, row, intervals):
    chunks = _clause_chunks(text, line, intervals)
    chunk = next((entry for entry in chunks if entry[0] <= row["charStart"] < entry[1]),
                 (line["start"], line["end"]))
    in_chunk = sorted((entry for entry in intervals
                       if entry["charEnd"] > chunk[0] and entry["charStart"] < chunk[1]),
                      key=lambda entry: entry["charStart"])
    if len(in_chunk) <= 1:
        return text[chunk[0]:chunk[1]].strip()
    position = next((i for i, entry in enumerate(in_chunk)
                     if entry["charStart"] == row["charStart"] and entry["charEnd"] == row["charEnd"]), -1)
    if position < 0:
        position = next((i for i, entry in enumerate(in_chunk)
                         if entry["charStart"] <= row["charStart"] < entry["charEnd"]), -1)
    previous_end = in_chunk[position - 1]["charEnd"] if position > 0 else chunk[0]
    next_start = in_chunk[position + 1]["charStart"] if 0 <= position < len(in_chunk) - 1 else chunk[1]
    return text[max(chunk[0], previous_end):min(chunk[1], next_start)].strip()


def parse_timeline(text, date, uncertain_layout=False):
    parsed = parse_date_ranges(text, date)
    lines = []
    for match in re.finditer(r"[^\n]+", text):
        raw = match[0]
        lines.append(dict(start=match.start(), end=match.end(), text=raw.strip(),
                          raw_start=match.start() + len(raw) - len(raw.lstrip())))
    intervals, excluded, diagnostics = [], [], []
    used, scope, row_index = set(), "", 0
    for index, line in enumerate(lines):
        header = _HEADING.fullmatch(_heading_text(line["text"]))
        if header:
            scope = header[1].lower()
        while row_index < len(parsed["intervals"]) and parsed["intervals"][row_index]["charStart"] < line["end"]:
            row = parsed["intervals"][row_index]
            row_index += 1
            local = _local_clause(text, line, row, parsed["intervals"])
            used.add(index)
            prefix = text[line["start"]:row["charStart"]].strip()
            if (not prefix or re.fullmatch(r"[(|:–—-]+", prefix)) and index:
                previous = lines[index - 1]
                if (previous and not _HEADING.fullmatch(_heading_text(previous["text"]))
                        and not _BULLET.match(previous["text"]) and index - 1 not in used
                        and line["start"] - previous["end"] <= 2):
                    local = previous["text"] + " " + local
                    used.add(index - 1)
            if index and index - 1 not in used:
                previous = lines[index - 1]
                adjacent_role = (_ROLE.search(previous["text"]) and not _BULLET.match(previous["text"])
                                 and not _CERTIFICATION.search(previous["text"]))
                adjacent_degree = (re.search("education|academic", scope) and _EDUCATION.search(previous["text"])
                                   and re.match(r"^[A-Z][A-Z0-9&. ]{1,23}\s*\|", local))
                if line["start"] - previous["end"] <= 2 and (adjacent_role and _INSTITUTION.search(local) or adjacent_degree):
                    local = previous["text"] + " " + local
                    used.add(index - 1)
            hired = bool(re.search(r"\b(?:at|employed by)\b", local, re.I))
            occupation = bool(_ROLE.search(local)) or hired or bool(
                re.search(r"\b[^|]+\s+at\s+[^|]+", local, re.I)) and not _EDUCATION.search(local)
            cert_scope = bool(re.fullmatch(r"(?:certifications?|licenses?)", scope))
            edu_scope = bool(re.fullmatch(r"(?:education|academic background)", scope))
            if _CERTIFICATION.search(local) and not hired or cert_scope and not hired:
                excluded.append(dict(row, reason="certification"))
            elif _NON_WORK.search(local) and not hired:
                excluded.append(dict(row, reason="non_work"))
            elif not hired and (edu_scope or _EDUCATION.search(local)
                                or not occupation and _INSTITUTION.search(local)):
                excluded.append(dict(row, reason="education"))
            else:
                intervals.append(dict(row, kind="internship" if re.search(r"\bintern(?:ship)?\b", local, re.I) else "work"))
                scope = "experience"
            next_index = index + 1
            while next_index < len(lines) and lines[next_index]["start"] < row["charEnd"]:
                used.add(next_index)
                next_index += 1
    scope = ""
    for index, line in enumerate(lines):
        header = _HEADING.fullmatch(_heading_text(line["text"]))
        if header:
            scope = header[1].lower()
        if any(line["start"] <= interval["charStart"] < line["end"] for interval in intervals):
            scope = "experience"
        if header or index in used or _BULLET.match(line["text"]) or not line["text"]:
            continue
        bullets = index + 1 < len(lines) and _BULLET.match(lines[index + 1]["text"])
        if (len(line["text"]) <= 110 and not line["text"].endswith((".", "!", "?"))
                and not _CERTIFICATION.search(line["text"]) and not _EDUCATION.search(line["text"])):
            if (_WORK.search(scope) and (bullets or _ROLE.search(line["text"]) or "|" in line["text"])
                    or _ROLE.search(line["text"]) and re.search(r"\||\bat\b", line["text"], re.I)):
                diagnostics.append("undated_role")
                break
    if parsed["rejected"]:
        diagnostics.append("invalid_date_range")
    if uncertain_layout:
        diagnostics.append("uncertain_document_layout")
    for line in lines:
        if not _CAREER_BREAK.search(line["text"]):
            continue
        dated_break = any(interval["reason"] == "non_work"
                          and line["start"] <= interval["charStart"] < line["end"] for interval in excluded)
        if not dated_break:
            diagnostics.append("career_break")
            break
    work = [row for row in intervals if row["kind"] == "work"]
    confidence = ("ambiguous" if any(code != "invalid_date_range" for code in diagnostics)
                  else "partial" if parsed["rejected"] or not work else "complete")
    return dict(careerYears=_years(work), internshipYears=_years([i for i in intervals if i["kind"] == "internship"]),
                confidence=confidence, intervals=intervals, excludedIntervals=excluded, diagnostics=diagnostics)
