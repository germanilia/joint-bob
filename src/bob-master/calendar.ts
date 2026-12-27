// Which part of a calendar a request wants to see: "go to the week of the 14th", "what do I have on Wednesday". A model that
// looks for it in a picture of the window goes back and forth between the weeks, so the words are read here, and the
// calendar's own commands or addresses lead there.
export interface Period { view: "day" | "week" | "month"; date: string }

const months = "january february march april may june july august september october november december".split(" ");
const weekdays = "sunday monday tuesday wednesday thursday friday saturday".split(" ");
const counts = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
const ordinals = ("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth "
  + "sixteenth seventeenth eighteenth nineteenth twentieth thirtieth").split(" ");

const at = (year: number, month: number, day: number) => new Date(year, month, day, 12);
const later = (date: Date, days: number) => at(date.getFullYear(), date.getMonth(), date.getDate() + days);
const between = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 86_400_000);
const iso = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, "0")).join("-");
// "Dec" and "Sept" are months too, and "Wed" is a day.
const named = (word: string, names: string[]) => names.findIndex(name => word.length > 2 && name.startsWith(word));

// Words of a date that say nothing about which one it is.
const small = /\b(?:the|of|on|for|from|at|to|that|which|begins?|starts?|starting|beginning|commencing|containing|with|around|s)\b/g;
const spokenDay = new RegExp("\\b(?:(twenty|thirty)[ -])?(" + ordinals.join("|") + ")\\b", "g");
const numbered = (_: string, tens: string | undefined, unit: string) =>
  (tens === "twenty" ? 20 : tens ? 30 : 0) + (unit === "thirtieth" ? 30 : ordinals.indexOf(unit) + 1) + "th";

const numberAlone = new RegExp("^(?:\\d{1,2}(?:st|nd|rd|th)|(?:(?:twenty|thirty) )?(?:" + ordinals.join("|") + "))$");
const near = /^(?:today|tonight|tomorrow|yesterday)$/;
// "The week of …" is still being said.
const unended = /\b(?:the|of|on|in|for|from|to|at|that|begins?|starts?|starting|beginning)\s*$/i;

// Takes what a pattern matches out of the words. What is left at the end was not understood.
function reading(words: string) {
  let rest = " " + words.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(spokenDay, numbered).replace(small, " ").replace(/\s+/g, " ").trim() + " ";
  return {
    take(pattern: string, fits: (found: RegExpExecArray) => boolean = () => true) {
      const found = new RegExp(" " + pattern + "(?= )").exec(rest);
      if (!found || !fits(found)) return;
      rest = rest.replace(found[0], "");
      return found;
    },
    over: () => !rest.trim(),
  };
}
type Reading = ReturnType<typeof reading>;

const which = "(?:(this|current|next|coming|following|upcoming|last|previous|past) )?", year = "(?: (?:in )?(20\\d\\d))?";
const way = (word?: string) => /^(?:next|coming|following|upcoming)$/.test(word ?? "") ? 1 : /^(?:last|previous|past)$/.test(word ?? "") ? -1 : 0;

// "14 March", "January 3rd 2027", "the 14th". Without its month or year it is the one a short time ago, or else the next.
function dateIn(words: Reading, today: Date): Date | undefined {
  const number = "(\\d{1,2})(?:st|nd|rd|th)?", month = "(?:in )?([a-z]{3,9})";
  let date: Date | undefined;
  const nearest = (days: Date[], day: number, back: number) => (date = days.find(found => found.getDate() === day && between(found, today) <= back)) !== undefined;
  const dated = (day: string, name: string, inYear?: string) => named(name, months) >= 0
    && nearest((inYear ? [Number(inYear)] : [-1, 0, 1].map(by => today.getFullYear() + by)).map(year => at(year, named(name, months), Number(day))),
      Number(day), inYear ? Infinity : 62);
  words.take(number + " " + month + year, ([, day, name, inYear]) => dated(day, name, inYear))
    ?? words.take(month + " " + number + year, ([, name, day, inYear]) => dated(day, name, inYear))
    ?? words.take("(\\d{1,2})(?:st|nd|rd|th)", ([, day]) => nearest([-1, 0, 1, 2].map(by => at(today.getFullYear(), today.getMonth() + by, Number(day))), Number(day), 7));
  return date;
}

// "In two weeks", "three days ago".
function countedIn(words: Reading, today: Date): Period | undefined {
  const count = "(an?|couple|" + counts.join("|") + "|\\d{1,2})";
  const found = words.take("in " + count + " (day|week|month)s?(?: time)?") ?? words.take(count + " (day|week|month)s? (now|today|ahead|away|later|ago|back)");
  if (!found) return;
  const number = /^an?$/.test(found[1]) ? 1 : found[1] === "couple" ? 2 : counts.includes(found[1]) ? counts.indexOf(found[1]) : Number(found[1]);
  const by = /^(?:ago|back)$/.test(found[3] ?? "") ? -number : number;
  if (found[2] === "month") return { view: "month", date: iso(at(today.getFullYear(), today.getMonth() + by, 1)) };
  return { view: found[2] as "day" | "week", date: iso(later(today, by * (found[2] === "week" ? 7 : 1))) };
}

// "January", "next March", "May 2027".
function monthIn(words: Reading, today: Date): Period | undefined {
  const found = words.take(which + "(?:in )?([a-z]{3,9})" + year, ([, , name]) => named(name, months) >= 0);
  if (!found) return;
  const month = named(found[2], months), turn = way(found[1]), gone = month < today.getMonth(), here = month === today.getMonth();
  const by = turn < 0 ? (gone ? 0 : -1) : gone || turn > 0 && here ? 1 : 0;
  return { view: "month", date: iso(at(found[3] ? Number(found[3]) : today.getFullYear() + by, month, 1)) };
}

// The day, week or month these words name, or nothing when they say anything else as well. `weekStart` is the first day of
// the week on this Mac, 1 for Sunday.
export function periodOf(said: string, weekStart = 1, now = new Date()): Period | undefined {
  if (unended.test(said)) return;
  const words = reading(said), today = later(now, 0), firstDay = later(today, -((today.getDay() - weekStart + 8) % 7));
  const date = dateIn(words, today), counted = countedIn(words, today);
  const second = words.take("(week|month) after next"), unit = second ? undefined : words.take(which + "(week|month|weekend)");
  const size = second?.[1] ?? unit?.[2], weeks = second ? 2 : way(unit?.[1]), view = size === "week" ? "week" : "day";
  const weekday = words.take(which + "(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|wed|thu|thurs?|fri|sat)");
  const beside = words.take("(day before yesterday|yesterday|today|tonight|tomorrow|day after tomorrow)");
  const inMonth = date || counted || size || weekday || beside ? undefined : monthIn(words, today);
  if (!words.over()) return;
  const days = ["day before yesterday", "yesterday", "today", "tomorrow", "day after tomorrow"].indexOf(beside?.[1].replace("tonight", "today") ?? "");
  const close = days < 0 ? undefined : iso(later(today, days - 2));
  // "Wednesday the 3rd" where the 3rd is a Sunday: one of the two is wrong.
  if (date && weekday && date.getDay() !== named(weekday[2], weekdays)) return;
  if (date) return !close || close === iso(date) ? { view, date: iso(date) } : undefined;
  if (counted || inMonth) return counted ?? inMonth;
  // "Tomorrow to Thursday" names two days.
  if (close) return weekday || size ? undefined : { view: "day", date: close };
  if (weekday) {
    const there = later(firstDay, (named(weekday[2], weekdays) - weekStart + 8) % 7), ago = between(there, today), turn = way(weekday[1]);
    // "Next Wednesday" is in the week after this one, "last Wednesday" is the one that was, and "Wednesday" is still to come.
    if (view === "week" && weeks) return { view: "day", date: iso(later(there, 7 * weeks)) };
    return { view, date: iso(later(there, turn > 0 || !weekday[1] && ago > 0 ? 7 : turn < 0 && ago <= 0 ? -7 : 0)) };
  }
  if (size === "month") return { view: "month", date: iso(at(today.getFullYear(), today.getMonth() + weeks, 1)) };
  if (size) return { view: "week", date: iso(later(size === "weekend" ? later(firstDay, (7 - weekStart) % 7) : today, 7 * weeks)) };
}

// "On the 4th. Sorry, the 14th": the words that follow take the day back, and which one counts is for a model to say.
const takenBack = new RegExp("\\b(?:no|not|nope|sorry|actually|mean|rather)\\b.*(?:\\d|\\b(?:" + [...weekdays, ...ordinals].join("|") + ")\\b)");

// The first day, week or month that a longer request names: "accept the meeting I have on Wednesday". One word by itself has to be
// a day beyond doubt, and "the second" is a number in a list unless the words say "on the second".
export function periodIn(text: string, weekStart = 1, now = new Date()): Period | undefined {
  const words = text.toLowerCase().replace(/[’']/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
  for (let from = 0; from < words.length; from++) {
    for (let length = Math.min(words.length - from, 8); length > 0; length--) {
      const said = words.slice(from, from + length).join(" "), period = periodOf(said, weekStart, now);
      if (period && (length > 1 ? !numberAlone.test(said.replace(/^the /, "")) : near.test(said) || weekdays.includes(said))) {
        return takenBack.test(words.slice(from + length).join(" ")) ? undefined : period;
      }
    }
  }
}

// What a request to see a part of the calendar says besides the day. With any other word it wants something else, or more.
const showing = new Set(("go jump move switch get take bring turn skip show give tell open display present select pick choose see view look pull up check read find list "
  + "me us back over forward ahead again now just please to at on in for of from the my our a an all any every everything anything something that "
  + "what how which is are am do does did will have has had s ve got i we there here planned plan plans scheduled booked happening going coming look looks like "
  + "free busy available when where who time many long "
  + "calendar calendars schedule agenda diary event events meeting meetings appointment appointments").split(" "));
const ofCalendar = /\b(?:calendars?|schedule|agenda|diary|events?|meetings?|appointments?|planned|scheduled|(?:i|we) (?:have|had|ve|got)|have (?:i|we) got|(?:am|are) (?:i|we) (?:free|busy|available)|my (?:day|week|weekend|month))\b/;
const asking = /^(?:what|which|when|where|who|do|does|did|have|has|am|are|is|how|will|tell|give|read|list|check|find)\b/;
// "When is the first call tomorrow?", "what's my next meeting?": which one is meant is for the answer to say.
const oneOfThem = /\b(my|our|the) (next|first|second|third|last) (?:meeting|event|appointment|call)\b/;
export interface CalendarRequest {
  period: Period;
  // The words speak of a calendar or of what is in one. Without them only a calendar that is in front can be meant.
  about: boolean;
  // They name the day by its number alone, as in "the 2nd", which can also be an entry of a list.
  bare: boolean;
  // The person wants to be told what is there, not only to see it.
  asks: boolean;
}

// "That's May. I need June": what the calendar shows now is not what is asked for.
const shownNow = /^(?:(?:no|now|but|sorry) )*(?:this|that|it) (?:is|s) (?:(?:not|still|just|only) )*(?:this|last|next|the) (?:(?:wrong|same|current|other) )?(?:day|week|month)(?: of .*?)? (?:and|but|so) /;

// The part of the calendar a request asks to see, and nothing else. `names` are what the calendars are called.
export function calendarRequest(text: string, names: string[], weekStart = 1, now = new Date()): CalendarRequest | undefined {
  const heard = text.toLowerCase().replace(/[’']/g, " ").split(/[^a-z0-9]+/).filter(Boolean).join(" ").replace(shownNow, ""), one = asking.test(heard) ? oneOfThem.exec(heard) : null;
  const words = (one ? heard.replace(one[0], one[1] + " meeting") : heard).split(" ");
  const other = new Set(names.flatMap(name => name.split(" ")));
  const dated = words.flatMap((word, index) => showing.has(word) || other.has(word) ? [] : [index]);
  const whole = words.join(" ");
  if (!dated.length && one?.[2] === "next") return { period: { view: "day", date: iso(later(now, 0)) }, about: true, bare: false, asks: true };
  if (!dated.length || words.length > 30 || unended.test(whole)) return;
  const from = dated[0], to = dated.at(-1)! + 1;
  // "In two weeks" and "two weeks from now" begin and end with words that are not only theirs.
  for (const [before, after] of [[0, 0], [1, 0], [0, 2]]) {
    const said = words.slice(Math.max(from - before, 0), to + after).join(" "), period = periodOf(said, weekStart, now);
    if (period) return { period, about: ofCalendar.test(whole), bare: numberAlone.test(said), asks: asking.test(whole) };
  }
}

// How an entry of a list shows its day: "2026-12-16", "16/12/2026", "16 Dec 2026", "Dec 16", "Yesterday" or "Tuesday", and a time alone for today.
const monthWord = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const weekday = "(sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?", clock = "\\d{1,2}[:.]\\d{2}(?:[:.]\\d{2})?(?:\\s?[ap]\\.?m\\.?)?";
const numbers = "(\\d{1,2})([/.-])(\\d{1,2})\\2(\\d{4}|\\d{2})", inFull = "(\\d{4})-(\\d{2})-(\\d{2})";
const dayThenMonth = "(\\d{1,2})(?:st|nd|rd|th)?\\.? " + monthWord + "\\.?(?:,? (\\d{4}))?", monthThenDay = monthWord + "\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?";
// Between the marks that part the texts of an entry, with the weekday before it and the time after it, or anywhere in the text. Outlook has five spaces before the
// time an email of today came at, so that one had no day, and an older one had the day of its subject.
const starts = "(?:^\\s*|,\\s+| ·\\s+|\\n\\s*)", ends = "(?=$|, | · |\\n)";
const alone = (form: string) => new RegExp(starts + "(?:" + weekday.replace("(", "(?:") + ",? )?" + form + "(?:,? (?:at )?" + clock + ")?" + ends, "i");
const inside = (form: string) => new RegExp("(?<![\\d/.-])" + form + "(?![\\d/])", "i");

// Which of the two numbers of "03/12/2026" is the day: another date of the list tells, or else how this Mac writes dates.
export function dayComesFirst(texts: string[], onThisMac = true) {
  const pairs = texts.flatMap(text => [...text.matchAll(new RegExp("(?<![\\d/.-])" + numbers + "(?![\\d/])", "g"))].map(([, one, , two]) => [Number(one), Number(two)] as const));
  return pairs.some(([one, two]) => one > 12 && two < 13) || !pairs.some(([one, two]) => two > 12 && one < 13) && onThisMac;
}

// The day an entry of a list shows. A text that is nothing but a date counts before a date in the middle of a sentence, which can be part of a subject.
export function dayIn(text: string, dayFirst = true, now = new Date()): string | undefined {
  const day = (year: number, month: number, date: number) => { const found = at(year, month, date); return found.getMonth() === month && found.getDate() === date ? found : undefined; };
  // Without its year it is the last one that was.
  const past = (month: number, date: number, year?: string) => year ? day(Number(year), month, date)
    : [0, -1].map(by => day(now.getFullYear() + by, month, date)).find(found => found && between(later(now, 0), found) <= 0);
  const forms: [string, (found: string[]) => Date | undefined][] = [
    [inFull, ([, year, month, date]) => day(Number(year), Number(month) - 1, Number(date))],
    [numbers, ([, one, , two, year]) => day(Number(year!.length === 2 ? "20" + year : year), Number(dayFirst ? two : one) - 1, Number(dayFirst ? one : two))],
    [dayThenMonth, ([, date, month, year]) => past(named(month!.toLowerCase(), months), Number(date), year)],
    [monthThenDay, ([, month, date, year]) => past(named(month!.toLowerCase(), months), Number(date), year)],
  ];
  const near: [string, (found: string[]) => Date | undefined][] = [
    ["(today|yesterday)", ([, word]) => later(now, word!.toLowerCase() === "today" ? 0 : -1)],
    [weekday, ([, word]) => later(now, -((now.getDay() - weekdays.findIndex(name => name.startsWith(word!.toLowerCase().slice(0, 3))) + 7) % 7))],
  ];
  const read = (forms: [string, (found: string[]) => Date | undefined][], stands: (form: string) => RegExp) => forms
    .flatMap(([form, tell]) => { const found = stands(form).exec(text), date = found && tell(found); return date ? [{ at: found.index, date }] : []; })
    .sort((one, two) => one.at - two.at)[0]?.date;
  const date = read([...forms, ...near], alone) ?? (new RegExp(starts + clock + ends, "i").test(text) ? later(now, 0) : read(forms, inside));
  return date && iso(date);
}

// An entry of a list without the day and the time it shows.
export function withoutDay(text: string) {
  return [inFull, numbers, dayThenMonth, monthThenDay, "(today|yesterday)", weekday, clock].reduce((rest, form) => rest.replace(new RegExp(alone(form), "gi"), ""), text);
}

const time = "(?:" + monthWord + "|" + weekday + "|\\d{1,4}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?|\\d{4}|\\d{1,2}(?:st|nd|rd|th)|today|yesterday|(?:week|month|quarter|year)s?|days|weekend|spring|summer|autumn|winter)";
// Whether a request names a day, a month or another time.
export const namesTime = (text: string) => new RegExp("\\b" + time + "\\b", "i").test(text);

// What a request is about, without the days it gives for that: "invoices from October" and "October's invoices" are invoices. A bill for September can have come in October.
export function withoutPeriod(what: string) {
  const some = "(?:the|last|this|past|two|three|four|five|six|seven|\\d{1,2}|few|whole|start of|end of|month of)", joins = "(?:from|of|in|on|since|during|for|until|before|after|between|dated|sent|received)";
  const day = "(?:" + time + "|(?:(?:twenty|thirty)[ -])?(?:" + ordinals.join("|") + "))", more = "(?:[\\s,–-]+(?:and|to|until|till|through|or|of|the|ago|\\d{1,2}|" + day + "))*";
  const joined = "(?:\\s+" + joins + ")+\\s+(?:" + some + "\\s+)*" + day, bare = "\\s+(?:today|yesterday|(?:last|this|past)\\s+(?:" + some + "\\s+)*" + time + ")";
  return what.replace(new RegExp("(?:" + joined + "|" + bare + ")" + more + "$", "i"), "")
    // The month before a thing, and not the first name of somebody: "emails about October invoices", "letters from May Hale".
    .replace(new RegExp("(^|\\b(?:about|for|of|with|on) )(?:the )?" + monthWord + "(?:['’]s)?(?: \\d{4})? (?=(\\S))", "i"), (all: string, before: string, _: string, next: string) => /[a-z]/.test(next) ? before : all);
}

// The days a request can mean, for a model that would reckon them out: it took "last month" for the one before that.
export function daysAround(now = new Date()) {
  const month = (by: number) => iso(at(now.getFullYear(), now.getMonth() + by, 1)) + " to " + iso(at(now.getFullYear(), now.getMonth() + by + 1, 0));
  const back = (days: number) => { const date = later(now, -days), name = weekdays[date.getDay()]!; return name[0]!.toUpperCase() + name.slice(1) + " " + iso(date); };
  return { today: back(0), yesterday: iso(later(now, -1)), "this month": month(0), "last month": month(-1), "last fourteen days": Array.from({ length: 14 }, (_, days) => back(days)).join(", ") };
}

// The day and the time on this Mac, written the way a date field shows them: "Sunday 2026-12-20 12:34".
export function today(now = new Date()) {
  const two = (part: number) => String(part).padStart(2, "0");
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][now.getDay()] + " " +
    now.getFullYear() + "-" + two(now.getMonth() + 1) + "-" + two(now.getDate()) + " " + two(now.getHours()) + ":" + two(now.getMinutes());
}
