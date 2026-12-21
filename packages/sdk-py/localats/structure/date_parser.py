import re
from datetime import date

_NAMES = (
    "jan january januar janvier", "feb february februar février févr", "mar march märz mars",
    "apr april avril avr", "may mai", "jun june juni juin", "jul july juli juillet", "aug august août",
    "sep sept september septembre", "oct october okt oktober octobre", "nov november novembre",
    "dec december dez dezember déc décembre",
)
_MONTHS = {name: i for i, row in enumerate(_NAMES) for name in row.split()}
_MONTH = "|".join(sorted(_MONTHS, key=len, reverse=True))
_YEAR = "[0-9]{4}"
_POINT = (
    rf"(?:(?:{_MONTH})[.,]?[ \t/]+(?:[’'][0-9]{{2}}|{_YEAR})|"
    r"[Qq][1-4][ \t]*[’']?(?:19|20)[0-9]{2}|"
    r"(?:spring|summer|autumn|fall|winter)[ \t]+[’']?(?:19|20)[0-9]{2}|"
    rf"[0-9]{{1,2}}[./-]{_YEAR}|{_YEAR}[./-][0-9]{{1,2}}|"
    rf"[0-9]{{1,2}}/[0-9]{{2}}|{_YEAR})"
)
_PRESENT = r"present|current(?:ly)?|ongoing|now|today|till date|to date|heute|aktuell|présent|aujourd[’']hui"
_SPACE = r"[ \t]*(?:\r?\n[ \t]*)?"
_RANGE = re.compile(
    r"(?<![\w./])(?:"
    r"(?P<shortStart>(?:19|20)[0-9]{2})[-–—](?P<shortEnd>1[3-9]|[2-9][0-9])(?![\w./])"
    rf"|since[ \t]+(?P<since>{_POINT})"
    rf"|(?P<start>{_POINT}){_SPACE}"
    rf"(?:[-–—−~]|\b(?:to|until|through|thru|bis)\b|(?<![^\W_])à(?![^\W_])){_SPACE}"
    r"(?P<end>" + _POINT + "|" + _PRESENT + r"|(?P<endShort>[0-9]{2})))"
    r"(?![\w/]|[.-][0-9])",
    re.I,
)
_YEAR_ONLY = re.compile(r"^[0-9]{4}$")
_QUARTER = re.compile(r"^q([1-4])[ \t]*[’']?((?:19|20)[0-9]{2})$", re.I)
_SEASON = re.compile(r"^(spring|summer|autumn|fall|winter)[ \t]+[’']?((?:19|20)[0-9]{2})$", re.I)
_NUMERIC_MONTH_YEAR = re.compile(r"^([0-9]{1,2})[./-]([0-9]{2}|[0-9]{4})$")
_NUMERIC_YEAR_MONTH = re.compile(r"^([0-9]{4})[./-]([0-9]{1,2})$")
_NUMERIC_SHORT_MONTH_YEAR = re.compile(r"^([0-9]{1,2})/([0-9]{2})$")
_JOINED_MONTH = re.compile(r"^([a-zà-ÿ]+)\.?([’'][0-9]{2})$")
_PRESENT_RE = re.compile(rf"^(?:{_PRESENT})$", re.I)
_SEASON_MONTH = {"spring": 2, "summer": 5, "autumn": 8, "fall": 8, "winter": 11}


def evaluation_month(value):
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Expected evaluationDate as YYYY-MM-DD")
    parsed = date.fromisoformat(value)
    return parsed.year * 12 + parsed.month - 1


def _expand_year(raw, evaluation):
    if raw.startswith(("'", "’")):
        yy = int(raw[1:])
        return (1900 if yy > (evaluation // 12) % 100 else 2000) + yy
    return int(raw)


def _point_info(text, evaluation):
    value = text.strip().lower().rstrip(",")
    if _YEAR_ONLY.fullmatch(value):
        y = int(value)
        return {"value": y * 12, "precision": "year", "year": y}
    quarter = _QUARTER.fullmatch(value)
    if quarter:
        y = int(quarter[2])
        return {"value": y * 12 + (int(quarter[1]) - 1) * 3, "precision": "quarter", "year": y}
    season = _SEASON.fullmatch(value)
    if season:
        y = int(season[2])
        return {"value": y * 12 + _SEASON_MONTH[season[1]], "precision": "season", "year": y}
    numeric = _NUMERIC_MONTH_YEAR.fullmatch(value)
    if numeric:
        m = int(numeric[1])
        if m < 1 or m > 12:
            return None
        raw_year = numeric[2]
        y = int(raw_year) if len(raw_year) == 4 else _expand_year("'" + raw_year, evaluation)
        return {"value": y * 12 + m - 1, "precision": "month", "year": y}
    y_first = _NUMERIC_YEAR_MONTH.fullmatch(value)
    if y_first:
        m = int(y_first[2])
        if m < 1 or m > 12:
            return None
        y = int(y_first[1])
        return {"value": y * 12 + m - 1, "precision": "month", "year": y}
    short_numeric = _NUMERIC_SHORT_MONTH_YEAR.fullmatch(value)
    if short_numeric:
        m = int(short_numeric[1])
        if m < 1 or m > 12:
            return None
        y = _expand_year("'" + short_numeric[2], evaluation)
        return {"value": y * 12 + m - 1, "precision": "month", "year": y}
    parts = [part for part in re.split(r"[\s.,/-]+", value) if part]
    if len(parts) == 2 and re.match(r"[a-zà-ÿ]", parts[0]) and parts[0] in _MONTHS:
        try:
            y = _expand_year(parts[1], evaluation)
        except ValueError:
            return None
        return {"value": y * 12 + _MONTHS[parts[0]], "precision": "month", "year": y}
    joined = _JOINED_MONTH.fullmatch(re.sub(r"\s+", "", value))
    if joined and joined[1] in _MONTHS:
        y = _expand_year(joined[2], evaluation)
        return {"value": y * 12 + _MONTHS[joined[1]], "precision": "month", "year": y}
    return None


def parse_date_ranges(text, value):
    evaluation = evaluation_month(value)
    intervals = []
    rejected = 0
    seen = set()
    for match in _RANGE.finditer(text):
        signature = (match.start(), match.end())
        if signature in seen:
            continue
        seen.add(signature)
        short_start = match["shortStart"]
        if short_start:
            start_year = int(short_start)
            end_year = (start_year // 100) * 100 + int(match["shortEnd"])
            start_info = {"value": start_year * 12, "precision": "year", "year": start_year}
            end_exclusive = (end_year + 1) * 12
            start_precision, end_precision = "year", "year"
            start_year_cmp, end_year_cmp = start_year, end_year
        else:
            start_text = match["since"] or match["start"]
            start_info = _point_info(start_text, evaluation) if start_text is not None else None
            short_end = match["endShort"]
            end_text = match["end"]
            ongoing = match["since"] is not None or (
                short_end is None and (end_text is None or bool(_PRESENT_RE.fullmatch(end_text))))
            start_precision = start_info["precision"] if start_info else "month"
            start_year_cmp = start_info["year"] if start_info else -1
            end_precision = None
            end_year_cmp = -1
            if ongoing:
                end_exclusive = evaluation + 1
            else:
                if short_end is not None:
                    yy = int(short_end)
                    y = (1900 if yy > (evaluation // 12) % 100 else 2000) + yy
                    end_text = str(y)
                end_info = _point_info(end_text, evaluation)
                if end_info is None:
                    rejected += 1
                    continue
                end_precision = end_info["precision"]
                end_year_cmp = end_info["year"]
                end_exclusive = (end_info["year"] + 1) * 12 if end_info["precision"] == "year" else end_info["value"] + 1
        if start_info is None:
            rejected += 1
            continue
        if end_precision == "year" and start_precision != "year" and start_year_cmp == end_year_cmp:
            rejected += 1
            continue
        start_month = start_info["value"]
        end_month = min(end_exclusive, evaluation + 1)
        if (start_month < 1970 * 12 or start_month > evaluation
                or end_month <= start_month or end_month - start_month > 600):
            rejected += 1
            continue
        intervals.append(dict(quote=match[0], charStart=match.start(), charEnd=match.end(),
                              startMonth=start_month, endMonth=end_month))
    return {"intervals": intervals, "rejected": rejected}
