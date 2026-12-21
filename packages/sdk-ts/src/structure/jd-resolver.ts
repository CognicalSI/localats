import type { Necessity, Requirement, Span } from "../types.js";
import type { BpeToken } from "../tokenizer/bpe-tokenizer.js";
import { minimumYears } from "../guardrails/tenure-guard.js";
import { matchTechSkills } from "./tech-skills.js";

const qualification = "(?:qualifications|qualfications|qualifcations|requirements|skills|experience)";
const qualify = [
  "(?:position(?: specific)?|job|role|skill|education) requirements",
  "(?:specific|professional|technical and behavioral) qualifications",
  String.raw`(?:basic|minimum|essential|required|mandatory|core|key|preferred|desired|desirable|bonus|plus|optional|additional|must[- ]have|nice[- ]to[- ]have|relevant|technical) ${qualification}(?:\s*(?:and|&|/)\s*${qualification})*`,
  String.raw`${qualification}(?:\s*/\s*${qualification})*`,
  "required|preferred|must[- ]haves?|nice[- ]to[- ]haves?|bonus points|highly desirable",
  "what you(?:['’]ll| will)? (?:bring|need|have)|what we (?:look for|(?:are )?looking for|expect of you)",
  "what we['’]re looking for|what makes you a good fit|who you are|education|security clearance and export control",
  String.raw`about you(?: and your skills)?|your (?:key |core |technical )?(?:skills|background|experience)(?:\s*/\s*(?:skills|background|experience))*`,
  String.raw`education\s*(?:and|&|/)\s*experience`,
  String.raw`(?:core|related|technical\s*(?:and|&)\s*behavioral) competencies|knowledge, skills and abilities`,
].join("|");
const other = [
  String.raw`(?:(?:primary job duties and|primary|key|daily|main|role|roles and|role and|job) )?responsibilities(?: \([^()]+\))?`,
  "(?:typical )?duties|what (?:you(?:['’]ll| will) (?:do|be doing)|will i do)",
  "about (?:the |this )?(?:job|role|position|team)|(?:role|position|job) summary|job description|description|position purpose|essential job functions",
  String.raw`overview|(?:our )?tech stack(?: \([^()]+\))?`,
  "(?:position |postion |job |role )?summary|executive summary",
].join("|");
const excluded = [
  String.raw`about (?:us|the company|[\p{L}\p{N}_’'&-]+(?: [\p{L}\p{N}_’'&-]+){0,5})|who we are(?:\s*&\s*what we care about)?`,
  "(?:business|company) overview|company (?:description|name|culture)|tech breakdown|physical/mental demands|working conditions",
  String.raw`the offer|what we offer|you will receive(?: the following benefits|\.{3}|…)?|advantages`,
  String.raw`benefits(?: summary)?|perks|health and wellbeing|medical, dental, and vision insurance|vacation\s*/\s*sick time|pto|401\(k\)`,
  String.raw`(?:summary )?(?:compensation|salary|pay)(?:\s*(?:and|&|/)\s*benefits| (?:range|information|disclosure)(?: for [^:\r\n]+)?)?|` +
    `hiring range|salary range|pay range|compensation range|pension(?: contribution| scheme| plan)?|life assurance|private medical(?: insurance| cover)?`,
  "how to apply|apply now|apply today|work authorization|comprehensive medical coverage(?: at a low cost)?",
  "equal (?:employment )?opportunity(?: employer)?|commitment to diversity and inclusion|de&i commitment|fostering a (?:diverse )?workforce",
  "(?:candidate |applicant )?(?:data )?privacy(?: policy| notice)?|accommodation and support|reasonable accommodation|drug[- ]free workplace|background check|drug screen|relocation|work shift|" +
    "what(?:['’]s| is) in it for (?:you|me)|why work for [^:\r\n]+|hybrid work model|wellbeing|well-being|culture|" +
    "learning\\s*(?:&|and)\\s*development|social impact|purpose driven work|accessibility|" +
    "other important information(?: you should know)?|more information about [^:\r\n]+",
].join("|");
const heading = new RegExp(
  String.raw`(?:#{1,6}[^\S\r\n]+)?(?:\*\*)?(?:(?<qualify>${qualify})|(?<other>${other})|(?<excluded>${excluded}))` +
  String.raw`(?:\s*\([^()\n]+\)(?=\s*:))?` +
  String.raw`(?:\s*\*\*\s*:|\s*:\s*(?:\*\*)?|\s*\*\*(?=\s|$)|(?=\s+[-*•–—]\s)|` +
  String.raw`\s*(?:[?…]|\.{3})?(?:\s+#{1,6})?\s*$)`,
  "giu",
);
const colonlessQualify = [
  "what you(?:['’]ll| will)? (?:bring|need|have)",
  "what we (?:look for|(?:are )?looking for|expect of you)",
  "what we['’]re looking for|what makes you a good fit|who you are",
  "about you(?: and your skills)?",
  String.raw`your (?:key |core |technical )?(?:skills|background|experience)(?:\s*/\s*(?:skills|background|experience))*`,
  "key qualifications|core qualifications|technical qualifications",
].join("|");
const colonlessOther = [
  "overview|role and responsibilities|roles and responsibilities|key responsibilities|responsibilities",
  "about (?:the |this )?(?:job|role|position|team)|what you(?:['’]ll| will) do|typical duties|duties",
].join("|");
const colonlessExcluded = [
  "about us|about the company|who we are|benefits|perks|the offer|what we offer|equal opportunity(?: employer)?",
  "tech breakdown|candidate privacy notice|applicant privacy notice",
  String.raw`what(?:['’]s| is) in it for (?:you|me)|why work for [^:\r\n]+|hybrid work model|wellbeing|well-being|culture|` +
    String.raw`learning\s*(?:&|and)\s*development|social impact|purpose driven work|accessibility|other important information(?: you should know)?`,
].join("|");
const colonless = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:(?<qualify>${colonlessQualify})|(?<other>${colonlessOther})|(?<excluded>${colonlessExcluded}))` +
  String.raw`(?=\s+\S|\s*$)`,
  "giu",
);
const preferredHeader = /^(?:preferred|desired|(?:highly )?desirable|bonus|plus|optional|additional|nice[- ]to[- ]have)\b/i;
const prefer = /\b(?:preferred|optional|nice[- ]to[- ]have|desirable|a plus|bonus|not required)\b/i;
const mandatory = /\b(?:must|required|mandatory|minimum|at least)\b/i;
const admin = new RegExp([
  String.raw`^(?:we (?:also )?(?:offer |provide |are an equal)|(?:our |the |actual |base |annual )*(?:salary|compensation|pay)\b|`,
  String.raw`the range below reflects\b|(?:job |work )?location\s*:|work schedules?\s*:|medical(?:, dental, and vision)? insurance|`,
  String.raw`(?:our |specific |comprehensive )benefits\b|at [^,\r\n]+,\s+we\b|`,
  String.raw`paid (?:time off|parental leave|holidays)|(?:vacation\s*/\s*sick time|pto)\b|401\(k\)|`,
  String.raw`equal opportunity\b|all qualified applicants will receive consideration\b|you will receive\b|[$€£]\s*[0-9])|`,
  String.raw`\b(?:equal (?:employment )?opportunity|affirmative action) (?:employer|commission|for (?:all|qualified) applicants)\b|`,
  String.raw`\bprovides? equal (?:employment )?opportunit(?:y|ies)\b|`,
  String.raw`\b(?:benefits? (?:package|plans|information)|total (?:rewards|compensation)|`,
  String.raw`salary range|sign-on payments|referral (?:bonus|award)|401\(k\)|company culture and benefits|what we offer\b|`,
  String.raw`incentive compensation programs?)|https?://\S+/employee-benefits\b|`,
  String.raw`\b(?:may be|are) eligible for (?:equity and |annual (?:short|long)-term )?(?:benefits|incentive compensation)\b|`,
  String.raw`\b(?:reasonable (?:accommodations?|adjustments?)|accommodations? (?:are |is )?(?:available|provided)|provide (?:reasonable )?accommodations?)\b|`,
  String.raw`\b(?:does not (?:unlawfully )?discriminate|discriminat(?:e|ion|ory)|without regard to (?:race|color|religion|sex|gender|national origin|age|disability|veteran|sexual orientation|gender identity)|protected veteran|fostering a (?:diverse )?workforce)\b|`,
  String.raw`\b(?:inclusive (?:and accessible )?(?:workplace|environment|employer|culture)|accessible workplace|welcoming (?:workplace|environment))\b|`,
  String.raw`\b(?:applicant|candidate) privacy\b|\bprivacy (?:notice|policy|statement)\b|\b(?:personal data (?:protection|processing|privacy)|data protection (?:notice|policy|statement|law|regulation|officer|impact assessment|authority))\b|`,
  String.raw`\b(?:background|criminal|reference|credit) (?:check|screening|investigation)\b|\bdrug (?:screen(?:ing)?|test(?:ing)?)\b|\bpre-employment\b|`,
  String.raw`\b(?:hiring|pay|salary|compensation|base)\s+range\b|\b(?:pension|life assurance|private medical|annual leave|sick pay|cycle to work)\b|`,
  String.raw`\bapply (?:today|now|here)\b|\bvisit\s+https?://\S+|\bcontinuous education\b|\btraining budget\b|`,
  String.raw`^(?:we(?:['’]re|['’]ve)?\s+(?:are|offer|provide|believe|help|deliver|have|like|ask|know|want|also|consider|celebrate|recognize|strive|recruit|intend|maintain)|our\s+(?:people|mission|vision|values|employees|clients|customers|team|culture|industry|goal|flexible|comprehensive|benefits|company|client)|join|come join|founded in|for more than \d+|copyright|all rights reserved)\b|`,
  String.raw`\b(?:come join|join (?:us|our)|join the [\w ]+ team|founded in \d{4}|for more than \d+\s+years|`,
  String.raw`equal opportunity|affirmative action|diversity,?\s+equity|equity,\s+diversity|inclusion within the workplace|`,
  String.raw`committed to (?:building|fostering|creating|maintaining|developing|implementing|providing|ensuring|supporting)|`,
  String.raw`electronic employment verification|e-verify|background (?:check|investigation)|drug (?:screen|test)|fair chance|`,
  String.raw`reasonable accommodation|accommodation requirements?|request (?:for )?(?:assistance|accommodation)|accessibility@|`,
  String.raw`application window|expression of interest|unsolicited resumes?|employment agencies|rights reserved|copyright|registered trademark|trademark of|`,
  String.raw`pursuant to|protected veteran|qualified applicants regardless|without regard to|`,
  String.raw`autodidactic|self[- ]directed|self[- ]starter|self[- ]motivated|team player|`,
  String.raw`total rewards|incentive compensation|benefits package|employee resource groups|business resource groups|`,
  String.raw`paid time off|paid volunteer|parental leave|maternity leave|paternity leave|medical,? dental|health savings|flexible spending|401\(k\)|`,
  String.raw`competitive salary|salary range|base salary|hiring range|compensation range|sign-on bonus|sign-on payments|referral bonus|flex hours|flexible hybrid|work-life balance|annual leave|sick pay|cycle to work|`,
  String.raw`wellbeing|well-being|strives? to|best place to work|great place to work|rewards program|company culture|company summary|`,
  String.raw`recruits?,?\s+employs?|intends? to maintain|material on this site|has the capabilities)\b|`,
  String.raw`^\d+(?:\.\d+)*\s+is\s+required\b|`,
  String.raw`\b(?:the job entails|travel may be required|please advise us|please state your request|thank you for considering|`,
  String.raw`please click|should this match be identified|expression of interest|electronic employment verification|e-verify|`,
  String.raw`all rights reserved|copyright|registered trademark|material on this site|protect yourself from fraudulent|`,
  String.raw`more information about [^.!?]{0,80} can be found|applicants should apply|internal or external career site|`,
  String.raw`the well-being of [^.!?]{0,60} employees|well-being of [^.!?]{0,60} employees|through diverse networks|`,
  String.raw`this requisition|we are not able to sponsor|we are not accepting unsolicited|relocation assistance is available|`,
  String.raw`preference will be given|remote work considered|must be within commuting|those in [^.!?]{0,60} commuting|`,
  String.raw`pursuant to|fair chance ordinance|reasonable accommodations? for|disability that requires an accommodation|`,
  String.raw`accommodation in completing|accessible to all individuals|is committed to building|committed to creating|`,
  String.raw`committed to developing|salaries at the time|base salaries|comprehensive package of benefits|`,
  String.raw`eligible for (?:a )?comprehensive|equity \(stock\)|sign-on bonus|paid time off|401\(k\)|medical,? dental|`,
  String.raw`health savings|flexible spending|employee assistance|work-life balance|parental leave|tuition|`,
  String.raw`learning (?:&|and) development|linkedin learning access|autodidactic|self[- ]directed|self[- ]starter|`,
  String.raw`self[- ]motivated|eager to learn|passion for|motivated by|comfortable working towards|`,
  String.raw`energetic,? flexible|team player|excellent problem-solving skills|strong communication and presentation skills|`,
  String.raw`strong problem solving and troubleshooting skills|ability to work independently and part of a team|`,
  String.raw`ability to learn quickly|ability to work in (?:team|a fast-paced)|you['’]re collaborative|you love to code|`,
  String.raw`you like to ship|you make deadlines|you['’]re really smart|you['’]re curious|you['’]re scrappy|`,
  String.raw`you care about the product|you have good values|you want to build|you enjoy|you read and question|`,
  String.raw`people know they can count on you|is a leader in|is an award[- ]winning|has the capabilities|`,
  String.raw`recruits,?\s+employs?|intends? to maintain|strives? to provide|participates in the electronic)\b`,
].join(""), "i");
const benefitStart = /^(?:(?:company |workplace |occupational |employer )?pension\b|life assurance\b|private medical\b|(?:maternity|paternity|parental) leave\b|annual leave\b|cycle to work\b|sick pay\b)/i;
const standaloneUrl = /^(?:https?:\/\/|www\.)\S+$/i;
const explicit = /\b(?:proficiency|familiarity|fluency|certification|clearance|degree|knowledge of|understanding of|experience (?:with|in|of|using)|[0-9]+\s*\+?\s*years?|(?:you|candidates?) (?:must|need to|should))\b/i;
const bulletMarker = String.raw`(?:[-*+•◦▪▫‣⁃∙·●○–—\uf0b7]|\(?[0-9]+[.)])[^\S\r\n]+`;
const bullet = new RegExp(`^${bulletMarker}`, "u");
const safeBulletMarker = String.raw`(?:[•◦▪▫‣⁃∙·●○])[^\S\r\n]+`;
const inlineBulletMarker = String.raw`(?:[-*+•◦▪▫‣⁃∙·●○–—\uf0b7]|[0-9]+[.)])[^\S\r\n]+`;
const inlineBulletSafe = new RegExp(String.raw`\s+(?=${safeBulletMarker})`, "gu");
const inlineBulletAll = new RegExp(String.raw`\s+(?=${inlineBulletMarker})`, "gu");
const dependentDuration = /^(?:with|including|having|possessing|plus|preferably|ideally)\b/i;
const decoration = /^(?:#{1,6}\s+)?(?:\*\*)?|\*\*$/g;
const bareHeading = /^(?:#{1,6}\s|[^.!?]{1,100}:$|(?:summary|desired|preferred|required|qualifications?|requirements?|responsibilities|benefits|overview|here['’]s|other important information(?: you should know)?|list of deliverables|skills referential|behaviou?ral|transversal|company|great place to work|accessibility|wellbeing|well-being|culture|learning\s*(?:&|and)\s*development|social impact|purpose driven work|hybrid work model|position summary|postion summary|job summary|role summary|what(?:['’]s| is) in it for (?:you|me)\??|why work (?:for|at) [^.!?]{0,60}\??)$)/i;
const sentenceBreak = /[.!?]["')\]”’»]*\s+/gu;
const abbreviation = /(?:\b(?:(?:e\.g|i\.e|vs)\.|(?:[a-z]\.){2,}|(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.)|(?:[a-z]\.){2,}[a-z]?\.?)$/i;
const continuation = /^(?:must (?:also |include)|will also consider|or\b|this (?:includes|means)\b)/i;
const repeatedHeading = /^([\p{L}\p{N}_-]+):\s+\1\b/iu;
const requirementStart = new RegExp([
  "^(?:(?:minimum |preferred |strong |hands[- ]on |working )?",
  String.raw`(?:experience|knowledge|understanding|familiarity|proficiency|ability|expertise|background)\b|`,
  String.raw`(?:at least )?[0-9]+\s*\+?\s*years?\b|(?:bachelor|master)[’']?s\b|`,
  String.raw`(?:good|solid|strong) (?:foundation|grounding)\b|`,
  String.raw`(?:you (?:must|should|need to)|(?:candidates? )?(?:must|should) (?:have|be able to))\b)`,
].join(""), "i");
const metadata = /^(?:(?:primary |other |work )?locations?(?:\s*&\s*hybrid office setup)?|hiring range|job title|(?:job )?schedule|organization|department|job id|job type|job category|experience level|business unit|career area|type|shift|relocation available|clearance level|education level|employment type|standard\s*\/\s*permanent|full[- ]time|part[- ]time|in-[a-z]{2}-[a-z]+)(?:\s*:.*)?$/i;
const letter = /\p{L}/u;
const wordChar = /[\p{L}\p{M}\p{N}_+#]/u;
const overlap = (a: Pick<Span, "charStart" | "charEnd">, b: Pick<Span, "charStart" | "charEnd">) =>
  Math.max(0, Math.min(a.charEnd, b.charEnd) - Math.max(a.charStart, b.charStart));

interface Item extends Span { section: Necessity | "open" | "other" | "excluded"; bullet: boolean }
interface HeadingHit {
  index: number; length: number; text: string; colonless: boolean;
  qualify?: string; other?: string; excluded?: string;
}

function collectHeadings(line: string, startIndex: number): HeadingHit[] {
  const hits: HeadingHit[] = [];
  for (const match of line.matchAll(new RegExp(heading.source, heading.flags))) {
    const index = match.index ?? 0;
    if (index < startIndex) continue;
    const groups = match.groups ?? {};
    hits.push({ index, length: match[0].length, text: match[0],
      colonless: false, qualify: groups.qualify, other: groups.other, excluded: groups.excluded });
  }
  for (const match of line.matchAll(new RegExp(colonless.source, colonless.flags))) {
    const index = match.index ?? 0;
    if (index < startIndex) continue;
    if (!/\p{Lu}/u.test(line[index] ?? "")) continue;
    const rest = line.slice(index + match[0].length);
    if (rest) {
      const whitespace = /^\s+/.exec(rest);
      if (!whitespace) continue;
      const after = rest.slice(whitespace[0].length);
      if (after && !/^[\p{Lu}\p{N}•◦▪▫‣⁃∙·●○("'“‘\-*]$/u.test(
        String.fromCodePoint(after.codePointAt(0)!))) continue;
    }
    const groups = match.groups ?? {};
    hits.push({ index, length: match[0].length, text: match[0], colonless: true,
      qualify: groups.qualify, other: groups.other, excluded: groups.excluded });
  }
  hits.sort((a, b) => a.index - b.index || b.length - a.length);
  const kept: HeadingHit[] = [];
  let lastEnd = -1;
  for (const hit of hits) {
    if (hit.index < lastEnd) continue;
    kept.push(hit);
    lastEnd = hit.index + hit.length;
  }
  return kept;
}

function dateLikeDash(text: string, splitPosition: number): boolean {
  const char = text[splitPosition];
  if (!char || !"-–—".includes(char)) return false;
  const before = text.slice(0, splitPosition).trimEnd();
  const after = text.slice(splitPosition + 1).trimStart();
  const monthWord = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*";
  const dateBefore = new RegExp(`(?:\\d{4}|${monthWord}[,]?[ \\t]+\\d{2,4}|[0-9]{1,2}[/.-]\\d{2,4})$`, "i");
  const dateAfter = new RegExp(`^(?:\\d{2,4}|[0-9]{1,2}[/.-]\\d{2,4}|${monthWord}[,]?[ \\t]+\\d{2,4})`, "i");
  return dateBefore.test(before) && dateAfter.test(after);
}

function items(job: string): Item[] {
  const parts: Item[] = [];
  let section: Item["section"] = "open";
  let previous: Item | undefined;

  function append(text: string, offset: number, inline = false) {
    const startsBullet = bullet.test(text.trimStart());
    const splitAll = inline || startsBullet;
    const separators = [...text.matchAll(splitAll ? inlineBulletAll : inlineBulletSafe)]
      .map((piece) => piece.index + piece[0].length)
      .filter((position) => !dateLikeDash(text, position));
    const bounds = [0, ...separators, text.length];
    for (let i = 1; i < bounds.length; i++) {
      const original = text.slice(bounds[i - 1], bounds[i]);
      const raw = original.trim();
      if (!raw || bareHeading.test(raw) || metadata.test(raw) || standaloneUrl.test(raw)) {
        previous = undefined;
        continue;
      }
      const marker = bullet.exec(raw);
      const quote = raw.slice(marker?.[0].length ?? 0).replace(decoration, "").trim();
      if (!quote || bareHeading.test(quote) || metadata.test(quote)) {
        previous = undefined;
        continue;
      }
      const charStart = offset + bounds[i - 1] + original.indexOf(quote);
      const charEnd = charStart + quote.length;
      if (!marker && previous?.bullet && /^\p{Ll}/u.test(quote) &&
          !/[.!?]$/.test(previous.quote) && !admin.test(quote) && !benefitStart.test(quote) &&
          !standaloneUrl.test(quote) && !/\n[^\S\n]*\n/.test(job.slice(previous.charEnd, charStart))) {
        previous.charEnd = charEnd;
        previous.quote = job.slice(previous.charStart, charEnd);
      } else {
        previous = { quote, charStart, charEnd, section, bullet: Boolean(marker) };
        parts.push(previous);
      }
    }
  }

  for (const match of job.matchAll(/[^\r\n]+/g)) {
    const line = match[0].trimStart();
    if (!line) continue;
    const offset = match.index + match[0].length - line.length;
    const marker = bullet.exec(line);
    const headingStart = marker?.[0].length ?? 0;
    let cursor = 0;
    let inline = false;
    for (const header of collectHeadings(line, headingStart)) {
      const index = header.index;
      if (index < cursor) continue;
      if (index !== headingStart) {
        if (marker || !/\s/.test(line[index - 1]) || !/[\p{Lu}#*]/u.test(line[index])) continue;
      }
      if (index > cursor && index !== headingStart) append(line.slice(cursor, index), offset + cursor, inline);
      section = header.qualify ? (preferredHeader.test(header.qualify) ? "preferred" : "required")
        : header.excluded ? "excluded" : "other";
      previous = undefined;
      cursor = index + header.length;
      inline = true;
    }
    append(line.slice(cursor), offset + cursor, inline);
  }
  return parts;
}

export function decodeBio(job: string, tokens: BpeToken[], logits: number[][]): (Span & { necessity: Necessity })[] {
  const spans: (Span & { necessity: Necessity })[] = [];
  let current: (typeof spans)[number] | undefined;
  for (const [i, token] of tokens.entries()) {
    const scores = logits[i + 1];
    const tag = scores.indexOf(Math.max(...scores));
    const necessity = tag === 1 || tag === 2 ? "required" : "preferred";
    const currentText = current ? job.slice(current.charStart, current.charEnd) : "";
    const gap = current ? job.slice(current.charEnd, token.charStart) : "";
    const discontinuous = current && token.charStart > current.charEnd && /\S/.test(gap);
    const boundary = Boolean(current) && (
      /[\r\n]/.test(gap) || /[\r\n]/.test(token.text) ||
      /[.!?]["')\]”’»]*\s*$/.test(currentText) ||
      /[.!?]["')\]”’»]*\s+$/.test(gap)
    );
    if (!tag || tag % 2 || discontinuous || boundary || current?.necessity !== necessity) current = undefined;
    if (!tag || token.charStart === token.charEnd) continue;
    if (!current) {
      current = { quote: "", charStart: token.charStart, charEnd: token.charEnd, necessity };
      spans.push(current);
    }
    current.charEnd = Math.max(current.charEnd, token.charEnd);
    current.quote = job.slice(current.charStart, current.charEnd);
  }
  return spans;
}

type BioSpan = ReturnType<typeof decodeBio>[number];

function spanFrom(job: string, start: number, end: number): Span {
  const text = job.slice(start, end);
  const quote = text.trim();
  const charStart = start + text.length - text.trimStart().length;
  return { quote, charStart, charEnd: charStart + quote.length };
}

function isWordCharacter(job: string, index: number): boolean {
  const unit = job.charCodeAt(index);
  const start = unit >= 0xdc00 && unit <= 0xdfff ? index - 1 : index;
  const point = job.codePointAt(start);
  return point !== undefined && wordChar.test(String.fromCodePoint(point));
}

function inWord(job: string, index: number, item: Item): boolean {
  return isWordCharacter(job, index) || (
    /[.'’-]/.test(job[index]) && item.charStart < index && index < item.charEnd - 1 &&
    isWordCharacter(job, index - 1) && isWordCharacter(job, index + 1)
  );
}

function modelSpans(job: string, item: Item, decoded: BioSpan[]): BioSpan[] {
  const spans: BioSpan[] = [];
  const hits = decoded.filter((hit) => overlap(hit, item)).sort((a, b) => a.charStart - b.charStart);
  for (const hit of hits) {
    let start = Math.max(item.charStart, hit.charStart);
    let end = Math.min(item.charEnd, hit.charEnd);
    while (start > item.charStart && inWord(job, start, item) && inWord(job, start - 1, item)) start--;
    while (end < item.charEnd && inWord(job, end - 1, item) && inWord(job, end, item)) end++;
    const span = spanFrom(job, start, end);
    if (!letter.test(span.quote)) continue;
    const previous = spans.at(-1);
    if (previous && overlap(previous, span)) {
      Object.assign(previous, spanFrom(job, previous.charStart, Math.max(previous.charEnd, span.charEnd)));
    } else {
      spans.push({ ...span, necessity: hit.necessity });
    }
  }
  return spans;
}

function sentencesIn(job: string, item: Item): Span[] {
  let start = item.charStart;
  const sentences: Span[] = [];
  for (const boundary of item.quote.matchAll(sentenceBreak)) {
    const nextIndex = (boundary.index ?? 0) + boundary[0].length;
    const nextChar = item.quote[nextIndex];
    if (!nextChar || !/[\p{Lu}\p{N}(\[{"'“‘«]/u.test(nextChar)) continue;
    if (abbreviation.test(item.quote.slice(0, (boundary.index ?? 0) + 1))) continue;
    const end = item.charStart + nextIndex;
    sentences.push(spanFrom(job, start, end));
    start = end;
  }
  sentences.push(spanFrom(job, start, item.charEnd));
  const parts: Span[] = [];
  for (const [i, sentence] of sentences.entries()) {
    const previous = parts.at(-1);
    if (previous && (continuation.test(sentence.quote) || repeatedHeading.test(sentences[i - 1].quote))) {
      parts[parts.length - 1] = spanFrom(job, previous.charStart, sentence.charEnd);
    } else {
      parts.push(sentence);
    }
  }
  return parts;
}

function necessityKind(text: string): Necessity | null {
  if (prefer.test(text)) return "preferred";
  if (mandatory.test(text)) return "required";
  return null;
}

function requirementShaped(text: string): boolean {
  return explicit.test(text) || minimumYears(text) !== undefined || requirementStart.test(text) ||
    mandatory.test(text) && prefer.test(text);
}

function startsDuration(text: string): boolean {
  const trimmed = text.trim();
  return minimumYears(trimmed) !== undefined &&
    /^(?:(?:at least|minimum(?: of)?|over|more than|approx(?:imately)?)\s+)?(?:[0-9]+(?:\.[0-9]+)?|\(?[0-9]+\)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/i.test(trimmed);
}

function clauseParts(job: string, sentence: Span): Span[] {
  const quote = sentence.quote;
  const candidates: { index: number; length: number }[] = [];
  let depth = 0;
  let scanned = 0;
  for (const match of quote.matchAll(/[,;]|\b(?:and|or)\b/gi)) {
    const index = match.index ?? 0;
    for (let i = scanned; i < index; i++) {
      if (quote[i] === "(") depth++;
      else if (quote[i] === ")") depth = Math.max(0, depth - 1);
    }
    scanned = index + match[0].length;
    if (depth > 0) continue;
    if (match[0] === "," && /\d/.test(quote[index - 1] ?? "") && /\d/.test(quote[index + 1] ?? "")) continue;
    candidates.push({ index, length: match[0].length });
  }
  let cut = 0;
  const result: Span[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const separator = candidates[i];
    if (separator.index < cut) continue;
    const leftText = quote.slice(cut, separator.index);
    const next = candidates.slice(i + 1).find((entry) => entry.index >= separator.index + separator.length);
    const rightEnd = next ? next.index : quote.length;
    const rightText = quote.slice(separator.index + separator.length, rightEnd);
    if (!leftText.trim() || !rightText.trim()) continue;
    const leftNecessity = necessityKind(leftText);
    const rightNecessity = necessityKind(rightText);
    const leftDuration = minimumYears(leftText) !== undefined;
    const rightDuration = minimumYears(rightText) !== undefined;
    const necessitySwitch = leftNecessity !== null && rightNecessity !== null && leftNecessity !== rightNecessity;
    const rightStripped = rightText.trim();
    const beforeStripped = quote.slice(0, separator.index).trimEnd();
    const separatorText = quote.slice(separator.index, separator.index + separator.length).toLowerCase();
    const durationBreak = leftDuration && rightDuration && !dependentDuration.test(rightStripped) &&
      !(/[,;]/.test(quote[separator.index] ?? "") && /^or\b/i.test(rightStripped)) &&
      !((separatorText === "and" || separatorText === "or") && /[;,]\s*$/.test(quote.slice(0, separator.index)));
    const requirementClauseBreak = quote[separator.index] === ";" &&
      requirementStart.test(leftText) && requirementStart.test(rightText);
    const adminBreak = (admin.test(leftText) || benefitStart.test(leftText.trim())) && requirementShaped(rightText) ||
      (admin.test(rightText) || benefitStart.test(rightText.trim())) && requirementShaped(leftText);
    if (necessitySwitch || durationBreak || requirementClauseBreak || adminBreak) {
      result.push(spanFrom(job, sentence.charStart + cut, sentence.charStart + separator.index));
      cut = separator.index + separator.length;
    }
  }
  result.push(spanFrom(job, sentence.charStart + cut, sentence.charEnd));
  const nonempty = result.filter((span) => span.quote.length > 0);
  return nonempty.length > 1 ? nonempty : [sentence];
}

function splitSentence(job: string, sentence: Span, spans: BioSpan[]): Span[] {
  const groups: Span[] = [];
  for (const source of spans) {
    const hit = spanFrom(job, Math.max(sentence.charStart, source.charStart), Math.min(sentence.charEnd, source.charEnd));
    if (!letter.test(hit.quote)) continue;
    const previous = groups.at(-1);
    if (!previous) {
      groups.push(hit);
      continue;
    }
    const gap = job.slice(previous.charEnd, hit.charStart);
    // The BIO head can start a new span at each skill in a single clause.
    const separated = /[;|]/.test(gap) && !/^\s*(?:and|or)\b/i.test(hit.quote);
    const boundaryChar = hit.quote.slice(0, 1);
    const substantialGap = /[.;:]/.test(gap) || gap.length >= 2 ||
      /[\p{Lu}\p{N}•◦▪▫‣⁃∙·●○\-*(]/u.test(boundaryChar);
    const newClause = requirementStart.test(hit.quote) && substantialGap && !/[,(/]/.test(gap)
      && hit.charStart > previous.charEnd && previous.quote.split(/\s+/).length > 2;
    const previousNecessity = necessityKind(previous.quote);
    const hitNecessity = necessityKind(hit.quote);
    const commaBreak = /,/.test(gap) && !/[/(]/.test(gap) &&
      (startsDuration(hit.quote) || minimumYears(previous.quote) !== undefined && minimumYears(hit.quote) !== undefined ||
        (previousNecessity !== null && hitNecessity !== null && previousNecessity !== hitNecessity));
    if (separated || newClause || commaBreak) {
      groups.push(hit);
    } else {
      groups[groups.length - 1] = spanFrom(job, previous.charStart, hit.charEnd);
    }
  }
  return groups.length > 1 ? groups : [sentence];
}

function requirementParts(job: string, item: Item, spans: BioSpan[]): Span[] {
  const sentences = sentencesIn(job, item);
  const parts: Span[] = [];
  const qualifiedSection = item.section === "required" || item.section === "preferred";
  for (const sentence of sentences) {
    for (const clause of clauseParts(job, sentence)) {
      const hits = spans.filter((hit) => overlap(clause, hit));
      const relevant = qualifiedSection || sentences.length === 1 || clause !== sentence || hits.length > 0 ||
        requirementStart.test(clause.quote) || explicit.test(clause.quote) || minimumYears(clause.quote) !== undefined ||
        (prefer.test(clause.quote) && mandatory.test(clause.quote));
      if (!relevant) continue;
      parts.push(...(hits.length ? splitSentence(job, clause, hits) : [clause]));
    }
  }
  return parts;
}

export function resolveRequirements(job: string, decoded: ReturnType<typeof decodeBio> = []): Requirement[] {
  const found = new Map<string, Requirement>();
  const candidates = items(job);
  const structured = candidates.some(({ section }) => section === "required" || section === "preferred");
  for (const item of candidates) {
    const { section } = item;
    if (!letter.test(item.quote)) continue;
    const spans = modelSpans(job, item, decoded);
    const shaped = requirementShaped(item.quote);
    if (section === "excluded" && !spans.length && !shaped) continue;
    if (!spans.length) {
      if (section === "other" && !requirementStart.test(item.quote)) continue;
      if (section === "open" && !(explicit.test(item.quote) || minimumYears(item.quote) !== undefined ||
          mandatory.test(item.quote) && prefer.test(item.quote)) &&
          (structured || !item.bullet || !matchTechSkills(item.quote).length)) continue;
      if (section === "excluded" && !shaped) continue;
    }
    for (const part of requirementParts(job, item, spans)) {
      const { quote, charStart, charEnd } = part;
      if (admin.test(quote) || benefitStart.test(quote.trim()) || standaloneUrl.test(quote.trim()) ||
          bareHeading.test(quote) || metadata.test(quote) || !letter.test(quote)) continue;
      let best: BioSpan | undefined;
      let bestOverlap = 0;
      for (const span of spans) {
        const size = overlap(span, part);
        if (size > bestOverlap) {
          best = span;
          bestOverlap = size;
        }
      }
      const necessity = prefer.test(quote) ? "preferred" : mandatory.test(quote) ? "required"
        : section === "preferred" || section === "required" ? section : best?.necessity ?? "required";
      const key = quote.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
      if (!found.has(key) || found.get(key)?.necessity === "preferred" && necessity === "required") {
        const skills = new Map(matchTechSkills(quote).map(({ id, canonical }) => [id, { id, label: canonical }]));
        found.set(key, { quote, charStart, charEnd, necessity, reqId: "", subSkills: [...skills.values()] });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.charStart - b.charStart)
    .map((item, i) => ({ ...item, reqId: `r${i + 1}` }));
}

export function headingLines(job: string): { charStart: number; charEnd: number }[] {
  const spans: { charStart: number; charEnd: number }[] = [];
  for (const match of job.matchAll(/[^\r\n]+/g)) {
    const raw = match[0];
    const line = raw.trimStart();
    if (!line) continue;
    const offset = match.index + raw.length - line.length;
    const marker = bullet.exec(line);
    const headingStart = marker?.[0].length ?? 0;
    const hits = collectHeadings(line, headingStart);
    if (hits.some((hit) => hit.index === headingStart)) {
      spans.push({ charStart: offset, charEnd: offset + line.length });
    }
  }
  return spans;
}

export function trimJob(job: string, tokens: BpeToken[], limit: number): BpeToken[] {
  if (tokens.length <= limit) return tokens;
  const selected = new Set<number>();
  const units: { charStart: number; charEnd: number; priority: number }[] = [];
  const resolved = resolveRequirements(job);
  for (const req of resolved) {
    const lineStart = job.lastIndexOf("\n", req.charStart - 1) + 1;
    const nextNewline = job.indexOf("\n", req.charEnd);
    const lineEnd = nextNewline === -1 ? job.length : nextNewline;
    units.push({ charStart: lineStart, charEnd: lineEnd, priority: req.necessity === "required" ? 4 : 3 });
  }
  const covered = (unit: { charStart: number; charEnd: number }) =>
    resolved.some((req) => overlap(req, unit) > 0);
  for (const item of items(job)) {
    if (covered(item)) continue;
    const priority = item.section === "required" || item.section === "preferred" ? 2
      : item.section === "open" || item.section === "other"
        ? (requirementShaped(item.quote) ? 1 : 0) : 0;
    units.push({ charStart: item.charStart, charEnd: item.charEnd, priority });
  }
  units.sort((a, b) => b.priority - a.priority || a.charStart - b.charStart);
  for (const unit of units) {
    const indexes = tokens.flatMap((token, i) => overlap(token, unit) ? [i] : []);
    const fresh = indexes.filter((index) => !selected.has(index));
    if (fresh.length > limit - selected.size) continue;
    for (const index of fresh) selected.add(index);
  }
  const chosen = [...selected].sort((a, b) => a - b);
  if (!chosen.length) return tokens.slice(0, limit);
  const newlineTemplate = tokens.find((token) => /[\r\n]/.test(token.text));
  const result: BpeToken[] = [];
  let previousIndex = -1;
  for (const index of chosen) {
    if (previousIndex >= 0 && index > previousIndex + 1 && newlineTemplate) {
      const previous = tokens[previousIndex];
      result.push({ id: newlineTemplate.id, text: "\n", charStart: previous.charEnd, charEnd: previous.charEnd,
        byteStart: previous.byteEnd, byteEnd: previous.byteEnd });
    }
    result.push(tokens[index]);
    previousIndex = index;
  }
  return result;
}

export function membershipIndexes(requirement: Requirement, tokens: BpeToken[]): number[] {
  const indexes = tokens.flatMap((token, i) => overlap(token, requirement) ? [i] : []);
  if (!indexes.length) return [];
  const first = tokens[indexes[0]];
  const last = tokens[indexes[indexes.length - 1]];
  if (first.charStart > requirement.charStart || last.charEnd < requirement.charEnd) return [];
  let covered = first.charStart;
  for (const index of indexes) {
    const token = tokens[index];
    if (token.charStart > covered && token.charEnd > token.charStart) return [];
    covered = Math.max(covered, token.charEnd);
  }
  return covered >= requirement.charEnd ? indexes : [];
}
