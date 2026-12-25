// Words to be written down just as they are said: "the subject will be lunch on Friday", "the body of the email will say …", "start a new
// paragraph and say …". They go into the message in front while the person is still speaking, so no model reads them.
export const dictatedFields = ["to", "subject", "title", "location", "text"] as const;
// `complete`: words after it show that it is over, or it is long enough to be sure of.
export interface Dictated { field: typeof dictatedFields[number]; value: string; complete: boolean }
// A line to a speech service brings what is said without a longer pause as one phrase: "Compose a new email. The subject will be lunch. The
// body will say … Okay, close Safari."
export interface Dictation {
  // One value for each field. While the person speaks on, more of it takes the place of what the first words brought.
  fields: Dictated[];
  // What else is asked for, before those words and after or between them. With `growing` the last words belong to the last of these.
  before?: string;
  after: string[];
  growing: boolean;
  // Sentences that belong to the text or are for Bob, each with the text before it.
  doubts: { text: string; words: string }[];
}

const leads = "(?:all right|alright|okay|ok|yes|so|and|then|now|also|next|great|perfect|good|please|let's|let us|can you|could you|i want you to|i want|i'd like|go ahead and|go ahead"
  + "|just|you can|have|let|for|as for)", lead = "(?:" + leads + "[,:]? )*";
const mail = "(?:e-?mail|mail|message)", thing = "(?:the|this|that|my) (?:\\p{L}+ )?(?:" + mail + "|letter|note|event|meeting|appointment|invite|invitation)";
const its = "(?:the |its |my )?", will = " (?:will|should|shall|must|is going to|to) ", says = "(?:say|says|saying|write|type|put|reads?|starts? with|begins? with)";
const text = "(?:body|text|content)(?: (?:of|for|in) " + thing + ")?";
// "The subject is not right" and "the title is too long" tell Bob what is wrong with it.
const is = " (?:is|says|reads)(?! (?:not|too|still|already|very|quite|a bit|a little|only|fine|good|okay|ok|right|correct|great|perfect|spelled|misspelled|supposed|gone|there|here|now|also|that|what|about|up)\\b)";
const marks = [
  // "The subject line will be this is only a test", "the subject is harbour day", "set the title to Team lunch", "make the subject …".
  its + "(?:" + mail + "(?:'s)? )?(?<named>subject|title|location)(?: line)?(?: (?:of|for|on) " + thing + ")?(?:" + will + "(?:be|say|read)|" + is + "|:)",
  "(?:set|change) " + its + "(?<set>subject|title|location)(?: line)?(?: (?:of|for|on) " + thing + ")? to",
  "make " + its + "(?<made>subject|title|location)(?: line)?(?: (?:say|read))?",
  // "The body of the email will say …", "in the body, write …", "the email should start with …".
  its + "(?:" + text + "|" + mail + "(?: itself| body| text)?)" + will + "(?:say|read|start with|begin with)|" + its + text + " will be",
  "(?:in|into) " + its + text + ",? (?:please )?(?:say|write|type|put|enter)",
  // "Start a new paragraph and say …", "new line, …".
  "(?:(?<opens>start|begin|make|add|open|insert|create) )?(?:a |an |the )?(?:new|next|another) (?<broken>paragraph|line)(?<with>,? (?:(?:and|then|that|which|there|with) )*" + says + ")?",
];
// A mark begins the request, a sentence or a part after a comma. Where the recognizer left the comma out, "and" stands before it.
const mark = new RegExp("(?<=^|[.!?…,;:] |\\S (?=and ))" + lead + "(?:" + marks.join("|") + ")(?<ends>[,:]*)(?= |[.!?]|$)", "giu");
const ofMark = new RegExp("^" + lead + "(?:" + marks.join("|").replaceAll(/\?<\w+>/g, "?:") + ")\\b", "iu");
// "Write the rest" and "write to Dana" name a job, and "write we land at nine" gives the words.
const ownWords = "(?:it (?:will|should) (?:say|read)|say)[,:]*|(?:write|type)(?:[,:]+|(?! (?:the|a|an|some|any|more|another|all|each|every|one|two|three|my|our|your|his|her|their|to|for|down|out|up|back"
  + "|in|on|him|them|me|us)\\b))";
const further = new RegExp("^" + lead + "(?:" + ownWords + ") ", "iu");
// In the middle of a text the sentence has to be for Bob: "now go ahead and say, with love, Robin".
const goesOn = new RegExp("(?<=[.!?…] )(?:" + lead + "(?:go ahead and|i want you to|can you|could you|you can|let's|please) (?:" + ownWords + ")|(?:(?:and|now|then|okay|ok|all right|alright|next|also) )+(?:say|write|type)[,:]+) ", "giu");
// "Say that I'll be late", "the text should be shorter" and "a few words about the picnic" tell what to write and are not the words themselves.
const verb = "(?:is|are|was|were|am|do|does|did|will|would|should|can|could|has|have|had|may|might)";
const composed = new RegExp("^(?:(?:this|these|those|it)(?! " + verb + "\\b| (?:week|weekend|month|year|morning|afternoon|evening|time)\\b|['’]\\p{L})|(?:what|how|why|when|where|who)(?! (?:" + verb + "|about|a|an)\\b|['’]\\p{L})"
  + "|(?:hi|hello|hey|thanks|thank you|goodbye|bye|sorry) to|(?:that|something|anything|nothing|whatever|about|whether|shorter|longer|better|nicer|more|less|different|funnier|funny|formal|polite|bold|bigger|smaller|empty|blank|missing"
  + "|wrong|changed|removed|translated|louder|again|the (?:same|rest|links?|top|first|last|list|name|date|title|subject)|(?:a|an|some|two|three|a few|a couple of) (?:\\p{L}+ )?(?:words?|lines?|sentences?|paragraphs?|invitation"
  + "|apology|poem|joke|story|text|note|message|summary|list|reminder|greeting|recipe|thank)|in (?:hebrew|english|spanish|french|german|arabic|russian|italian|bold)))(?!\\p{L})", "iu");
// The end of a letter stands in a line of its own.
const closing = /^(?:with (?:love|best|kind|warm)|(?:best|kind|warm)(?:est)? (?:regards|wishes)|best,|regards|sincerely|yours|cheers|warmly|love,|see you|talk soon|thanks,|many thanks|thank you,)/i;
// "Hi Dana," keeps its comma at the end of the line.
const greets = /^\n*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b[^.!?,]{0,40},?$/i;
const sending = lead + "send(?: (?:it|that|this|the " + mail + "))?(?: (?:now|off|away|please))*[.!]?$";
const starts = "(?:(?<=^|\\n)|(?<=[.!?…]) )";
const sendsIt = new RegExp(starts + sending, "iu"), onlySends = new RegExp("^" + sending, "iu");
export const sendsNow = (words: string) => onlySends.test(words);
// The last words can be the beginning of a mark: they wait for the next one. While the person speaks on, "and then" can be one as well.
const introduces = new RegExp(starts + lead + leads + "[,.]?$", "iu");
const begins = new RegExp(starts + lead + "(?:(?:start|begin|make|set|change|add|open|insert|create|new|next|another|say|write|type|send|in|into)(?: (?:a|an|the|another))?(?: (?:new|next|another|subject|title|body))?"
  + "|(?:the|its|my)(?: (?:subject|title|body|text|" + mail + "))?(?: line)?(?: of(?: the(?: " + mail + ")?)?)?(?: (?:will|should|is going to|is going|is))?)?[,.]?$", "iu");
// A sentence that begins like this can be for Bob: "okay, go ahead and minimize Safari". In a letter it can ask its reader for something.
const orders = new RegExp("^" + lead + "(?:open|launch|start|run|go|visit|take|bring|pull|switch|show|list|display|look|check|find|search|google|get|give|tell|read|summarize|compare|put|save|copy|paste|write|type|say|enter|click|press"
  + "|select|choose|scroll|close|quit|exit|hide|minimi[sz]e|maximi[sz]e|stop|pause|play|create|make|add|remove|delete|send|reply|move|rename|set|turn|use|draw|sketch|outline|circle|erase|compose|draft|change|replace|undo|redo"
  + "|insert|translate|shorten|fix|correct|rewrite|print|scratch|cancel|forget|remind|call|book|attach|underline|format|bold)\\b", "iu");

const another = new RegExp("\\b(?:another|new|second|next) (?:\\p{L}+ )?(?:" + mail + "|letter|note|document|event|meeting|appointment)\\b", "iu");

// The recognizer begins every phrase with a capital, also one that goes on with a sentence.
const small = new RegExp("^(?:and|or|but|so|because|that|which|who|what|when|where|why|how|if|whether|in|on|at|to|for|with|from|of|about|by|as|than|then|the|an?|this|these|those|my|your|his|her|its|our|their"
  + "|it|we|you|they|he|she|is|are|was|were|will|would|can|could|should|have|has|had|not|also|just|maybe|even|only)\\b", "i");
// A sentence begins with a capital, and "eBay" stays as it is.
const said = (words: string) => /^\p{Ll}+\p{Lu}/u.test(words) ? words : words.charAt(0).toLocaleUpperCase() + words.slice(1);

// An address as it is written, or as it is said: "dana at boats dot example".
const part = "[\\p{L}\\p{N}_+-]+", spelledDot = "(?: dot |\\.)";
const address = new RegExp("(" + part + "(?:" + spelledDot + part + ")*)(?: at |@)(" + part + "(?:" + spelledDot + part + ")+)", "giu");
const goesTo = new RegExp("^" + lead + "(?:(?:send|address|mail|write|make) (?:it|(?:the|this|that) (?:new )?" + mail + ") (?:out )?to|send to|to|(?:the )?(?:recipient|address)(?: (?:is|will be|should be))?|it goes to|it's for|this is for)"
  + "(?: (?:me|myself|him|her|them|\\p{Lu}[\\p{L}'’-]+(?: \\p{Lu}[\\p{L}'’-]+)?))?[,.:]*(?: (?:so|that's|that is|it's|it is|which is|at|the address is|(?:my|his|her|their) (?:e-?mail|address|e-?mail address) is)[,:]?)*[,.: ]*$", "iu");
// Nothing but the address, right after somebody was named: "Compose an email to Dana. So, dana at boats dot example."
const bare = new RegExp("^" + lead + "(?:(?:that's|that is|it's|it is|at|the address is|(?:my|his|her|their) (?:e-?mail|address|e-?mail address) is)[,:]? ?)*[,: ]*$", "iu");
// "Compose a new email to dana at boats dot example": what comes before that opens the message.
const opensTo = new RegExp("(?<=\\b" + mail + ") to(?: \\p{Lu}[\\p{L}'’-]+(?: \\p{Lu}[\\p{L}'’-]+)?)?[,: ]*(?:at )?$", "u");
// Where the words begin that say who gets it, up to the address at `at`: "So let's send the email to myself. So, dana at boats dot example."
function addressed(request: string, at: number, going: boolean): number | undefined {
  const begun = [...request.slice(0, at).matchAll(/(?<=^|[.!?…] )(?=\S)/g)].map(one => one.index).slice(-3).reverse(), [from = at] = begun;
  if (bare.test(request.slice(from, at)) && (going || new RegExp("\\b" + mail + "\\b", "i").test(request.slice(0, from)))) {
    return begun.find(from => goesTo.test(request.slice(from, at).trim())) ?? from;
  }
  return begun.find(from => goesTo.test(request.slice(from, at).trim())) ?? opensTo.exec(request.slice(0, at))?.index;
}
const written = (words: string) => words.toLowerCase().replaceAll(" dot ", ".");

// "Mr. Levi" is no end of a sentence.
const shortened = /(?:^|\s)(?:dr|mr|mrs|ms|st|prof|vs|no|nr)\.$/i;
function sentencesOf(text: string): string[] {
  const all: string[] = [];
  for (const part of text.trim().split(/(?<=[.!?…]) +/).filter(Boolean)) {
    if (all.length && shortened.test(all.at(-1)!)) all[all.length - 1] += " " + part;
    else all.push(part);
  }
  return all;
}

// "All right." and "I think that's good." ask for nothing.
const remark = /^(?:(?:all right|alright|okay|ok|yes|yeah|so|now|well|great|perfect|good|nice|cool|excellent|thanks|thank you|and|then|um+|uh+)(?:[\s,.!]+|$))*(?:$|(?:i (?:think|guess|like|love)|that|this|it|there|we|he|she|they)(?:['’]s)?\b)/i;

interface Mark { at: number; end: number; field: Dictated["field"]; value?: string; gap?: string; job: boolean }


// The places where dictated words begin. `job`: the words after it tell what to write and are not the words themselves.
function marksIn(request: string, going: boolean, continues: boolean): Mark[] {
  const marks: Mark[] = [...request.matchAll(mark)].map(one => {
    const { named, set, made, opens, broken, with: says, ends } = one.groups!, end = one.index + one[0].length;
    return { at: one.index, end, field: ((named ?? set ?? made)?.toLowerCase() ?? "text") as Dictated["field"],
      ...(broken ? { gap: broken.toLowerCase() === "line" ? "\n" : "\n\n" } : {}),
      // "Add a new line about the meeting" tells what the line is about.
      job: opens !== undefined && !says && !ends && /^ *[^\s.!?]/.test(request.slice(end)) || / should (?:be|read)$/i.test(one[0]) && /^[\s,:]*\S+$/.test(request.slice(end)) };
  });
  const more = continues ? further.exec(request) : null;
  if (more) marks.push({ at: 0, end: more[0].length, field: "text", job: false });
  for (const one of request.matchAll(goesOn)) marks.push({ at: one.index, end: one.index + one[0].length, field: "text", job: false });
  for (const one of request.matchAll(address)) {
    const at = addressed(request, one.index, going), end = one.index + one[0].length;
    // "Write an email to dana@boats.example about the tour" is a whole request, and its address no field to fill in first.
    const alone = /^\s*(?:[.!?]|$)/.test(request.slice(end)) || marks.some(({ at }) => at >= end && at <= end + 2);
    if (at !== undefined && alone) marks.push({ at, end, field: "to", value: written(one[1]!) + "@" + written(one[2]!), job: false });
  }
  marks.sort((a, b) => a.at - b.at);
  const kept = marks.filter((one, at) => !marks.slice(0, at).some(before => one.at < before.end));
  return kept.map((one, at) => ({ ...one, job: one.job || one.value === undefined && composed.test(request.slice(one.end, kept[at + 1]?.at).replace(/^[\s,:.!?]+/, "")) }));
}

// A line to a speech service can put dictated words into quotation marks: `The subject will be, "Lunch." The body will say, "We land at nine."`
// The next place shows once the marks before it are gone.
function unquoted(request: string, going: boolean, continues: boolean): string {
  for (const { end } of marksIn(request, going, continues)) {
    const bare = request.slice(0, end) + request.slice(end).replace(/^([\s,:]*)["“]([^"“”]*)["”]?/, "$1$2");
    if (bare !== request) return unquoted(bare, going, continues);
  }
  return request;
}

// What the words dictate. `writing` has the field the words before these went into, and the end of its text, when that window is still in front. `read` tells for a
// sentence that was in doubt whether it belongs to the text. With `plain` words that nothing introduces go on with that text as well, and `early` words are still
// being said.
export function dictation(spoken: string, writing: { field?: string; text?: string } = {},
  { read = new Map(), plain = false, early = false }: { read?: ReadonlyMap<string, boolean>; plain?: boolean; early?: boolean } = {}): Dictation | undefined {
  const { field: last, text: before = "" } = writing, continues = last === "text";
  const request = unquoted(spoken, last !== undefined, continues);
  if (last && sendsNow(request)) return { fields: [], after: [request], growing: true, doubts: [] };
  let words = sendsIt.test(request) ? request : request.replace(begins, "");
  if (early) words = words.replace(introduces, "");
  let found = marksIn(words, last !== undefined, continues);
  // "Then start a new paragraph and say, what": the next word tells whether that is the text or what it is about.
  const open = found.at(-1);
  if (early && open && open.at > 0 && open.job && words.slice(open.end).trim().split(/\s+/).length < 3) {
    words = words.slice(0, open.at);
    found = found.slice(0, -1);
  }
  if (found[0]?.job || !found.length && !plain) return;
  const fields: Dictated[] = [], after: string[] = [], doubts: Dictation["doubts"] = [];
  let ordered = false, gap = "";
  const own = () => fields.find(one => one.field === "text");
  const text = () => (continues ? before : "") + (own() ? (/^\n/.test(own()!.value) || !continues ? "" : " ") + own()!.value : "");
  const write = (value: string) => {
    const there = own();
    if (!there) fields.push({ field: "text", value, complete: true });
    else there.value += (/^\n|^$/.test(value) || /\n$/.test(there.value) ? "" : " ") + value;
  };
  // The sentences after the first one of a text, or after the text that was there. All of them are in doubt with `every`, and else those that sound like an
  // order or are about the text.
  const goOn = (sentences: string[], every: boolean) => {
    for (const sentence of sentences) {
      const order = orders.test(sentence) || ofMark.test(sentence);
      if (sendsNow(sentence) || read.get(sentence) === false) after.push(sentence);
      else if (ordered && !order) after[after.length - 1] += " " + sentence;
      else {
        if (every || order) doubts.push({ text: text(), words: sentence });
        write(goingOn(sentence, text()));
        ordered = false;
        continue;
      }
      ordered = true;
    }
  };
  const marks = found.filter(one => {
    // "The location will be the harbour", in the middle of a text, can be a sentence of it.
    const sentence = sentencesOf(words.slice(one.at))[0]!, inText = one.field !== "text" && one.value === undefined && (continues || found.some(({ at, field }) => field === "text" && at < one.at));
    return !one.job && !(inText && read.get(sentence));
  });
  const goesFurther = words.trimEnd().length < request.trimEnd().length;
  const ahead = sentencesOf(words.slice(0, marks[0]?.at)), asked = continues ? "" : ahead.filter(sentence => !remark.test(sentence)).join(" ");
  if (continues) goOn(ahead, true);
  for (const [at, one] of marks.entries()) {
    // What is said after an order for another message belongs to that one.
    if (another.test(after.at(-1) ?? "")) {
      after[after.length - 1] += " " + words.slice(one.at);
      break;
    }
    const [first = "", ...rest] = sentencesOf(words.slice(one.end, marks[at + 1]?.at).replace(/^[\s,:.!?]+/, ""));
    ordered = false;
    if (one.field === "text") {
      const there = own();
      if (one.gap && there && !greets.test(there.value.split("\n").at(-1)!)) there.value = there.value.replace(/,$/, "");
      gap = one.gap ?? gap;
      if (first) {
        write(gap ? gap + said(first) : goingOn(first, text()));
        gap = "";
      }
      goOn(rest, false);
      continue;
    }
    // One line of words. An order or a question after its sentence is for Bob, and a remark for nobody.
    const value = one.value ?? said(first.replace(/[.,]+$/, "")), known = fields.find(({ field }) => field === one.field);
    if (text() && one.value === undefined) doubts.push({ text: text(), words: sentencesOf(words.slice(one.at))[0]! });
    const complete = goesFurther || marks[at + 1] !== undefined || rest.length > 0 || one.value !== undefined && first !== "";
    if (known) Object.assign(known, { value, complete });
    else if (value) fields.push({ field: one.field, value, complete });
    after.push(...[...(one.value === undefined ? [] : [first]), ...rest].filter(left => !remark.test(left)));
  }
  if (gap) write(gap);
  const growing = !goesFurther && after.length > 0 && after.at(-1)!.endsWith(sentencesOf(words).at(-1) ?? ""), all = own();
  // The first words of a text can still turn out to be something else.
  if (all) all.complete = all.value.trim().split(/\s+/).length >= 4 || goesFurther || after.length > 0 || fields.at(-1) !== all;
  return fields.length || after.length ? { fields, after, growing, doubts, ...(asked ? { before: asked } : {}) } : undefined;
}

// A line to a speech service leaves the mark after the last sentence out. A greeting and the end of a letter have none.
const verbs = "(?:is|are|was|were|am|do|does|did|will|would|should|shall|can|could|may|might|has|have|had)(?:n['’]t)?";
const asks = new RegExp("^(?:(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))[^,]{0,40}, )?(?:(?:and|or|but|so|then|okay|also)[, ]+)*(?:(?:how|what) about\\b|(?:what|who|where|when|why|how|which|whose)(?:['’](?:s|re)|(?: (?!you|we|they|he|she|it|i\\b|the|this|that)\\p{L}+){0,2} " + verbs + ")\\b"
  + "|" + verbs + " (?:you|i|we|they|he|she|it|there|the|this|that|these|those|my|your|his|her|our|their|any\\p{L}*|some\\p{L}*|every\\p{L}*)\\b)", "iu");
export function withEnd(text: string): string {
  const line = text.split("\n").at(-1)!, last = sentencesOf(line).at(-1) ?? "";
  if (!/[\p{L}\p{N}'’)"”]$/u.test(last) || last.split(" ").length < 3 || greets.test(line) || closing.test(line)) return text;
  return text + (asks.test(last) ? "?" : ".");
}

// Words that go on with a text. In the middle of a sentence they begin the way they would be written there.
function goingOn(words: string, text: string): string {
  if (text.trim() && closing.test(words)) return "\n\n" + said(words);
  const inside = /[^\s.!?…:]$/.test(text) && !greets.test(text.split("\n").at(-1)!);
  return inside ? words.replace(small, first => first.toLowerCase()) : said(words);
}
