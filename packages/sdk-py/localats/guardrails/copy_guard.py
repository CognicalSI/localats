import unicodedata

from ..normalize import utf16_offsets


def _words(text):
    def alnum(char):
        return unicodedata.category(char)[0] in "LNM"

    tokens = []
    i = 0
    while i < len(text):
        if not alnum(text[i]):
            i += 1
            continue
        start = i
        i += 1
        while i < len(text) and (alnum(text[i]) or text[i] == "." and i + 1 < len(text) and alnum(text[i + 1])):
            i += 1
        if text[i:i + 2] == "++":
            i += 2
        elif text[i:i + 1] in ("+", "#"):
            i += 1
        tokens.append((unicodedata.normalize("NFC", text[start:i]).lower(), start, i))
    return tokens


def _key(tokens):
    return " ".join(word for word, *_ in tokens)


def _overlap(a, b):
    return a["charStart"] < b["charEnd"] and b["charStart"] < a["charEnd"]


def audit_copy(resume, job, requirements, findings):
    jd_grams = set()
    for line in job.replace("\r\n", "\n").split("\n") + [row["quote"] for row in requirements]:
        words = _words(line)
        jd_grams.update(_key(words[i:i + 8]) for i in range(len(words) - 7))
    copied, stuffing_hits = [], []
    tokens = _words(resume)

    def span(first, last):
        start, end = tokens[first][1], tokens[last - 1][2]
        return dict(quote=resume[start:end], charStart=start, charEnd=end)

    last_end = first = 0
    for i in range(len(tokens) - 7):
        if _key(tokens[i:i + 8]) not in jd_grams:
            continue
        if last_end and i >= last_end:
            copied.append(dict(span(first, last_end), kind="verbatim"))
            last_end = 0
        if not last_end:
            first = i
        last_end = i + 8
    if last_end:
        copied.append(dict(span(first, last_end), kind="verbatim"))

    hits = []
    for requirement in requirements:
        phrase = _words(requirement["quote"])
        if len(phrase) < 2:
            continue
        normalized = _key(phrase)
        for i, token in enumerate(tokens):
            if token[0] == phrase[0][0] and _key(tokens[i:i + len(phrase)]) == normalized:
                hits.append((span(i, i + len(phrase)), requirement["reqId"], normalized, i, i + len(phrase)))

    hits.sort(key=lambda hit: hit[0]["charStart"])
    u16 = utf16_offsets(resume)
    stuff = None
    for index, (hit, _, _, first, _) in enumerate(hits):
        start = hit["charStart"]
        limit = u16[start] + 500
        window = []
        for i in range(index, len(hits)):
            if u16[hits[i][0]["charStart"]] >= limit:
                break
            if u16[hits[i][0]["charEnd"]] <= limit:
                window.append(hits[i])
        if len({phrase for _, _, phrase, *_ in window}) < 6:
            continue
        covered = {i for _, _, _, a, b in window for i in range(a, b)}
        if len(covered) / (max(row[4] for row in window) - first) < 0.6:
            continue
        end = max(row["charEnd"] for row, *_ in window)
        if not stuff or start >= stuff["charEnd"]:
            if stuff:
                copied.append(dict(stuff, kind="stuffing"))
            stuff = dict(charStart=start, charEnd=end, quote=resume[start:end])
        else:
            stuff["charEnd"] = max(stuff["charEnd"], end)
            stuff["quote"] = resume[stuff["charStart"]:stuff["charEnd"]]
        stuffing_hits.extend(window)
    if stuff:
        copied.append(dict(stuff, kind="stuffing"))

    flagged = []
    for finding in findings:
        evidence = finding["evidenceSpans"]
        if finding["label"] != "supported" or not evidence:
            continue
        def is_copy_overlap(item, req_id=finding["reqId"]):
            return (any(copy["kind"] == "verbatim" and _overlap(copy, item) for copy in copied)
                    or any(hit_req == req_id and _overlap(hit, item) for hit, hit_req, *_ in stuffing_hits))
        if is_copy_overlap(evidence[0]):
            flagged.append(finding["reqId"])
            continue
        masses = [float(item.get("attentionMass", 0) or 0) for item in evidence]
        total = sum(mass if mass == mass and abs(mass) != float("inf") else 0 for mass in masses)
        if total <= 0:
            continue
        overlapping = sum(mass for item, mass in zip(evidence, masses)
                          if is_copy_overlap(item) and mass == mass and abs(mass) != float("inf"))
        if overlapping / total >= 0.6:
            flagged.append(finding["reqId"])
    count = sum(any(start < copy["charEnd"] and end > copy["charStart"] for copy in copied)
                for _, start, end in tokens)
    return dict(copiedRatio=count / len(tokens) if tokens else 0,
                copiedSpans=sorted(copied, key=lambda s: s["charStart"]), flaggedRequirementIds=flagged)


def word_count(text):
    return len(_words(text))
