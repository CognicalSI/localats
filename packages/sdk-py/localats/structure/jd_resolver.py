import re
import unicodedata
from unicodedata import category

from ..guardrails.tenure_guard import minimum_years
from .tech_skills import match_tech_skills

_QUALIFICATION = r"(?:qualifications|qualfications|qualifcations|requirements|skills|experience)"
_QUALIFY = (
    r"(?:position(?: specific)?|job|role|skill|education) requirements|"
    r"(?:specific|professional|technical and behavioral) qualifications|"
    rf"(?:basic|minimum|essential|required|mandatory|core|key|preferred|desired|desirable|bonus|plus|optional|additional|must[- ]have|nice[- ]to[- ]have|relevant|technical) {_QUALIFICATION}(?:\s*(?:and|&|/)\s*{_QUALIFICATION})*|"
    rf"{_QUALIFICATION}(?:\s*/\s*{_QUALIFICATION})*|"
    r"required|preferred|must[- ]haves?|nice[- ]to[- ]haves?|bonus points|highly desirable|"
    r"what you(?:['’]ll| will)? (?:bring|need|have)|what we (?:look for|(?:are )?looking for|expect of you)|"
    r"what we['’]re looking for|what makes you a good fit|who you are|education|security clearance and export control|"
    r"about you(?: and your skills)?|your (?:key |core |technical )?(?:skills|background|experience)(?:\s*/\s*(?:skills|background|experience))*|"
    r"education\s*(?:and|&|/)\s*experience|(?:core|related|technical\s*(?:and|&)\s*behavioral) competencies|"
    r"knowledge, skills and abilities"
)
_OTHER = (
    r"(?:(?:primary job duties and|primary|key|daily|main|role|roles and|role and|job) )?responsibilities(?: \([^()]+\))?|"
    r"(?:typical )?duties|what (?:you(?:['’]ll| will) (?:do|be doing)|will i do)|"
    r"about (?:the |this )?(?:job|role|position|team)|(?:role|position|job) summary|job description|description|position purpose|essential job functions|"
    r"overview|(?:our )?tech stack(?: \([^()]+\))?|"
    r"(?:position |postion |job |role )?summary|executive summary"
)
_EXCLUDED = (
    r"about (?:us|the company|[\w’'&-]+(?: [\w’'&-]+){0,5})|who we are(?:\s*&\s*what we care about)?|"
    r"(?:business|company) overview|company (?:description|name|culture)|tech breakdown|physical/mental demands|working conditions|"
    r"the offer|what we offer|you will receive(?: the following benefits|\.{3}|…)?|advantages|"
    r"benefits(?: summary)?|perks|health and wellbeing|medical, dental, and vision insurance|vacation\s*/\s*sick time|pto|401\(k\)|"
    r"(?:summary )?(?:compensation|salary|pay)(?:\s*(?:and|&|/)\s*benefits| (?:range|information|disclosure)(?: for [^:\r\n]+)?)?|"
    r"hiring range|salary range|pay range|compensation range|pension(?: contribution| scheme| plan)?|life assurance|private medical(?: insurance| cover)?|"
    r"how to apply|apply now|apply today|work authorization|comprehensive medical coverage(?: at a low cost)?|"
    r"equal (?:employment )?opportunity(?: employer)?|commitment to diversity and inclusion|de&i commitment|fostering a (?:diverse )?workforce|"
    r"(?:candidate |applicant )?(?:data )?privacy(?: policy| notice)?|accommodation and support|reasonable accommodation|drug[- ]free workplace|background check|drug screen|relocation|work shift|"
    r"what(?:['’]s| is) in it for (?:you|me)|why work for [^:\r\n]+|hybrid work model|wellbeing|well-being|culture|"
    r"learning\s*(?:&|and)\s*development|social impact|purpose driven work|accessibility|"
    r"other important information(?: you should know)?|more information about [^:\r\n]+"
)
_HEADING = re.compile(
    r"(?:#{1,6}[^\S\r\n]+)?(?:\*\*)?"
    r"(?:(?P<qualify>" + _QUALIFY + r")|(?P<other>" + _OTHER + r")|(?P<excluded>" + _EXCLUDED + r"))"
    r"(?:\s*\([^()\n]+\)(?=\s*:))?"
    r"(?:\s*\*\*\s*:|\s*:\s*(?:\*\*)?|\s*\*\*(?=\s|$)|(?=\s+[-*•–—]\s)|"
    r"\s*(?:[?…]|\.{3})?(?:\s+#{1,6})?\s*$)",
    re.I,
)
_COLONLESS_QUALIFY = (
    r"what you(?:['’]ll| will)? (?:bring|need|have)|"
    r"what we (?:look for|(?:are )?looking for|expect of you)|"
    r"what we['’]re looking for|what makes you a good fit|who you are|"
    r"about you(?: and your skills)?|"
    r"your (?:key |core |technical )?(?:skills|background|experience)(?:\s*/\s*(?:skills|background|experience))*|"
    r"key qualifications|core qualifications|technical qualifications"
)
_COLONLESS_OTHER = (
    r"overview|role and responsibilities|roles and responsibilities|key responsibilities|responsibilities|"
    r"about (?:the |this )?(?:job|role|position|team)|what you(?:['’]ll| will) do|typical duties|duties"
)
_COLONLESS_EXCLUDED = (
    r"about us|about the company|who we are|benefits|perks|the offer|what we offer|equal opportunity(?: employer)?|"
    r"tech breakdown|candidate privacy notice|applicant privacy notice|"
    r"what(?:['’]s| is) in it for (?:you|me)|why work for [^:\r\n]+|hybrid work model|wellbeing|well-being|culture|"
    r"learning\s*(?:&|and)\s*development|social impact|purpose driven work|accessibility|other important information(?: you should know)?"
)
_COLONLESS = re.compile(
    r"(?<!\w)(?:(?P<qualify>" + _COLONLESS_QUALIFY + r")|(?P<other>" + _COLONLESS_OTHER + r")|(?P<excluded>" + _COLONLESS_EXCLUDED + r"))"
    r"(?=\s+\S|\s*$)",
    re.I,
)
_PREFERRED_HEADER = re.compile(r"^(?:preferred|desired|(?:highly )?desirable|bonus|plus|optional|additional|nice[- ]to[- ]have)\b", re.I)
_PREFER = re.compile(r"\b(?:preferred|optional|nice[- ]to[- ]have|desirable|a plus|bonus|not required)\b", re.I)
_MANDATORY = re.compile(r"\b(?:must|required|mandatory|minimum|at least)\b", re.I)
_ADMIN = re.compile(
    r"^(?:we (?:also )?(?:offer |provide |are an equal)|(?:our |the |actual |base |annual )*(?:salary|compensation|pay)\b|"
    r"the range below reflects\b|(?:job |work )?location\s*:|work schedules?\s*:|medical(?:, dental, and vision)? insurance|"
    r"(?:our |specific |comprehensive )benefits\b|at [^,\r\n]+,\s+we\b|"
    r"paid (?:time off|parental leave|holidays)|(?:vacation\s*/\s*sick time|pto)\b|401\(k\)|"
    r"equal opportunity\b|all qualified applicants will receive consideration\b|you will receive\b|[$€£]\s*[0-9])|"
    r"\b(?:equal (?:employment )?opportunity|affirmative action) (?:employer|commission|for (?:all|qualified) applicants)\b|"
    r"\bprovides? equal (?:employment )?opportunit(?:y|ies)\b|"
    r"\b(?:benefits? (?:package|plans|information)|total (?:rewards|compensation)|"
    r"salary range|sign-on payments|referral (?:bonus|award)|401\(k\)|company culture and benefits|what we offer\b|"
    r"incentive compensation programs?)|https?://\S+/employee-benefits\b|"
    r"\b(?:may be|are) eligible for (?:equity and |annual (?:short|long)-term )?(?:benefits|incentive compensation)\b|"
    r"\b(?:reasonable (?:accommodations?|adjustments?)|accommodations? (?:are |is )?(?:available|provided)|provide (?:reasonable )?accommodations?)\b|"
    r"\b(?:does not (?:unlawfully )?discriminate|discriminat(?:e|ion|ory)|without regard to (?:race|color|religion|sex|gender|national origin|age|disability|veteran|sexual orientation|gender identity)|protected veteran|fostering a (?:diverse )?workforce)\b|"
    r"\b(?:inclusive (?:and accessible )?(?:workplace|environment|employer|culture)|accessible workplace|welcoming (?:workplace|environment))\b|"
    r"\b(?:applicant|candidate) privacy\b|\bprivacy (?:notice|policy|statement)\b|\b(?:personal data (?:protection|processing|privacy)|data protection (?:notice|policy|statement|law|regulation|officer|impact assessment|authority))\b|"
    r"\b(?:background|criminal|reference|credit) (?:check|screening|investigation)\b|\bdrug (?:screen(?:ing)?|test(?:ing)?)\b|\bpre-employment\b|"
    r"\b(?:hiring|pay|salary|compensation|base)\s+range\b|\b(?:pension|life assurance|private medical|annual leave|sick pay|cycle to work)\b|"
    r"\bapply (?:today|now|here)\b|\bvisit\s+https?://\S+|\bcontinuous education\b|\btraining budget\b|"
    r"^(?:we(?:['’]re|['’]ve)?\s+(?:are|offer|provide|believe|help|deliver|have|like|ask|know|want|also|consider|celebrate|recognize|strive|recruit|intend|maintain)|our\s+(?:people|mission|vision|values|employees|clients|customers|team|culture|industry|goal|flexible|comprehensive|benefits|company|client)|join|come join|founded in|for more than \d+|copyright|all rights reserved)\b|"
    r"\b(?:come join|join (?:us|our)|join the [\w ]+ team|founded in \d{4}|for more than \d+\s+years|"
    r"equal opportunity|affirmative action|diversity,?\s+equity|equity,\s+diversity|inclusion within the workplace|"
    r"committed to (?:building|fostering|creating|maintaining|developing|implementing|providing|ensuring|supporting)|"
    r"electronic employment verification|e-verify|background (?:check|investigation)|drug (?:screen|test)|fair chance|"
    r"reasonable accommodation|accommodation requirements?|request (?:for )?(?:assistance|accommodation)|accessibility@|"
    r"application window|expression of interest|unsolicited resumes?|employment agencies|rights reserved|copyright|registered trademark|trademark of|"
    r"pursuant to|protected veteran|qualified applicants regardless|without regard to|"
    r"autodidactic|self[- ]directed|self[- ]starter|self[- ]motivated|team player|"
    r"total rewards|incentive compensation|benefits package|employee resource groups|business resource groups|"
    r"paid time off|paid volunteer|parental leave|maternity leave|paternity leave|medical,? dental|health savings|flexible spending|401\(k\)|"
    r"competitive salary|salary range|base salary|hiring range|compensation range|sign-on bonus|sign-on payments|referral bonus|flex hours|flexible hybrid|work-life balance|annual leave|sick pay|cycle to work|"
    r"wellbeing|well-being|strives? to|best place to work|great place to work|rewards program|company culture|company summary|"
    r"recruits?,?\s+employs?|intends? to maintain|material on this site|has the capabilities)\b|"
    r"^\d+(?:\.\d+)*\s+is\s+required\b|"
    r"\b(?:the job entails|travel may be required|please advise us|please state your request|thank you for considering|"
    r"please click|should this match be identified|expression of interest|electronic employment verification|e-verify|"
    r"all rights reserved|copyright|registered trademark|material on this site|protect yourself from fraudulent|"
    r"more information about [^.!?]{0,80} can be found|applicants should apply|internal or external career site|"
    r"the well-being of [^.!?]{0,60} employees|well-being of [^.!?]{0,60} employees|through diverse networks|"
    r"this requisition|we are not able to sponsor|we are not accepting unsolicited|relocation assistance is available|"
    r"preference will be given|remote work considered|must be within commuting|those in [^.!?]{0,60} commuting|"
    r"pursuant to|fair chance ordinance|reasonable accommodations? for|disability that requires an accommodation|"
    r"accommodation in completing|accessible to all individuals|is committed to building|committed to creating|"
    r"committed to developing|salaries at the time|base salaries|comprehensive package of benefits|"
    r"eligible for (?:a )?comprehensive|equity \(stock\)|sign-on bonus|paid time off|401\(k\)|medical,? dental|"
    r"health savings|flexible spending|employee assistance|work-life balance|parental leave|tuition|"
    r"learning (?:&|and) development|linkedin learning access|autodidactic|self[- ]directed|self[- ]starter|"
    r"self[- ]motivated|eager to learn|passion for|motivated by|comfortable working towards|"
    r"energetic,? flexible|team player|excellent problem-solving skills|strong communication and presentation skills|"
    r"strong problem solving and troubleshooting skills|ability to work independently and part of a team|"
    r"ability to learn quickly|ability to work in (?:team|a fast-paced)|you['’]re collaborative|you love to code|"
    r"you like to ship|you make deadlines|you['’]re really smart|you['’]re curious|you['’]re scrappy|"
    r"you care about the product|you have good values|you want to build|you enjoy|you read and question|"
    r"people know they can count on you|is a leader in|is an award[- ]winning|has the capabilities|"
    r"recruits,?\s+employs?|intends? to maintain|strives? to provide|participates in the electronic)\b",
    re.I,
)
_BENEFIT_START = re.compile(
    r"^(?:(?:company |workplace |occupational |employer )?pension\b|life assurance\b|private medical\b|"
    r"(?:maternity|paternity|parental) leave\b|annual leave\b|cycle to work\b|sick pay\b)",
    re.I,
)
_STANDALONE_URL = re.compile(r"^(?:https?://|www\.)\S+$", re.I)
_EXPLICIT = re.compile(r"\b(?:proficiency|familiarity|fluency|certification|clearance|degree|knowledge of|understanding of|experience (?:with|in|of|using)|[0-9]+\s*\+?\s*years?|(?:you|candidates?) (?:must|need to|should))\b", re.I)
_BULLET_MARKER = r"(?:[-*+•◦▪▫‣⁃∙·●○–—\uf0b7]|\(?[0-9]+[.)])[^\S\r\n]+"
_BULLET = re.compile(r"^" + _BULLET_MARKER, re.U)
_SAFE_BULLET_MARKER = r"(?:[•◦▪▫‣⁃∙·●○])[^\S\r\n]+"
_INLINE_BULLET_MARKER = r"(?:[-*+•◦▪▫‣⁃∙·●○–—\uf0b7]|[0-9]+[.)])[^\S\r\n]+"
_INLINE_BULLET_SAFE = re.compile(r"\s+(?=" + _SAFE_BULLET_MARKER + r")")
_INLINE_BULLET_ALL = re.compile(r"\s+(?=" + _INLINE_BULLET_MARKER + r")")
_DEPENDENT_DURATION = re.compile(r"^(?:with|including|having|possessing|plus|preferably|ideally)\b", re.I)
_DECORATION = re.compile(r"^(?:#{1,6}\s+)?(?:\*\*)?|\*\*$")
_BARE_HEADING = re.compile(
    r"^(?:#{1,6}\s|[^.!?]{1,100}:$|"
    r"(?:summary|desired|preferred|required|qualifications?|requirements?|responsibilities|benefits|overview|"
    r"here['’]s|other important information(?: you should know)?|list of deliverables|skills referential|"
    r"behaviou?ral|transversal|company|great place to work|accessibility|wellbeing|well-being|culture|"
    r"learning\s*(?:&|and)\s*development|social impact|purpose driven work|hybrid work model|"
    r"position summary|postion summary|job summary|role summary|what(?:['’]s| is) in it for (?:you|me)\??|"
    r"why work (?:for|at) [^.!?]{0,60}\??)$)",
    re.I,
)
_SENTENCE_BREAK = re.compile(r"""[.!?]["')\]”’»]*\s+""")
_ABBREVIATION = re.compile(
    r"(?:\b(?:(?:e\.g|i\.e|vs)\.|(?:[a-z]\.){2,}|(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.)|(?:[a-z]\.){2,}[a-z]?\.?)$",
    re.I,
)
_CONTINUATION = re.compile(r"^(?:must (?:also |include)|will also consider|or\b|this (?:includes|means)\b)", re.I)
_REQUIREMENT_START = re.compile(
    r"^(?:(?:minimum |preferred |strong |hands[- ]on |working )?"
    r"(?:experience|knowledge|understanding|familiarity|proficiency|ability|expertise|background)\b|"
    r"(?:at least )?[0-9]+\s*\+?\s*years?\b|(?:bachelor|master)[’']?s\b|"
    r"(?:good|solid|strong) (?:foundation|grounding)\b|"
    r"(?:you (?:must|should|need to)|(?:candidates? )?(?:must|should) (?:have|be able to))\b)", re.I,
)
_METADATA = re.compile(
    r"^(?:(?:primary |other |work )?locations?(?:\s*&\s*hybrid office setup)?|hiring range|"
    r"job title|(?:job )?schedule|organization|department|job id|job type|job category|"
    r"experience level|business unit|career area|type|shift|relocation available|clearance level|"
    r"education level|employment type|standard\s*/\s*permanent|full[- ]time|part[- ]time|in-[a-z]{2}-[a-z]+)(?:\s*:.*)?$", re.I,
)
_MONTH_WORD = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*"
_DATE_BEFORE = re.compile(rf"(?:\d{{4}}|{_MONTH_WORD}[,]?[ \t]+\d{{2,4}}|[0-9]{{1,2}}[/.-]\d{{2,4}})$", re.I)
_DATE_AFTER = re.compile(rf"^(?:\d{{2,4}}|[0-9]{{1,2}}[/.-]\d{{2,4}}|{_MONTH_WORD}[,]?[ \t]+\d{{2,4}})", re.I)


def _overlap(left, right):
    return max(0, min(left["charEnd"], right["charEnd"]) - max(left["charStart"], right["charStart"]))


def _date_like_dash(text, position):
    char = text[position:position + 1]
    if char not in ("-", "–", "—"):
        return False
    before = text[:position].rstrip()
    after = text[position + 1:].lstrip()
    return bool(_DATE_BEFORE.search(before) and _DATE_AFTER.search(after))


def _collect_headings(line, start_index):
    hits = []
    for match in _HEADING.finditer(line, start_index):
        groups = match.groupdict()
        hits.append(dict(index=match.start(), length=match.end() - match.start(), text=match[0], colonless=False,
                         qualify=groups.get("qualify"), other=groups.get("other"), excluded=groups.get("excluded")))
    for match in _COLONLESS.finditer(line, start_index):
        index = match.start()
        if not line[index].isupper():
            continue
        rest = line[match.end():]
        if rest:
            ws = re.match(r"\s+", rest)
            if not ws:
                continue
            after = rest[ws.end():]
            if after:
                next_char = after[0]
                if not (next_char.isupper() or category(next_char)[0] == "N"
                        or next_char in "•◦▪▫‣⁃∙·●○(\"'“‘-*"):
                    continue
        groups = match.groupdict()
        hits.append(dict(index=index, length=match.end() - match.start(), text=match[0], colonless=True,
                         qualify=groups.get("qualify"), other=groups.get("other"), excluded=groups.get("excluded")))
    hits.sort(key=lambda hit: (hit["index"], -hit["length"]))
    kept = []
    last_end = -1
    for hit in hits:
        if hit["index"] < last_end:
            continue
        kept.append(hit)
        last_end = hit["index"] + hit["length"]
    return kept


def _items(job):
    items = []
    section = "open"
    previous = None

    def append(text, offset, *, inline=False):
        nonlocal previous
        starts_bullet = bool(_BULLET.match(text.lstrip()))
        split_all = inline or starts_bullet
        pattern = _INLINE_BULLET_ALL if split_all else _INLINE_BULLET_SAFE
        separators = [piece.end() for piece in pattern.finditer(text) if not _date_like_dash(text, piece.end())]
        bounds = [0, *separators, len(text)]
        for start, end in zip(bounds, bounds[1:]):
            original = text[start:end]
            raw = original.strip()
            if not raw or _BARE_HEADING.search(raw) or _METADATA.fullmatch(raw) or _STANDALONE_URL.match(raw):
                previous = None
                continue
            marker = _BULLET.match(raw)
            quote = _DECORATION.sub("", raw[marker.end() if marker else 0:]).strip()
            if not quote or _BARE_HEADING.search(quote) or _METADATA.fullmatch(quote):
                previous = None
                continue
            char_start = offset + start + original.index(quote)
            char_end = char_start + len(quote)
            if (not marker and previous and previous["bullet"] and quote[0].islower()
                    and not previous["quote"].endswith((".", "!", "?"))
                    and not _ADMIN.search(quote) and not _BENEFIT_START.match(quote)
                    and not _STANDALONE_URL.match(quote)
                    and not re.search(r"\n[^\S\n]*\n", job[previous["charEnd"]:char_start])):
                previous.update(charEnd=char_end, quote=job[previous["charStart"]:char_end])
            else:
                previous = dict(quote=quote, charStart=char_start, charEnd=char_end, section=section, bullet=bool(marker))
                items.append(previous)

    for match in re.finditer(r"[^\r\n]+", job):
        raw_line = match[0]
        line = raw_line.lstrip()
        if not line:
            continue
        offset = match.start() + len(raw_line) - len(line)
        marker = _BULLET.match(line)
        heading_start = marker.end() if marker else 0
        cursor = 0
        inline = False
        for header in _collect_headings(line, heading_start):
            index = header["index"]
            if index < cursor:
                continue
            if index != heading_start:
                if (marker or not line[index - 1].isspace()
                        or not (line[index].isupper() or line[index] in "#*")):
                    continue
            if index > cursor and index != heading_start:
                append(line[cursor:index], offset + cursor, inline=inline)
            if header["qualify"]:
                section = "preferred" if _PREFERRED_HEADER.search(header["qualify"]) else "required"
            elif header["excluded"]:
                section = "excluded"
            else:
                section = "other"
            previous = None
            cursor = index + header["length"]
            inline = True
        append(line[cursor:], offset + cursor, inline=inline)
    return items


def decode_bio(job, tokens, logits):
    spans = []
    current = None
    for i, token in enumerate(tokens):
        row = logits[i + 1]
        tag = row.index(max(row))
        necessity = "required" if tag in (1, 2) else "preferred"
        token_text = job[token.start:token.end]
        current_text = job[current["charStart"]:current["charEnd"]] if current else ""
        gap = job[current["charEnd"]:token.start] if current else ""
        discontinuous = bool(current and token.start > current["charEnd"] and gap.strip())
        boundary = bool(current) and (
            bool(re.search(r"[\r\n]", gap)) or bool(re.search(r"[\r\n]", token_text))
            or bool(re.search(r"""[.!?]["')\]”’»]*\s*$""", current_text))
            or bool(re.search(r"""[.!?]["')\]”’»]*\s+$""", gap))
        )
        if not tag or tag % 2 or discontinuous or boundary or not current or current["necessity"] != necessity:
            current = None
        if not tag or token.start == token.end:
            continue
        if current is None:
            current = dict(quote="", charStart=token.start, charEnd=token.end, necessity=necessity)
            spans.append(current)
        current["charEnd"] = max(current["charEnd"], token.end)
        current["quote"] = job[current["charStart"]:current["charEnd"]]
    return spans


def _span(job, start, end):
    text = job[start:end]
    quote = text.strip()
    start += len(text) - len(text.lstrip())
    return dict(quote=quote, charStart=start, charEnd=start + len(quote))


def _word_char(char):
    return category(char)[0] in "LMN" or char in "_+#"


def _in_word(job, index, item):
    char = job[index]
    return _word_char(char) or (
        char in ".'’-" and item["charStart"] < index < item["charEnd"] - 1
        and _word_char(job[index - 1]) and _word_char(job[index + 1])
    )


def _model_spans(job, item, decoded):
    spans = []
    hits = sorted((hit for hit in decoded if _overlap(hit, item)), key=lambda row: row["charStart"])
    for hit in hits:
        start = max(item["charStart"], hit["charStart"])
        end = min(item["charEnd"], hit["charEnd"])
        while start > item["charStart"] and _in_word(job, start, item) and _in_word(job, start - 1, item):
            start -= 1
        while end < item["charEnd"] and _in_word(job, end - 1, item) and _in_word(job, end, item):
            end += 1
        span = _span(job, start, end)
        if not any(char.isalpha() for char in span["quote"]):
            continue
        if spans and _overlap(spans[-1], span):
            spans[-1].update(_span(job, spans[-1]["charStart"], max(spans[-1]["charEnd"], span["charEnd"])))
        else:
            spans.append(dict(span, necessity=hit["necessity"]))
    return spans


def _sentence_next(char):
    return bool(char) and (char.isupper() or category(char)[0] == "N" or char in "([{\"'“‘«")


def _sentences(job, item):
    quote = item["quote"]
    start = item["charStart"]
    sentences = []
    for boundary in _SENTENCE_BREAK.finditer(quote):
        next_index = boundary.end()
        next_char = quote[next_index] if next_index < len(quote) else ""
        if not _sentence_next(next_char):
            continue
        if _ABBREVIATION.search(quote[:boundary.start() + 1]):
            continue
        end = item["charStart"] + next_index
        sentences.append(_span(job, start, end))
        start = end
    sentences.append(_span(job, start, item["charEnd"]))
    parts = []
    for index, sentence in enumerate(sentences):
        if parts and (_CONTINUATION.search(sentence["quote"])
                      or re.match(r"^([\w-]+):\s+\1\b", sentences[index - 1]["quote"], re.I)):
            parts[-1] = _span(job, parts[-1]["charStart"], sentence["charEnd"])
        else:
            parts.append(sentence)
    return parts


def _necessity_kind(text):
    if _PREFER.search(text):
        return "preferred"
    if _MANDATORY.search(text):
        return "required"
    return None


def _requirement_shaped(text):
    return bool(_EXPLICIT.search(text) or minimum_years(text) is not None or _REQUIREMENT_START.search(text)
                or (_MANDATORY.search(text) and _PREFER.search(text)))


_DURATION_START = re.compile(
    r"^(?:(?:at least|minimum(?: of)?|over|more than|approx(?:imately)?)\s+)?"
    r"(?:[0-9]+(?:\.[0-9]+)?|\(?[0-9]+\)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
    r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b",
    re.I,
)


def _starts_duration(text):
    trimmed = text.strip()
    return minimum_years(trimmed) is not None and bool(_DURATION_START.match(trimmed))


def _clause_parts(job, sentence):
    quote = sentence["quote"]
    candidates = []
    depth = 0
    scanned = 0
    for match in re.finditer(r"[,;]|\b(?:and|or)\b", quote, re.I):
        index = match.start()
        for i in range(scanned, index):
            if quote[i] == "(":
                depth += 1
            elif quote[i] == ")":
                depth = max(0, depth - 1)
        scanned = match.end()
        if depth > 0:
            continue
        if (match[0] == "," and index > 0 and index + 1 < len(quote)
                and quote[index - 1].isdigit() and quote[index + 1].isdigit()):
            continue
        candidates.append((index, match.end() - match.start()))
    cut = 0
    result = []
    for i, (index, length) in enumerate(candidates):
        if index < cut:
            continue
        left_text = quote[cut:index]
        following = next(((c_index, c_length) for c_index, c_length in candidates[i + 1:] if c_index >= index + length), None)
        right_end = following[0] if following else len(quote)
        right_text = quote[index + length:right_end]
        if not left_text.strip() or not right_text.strip():
            continue
        left_necessity = _necessity_kind(left_text)
        right_necessity = _necessity_kind(right_text)
        left_duration = minimum_years(left_text) is not None
        right_duration = minimum_years(right_text) is not None
        necessity_switch = (left_necessity is not None and right_necessity is not None
                            and left_necessity != right_necessity)
        right_stripped = right_text.strip()
        before_stripped = quote[:index].rstrip()
        separator_text = quote[index:index + length].lower()
        duration_break = (left_duration and right_duration
                          and not _DEPENDENT_DURATION.match(right_stripped)
                          and not (quote[index] in ",;" and re.match(r"or\b", right_stripped, re.I))
                          and not (separator_text in ("and", "or")
                                   and before_stripped.endswith((";", ","))))
        requirement_clause_break = (quote[index] == ";"
                                    and bool(_REQUIREMENT_START.search(left_text))
                                    and bool(_REQUIREMENT_START.search(right_text)))
        admin_break = ((_ADMIN.search(left_text) or _BENEFIT_START.match(left_text.strip())) and _requirement_shaped(right_text)
                       or (_ADMIN.search(right_text) or _BENEFIT_START.match(right_text.strip())) and _requirement_shaped(left_text))
        if necessity_switch or duration_break or requirement_clause_break or admin_break:
            result.append(_span(job, sentence["charStart"] + cut, sentence["charStart"] + index))
            cut = index + length
    result.append(_span(job, sentence["charStart"] + cut, sentence["charEnd"]))
    nonempty = [span for span in result if span["quote"]]
    return nonempty if len(nonempty) > 1 else [sentence]


def _split_sentence(job, sentence, spans):
    groups = []
    for source in spans:
        hit = _span(job, max(sentence["charStart"], source["charStart"]), min(sentence["charEnd"], source["charEnd"]))
        if not any(char.isalpha() for char in hit["quote"]):
            continue
        if not groups:
            groups.append(hit)
            continue
        previous = groups[-1]
        gap = job[previous["charEnd"]:hit["charStart"]]
        # The BIO head can start a new span at each skill in a single clause.
        separated = bool(re.search(r"[;|]", gap)) and not re.match(r"\s*(?:and|or)\b", hit["quote"], re.I)
        boundary_char = hit["quote"][:1]
        substantial_gap = (bool(re.search(r"[.;:]", gap)) or len(gap) >= 2
                           or boundary_char.isupper() or boundary_char.isdigit()
                           or boundary_char in "•◦▪▫‣⁃∙·●○-*(")
        new_clause = bool(_REQUIREMENT_START.search(hit["quote"])) and substantial_gap and not re.search(r"[,(/]", gap) \
            and hit["charStart"] > previous["charEnd"] and len(previous["quote"].split()) > 2
        previous_necessity = _necessity_kind(previous["quote"])
        hit_necessity = _necessity_kind(hit["quote"])
        comma_break = "," in gap and not re.search(r"[/(]", gap) and (
            _starts_duration(hit["quote"])
            or (minimum_years(previous["quote"]) is not None and minimum_years(hit["quote"]) is not None)
            or (previous_necessity is not None and hit_necessity is not None and previous_necessity != hit_necessity))
        if separated or new_clause or comma_break:
            groups.append(hit)
        else:
            groups[-1] = _span(job, previous["charStart"], hit["charEnd"])
    return groups if len(groups) > 1 else [sentence]


def _requirement_parts(job, item, spans):
    sentences = _sentences(job, item)
    parts = []
    qualified_section = item["section"] in ("required", "preferred")
    for sentence in sentences:
        for clause in _clause_parts(job, sentence):
            hits = [hit for hit in spans if _overlap(clause, hit)]
            relevant = (qualified_section or len(sentences) == 1 or clause is not sentence or bool(hits)
                        or bool(_REQUIREMENT_START.search(clause["quote"]))
                        or bool(_EXPLICIT.search(clause["quote"]))
                        or minimum_years(clause["quote"]) is not None
                        or bool(_PREFER.search(clause["quote"]) and _MANDATORY.search(clause["quote"])))
            if not relevant:
                continue
            parts.extend(_split_sentence(job, clause, hits) if hits else [clause])
    return parts


def resolve_requirements(job, decoded=()):
    found = {}
    candidates = _items(job)
    structured = any(item["section"] in ("required", "preferred") for item in candidates)
    for item in candidates:
        quote, section = item["quote"], item["section"]
        if not any(char.isalpha() for char in quote):
            continue
        spans = _model_spans(job, item, decoded)
        shaped = _requirement_shaped(quote)
        if section == "excluded" and not spans and not shaped:
            continue
        if not spans:
            if section == "other" and not _REQUIREMENT_START.search(quote):
                continue
            if section == "open" and not (_EXPLICIT.search(quote) or minimum_years(quote) is not None
                                          or _MANDATORY.search(quote) and _PREFER.search(quote)):
                if structured or not item["bullet"] or not match_tech_skills(quote):
                    continue
            if section == "excluded" and not shaped:
                continue
        for part in _requirement_parts(job, item, spans):
            quote = part["quote"]
            if (_ADMIN.search(quote) or _BENEFIT_START.match(quote.strip()) or _STANDALONE_URL.match(quote.strip())
                    or _BARE_HEADING.search(quote) or _METADATA.fullmatch(quote)
                    or not any(char.isalpha() for char in quote)):
                continue
            best = None
            best_overlap = 0
            for span in spans:
                size = _overlap(span, part)
                if size > best_overlap:
                    best = span
                    best_overlap = size
            necessity = ("preferred" if _PREFER.search(quote) else "required" if _MANDATORY.search(quote)
                         else section if section in ("required", "preferred") else
                         best["necessity"] if best is not None else "required")
            key = re.sub(r"[.!?]+$", "", re.sub(r"\s+", " ", quote.lower()))
            if key not in found or found[key]["necessity"] == "preferred" and necessity == "required":
                skills = {hit["id"]: dict(id=hit["id"], label=hit["canonical"]) for hit in match_tech_skills(quote)}
                found[key] = dict(quote=quote, charStart=part["charStart"], charEnd=part["charEnd"],
                                  necessity=necessity, subSkills=list(skills.values()))
    return [dict(item, reqId=f"r{i}") for i, item in enumerate(sorted(found.values(), key=lambda r: r["charStart"]), 1)]


def heading_lines(job):
    spans = []
    for match in re.finditer(r"[^\r\n]+", job):
        raw_line = match[0]
        line = raw_line.lstrip()
        if not line:
            continue
        offset = match.start() + len(raw_line) - len(line)
        marker = _BULLET.match(line)
        heading_start = marker.end() if marker else 0
        hits = _collect_headings(line, heading_start)
        if any(hit["index"] == heading_start for hit in hits):
            spans.append({"charStart": offset, "charEnd": offset + len(line)})
    return spans


def trim_job(job, tokens, limit):
    if len(tokens) <= limit:
        return tokens
    selected = set()
    units = []
    resolved = resolve_requirements(job)
    for req in resolved:
        line_start = job.rfind("\n", 0, req["charStart"]) + 1
        next_newline = job.find("\n", req["charEnd"])
        line_end = len(job) if next_newline == -1 else next_newline
        units.append((line_start, line_end, 4 if req["necessity"] == "required" else 3))
    def covered(unit_start, unit_end):
        return any(_overlap(req, {"charStart": unit_start, "charEnd": unit_end}) > 0 for req in resolved)
    for item in _items(job):
        if covered(item["charStart"], item["charEnd"]):
            continue
        if item["section"] in ("required", "preferred"):
            priority = 2
        elif item["section"] in ("open", "other"):
            priority = 1 if _requirement_shaped(item["quote"]) else 0
        else:
            priority = 0
        units.append((item["charStart"], item["charEnd"], priority))
    units.sort(key=lambda unit: (-unit[2], unit[0]))
    for start, end, _priority in units:
        indexes = [i for i, token in enumerate(tokens)
                   if token.start < end and token.end > start]
        fresh = [index for index in indexes if index not in selected]
        if len(fresh) > limit - len(selected):
            continue
        selected.update(fresh)
    chosen = sorted(selected)
    if not chosen:
        return tokens[:limit]
    result = []
    previous_index = -1
    newline_template = next((token for token in tokens if "\n" in job[token.start:token.end]
                             or "\r" in job[token.start:token.end]), None)
    for index in chosen:
        if previous_index >= 0 and index > previous_index + 1:
            gap_newline = next((tokens[pos] for pos in range(previous_index + 1, index)
                                if ("\n" in job[tokens[pos].start:tokens[pos].end]
                                    or "\r" in job[tokens[pos].start:tokens[pos].end])), None)
            if gap_newline is not None:
                result.append(gap_newline)
            elif newline_template is not None:
                previous = tokens[previous_index]
                result.append(_SyntheticToken(newline_template.id, previous.end, previous.end, "\n"))
        result.append(tokens[index])
        previous_index = index
    return result


class _SyntheticToken:
    __slots__ = ("id", "start", "end", "text")

    def __init__(self, token_id, start, end, text):
        self.id = token_id
        self.start = start
        self.end = end
        self.text = text


def membership_indexes(requirement, tokens):
    start, end = requirement["charStart"], requirement["charEnd"]
    indexes = [i for i, token in enumerate(tokens) if token.start < end and token.end > start]
    if not indexes:
        return []
    if tokens[indexes[0]].start > start or tokens[indexes[-1]].end < end:
        return []
    covered = tokens[indexes[0]].start
    for index in indexes:
        token = tokens[index]
        if token.start > covered and token.end > token.start:
            return []
        covered = max(covered, token.end)
    return indexes if covered >= end else []
