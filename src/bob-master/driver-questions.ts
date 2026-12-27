// Everything Bob asks Jev about a request, and every number Bob acts on, in one place for review.
// Jev answers each question on its own, so one call carries all of them: many small decisions instead of one big one.
import type { Step } from "./core.js";

export type JevQuestion = { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "noul"; instructions: string; criteria?: { true: string; false: string } };
export type JevAnswer = { choice: string; confidence: number; probabilities: Record<string, number> } | { noul: number };

// How sure Jev must be before Bob acts without the language model. Measured on requests written by someone else.
export const thresholds = {
  action: 0.55,   // a standard action: the chance that "what the step is about" and "which action" are both right
  inside: 0.5,    // after the steps so far, the next one is inside the app, so Bob works in its window
  front: 0.75,    // with nothing done yet, the request is work inside the app in front; "make this bigger" scored up to 0.68
  refuse: 0.7,    // the step is one Bob does not offer, so Bob says so at once
  pick: 0.7,      // which routine
  slot: 0.6,      // each value a step needs that comes from a closed list (which app, which settings page)
  words: 0.65,    // the words a step needs: the run Bob takes holds, with the runs inside it, this much of Jev's choice.
  share: 0.2,     // Jev gave that run itself at least this much. Measured on 36 made-up requests: 29 got the complete
                  // words, 6 went to the planning model, and one mail search took the person and left the subject out.
                  // Jev's first choice alone had cut 3 of the first 20 short
  fits: 0.7,      // a routine's own yes/no: is it what the person asks for
  more: 0.5,      // the request asks for more than the action its wording names, so that action alone is not the answer
  finished: 0.5,  // "nothing is left to do": when something was left, Jev never put this above 0.1
  within: 0.7,    // the whole request is work inside the one app the rules read it as
  act: 0.6,       // once in the right place, the person wants Bob to do something there, not to carry on themselves
  lookUp: 0.6,    // one search of the web shows all the person asks for. Measured on 171 requests: 64 of the 69 look-ups gave
                  // 0.6 or more, the 102 others 0.43 or less
  further: 0.7,   // in the middle of a sentence: the words that follow begin a further action, so the ones before can start
  seen: 0.5,      // in a picture of the window: the control the person asked for is there. Both looks have to say so
  agree: 0.03,    // how far the close-up's place may lie from the first look's, as a share of the picture's longer side
  here: 0.7,      // what the person searches for is something of the app in front. Asked with the options in both orders too
  page: 0.9,      // a page of a website is in front and the request is carried out on that website. Asked with the options in
                  // both orders, and both have to say so: of 84 requests, 39 of the 40 for the website passed and no other one
  away: 0.5,        // the request needs another website or a search of the web first. Of 125 made-up requests the 38 that do gave
                  // 0.58 or more, and the 87 for the page in front or for the browser itself 0.09 or less
  follows: 0.7,   // the words lean on the request before them, or on the work they interrupt, so they are read with it and not as a new
                  // command: after finished work, after a question of Bob's and in the middle of it. Of 173 made-up words that lean 170 gave
                  // 0.72 or more ("another one for five" 0.59), and of 422 that stand alone 419 gave 0.69 or less
  drawn: 0.6,     // the words go on with the drawing they were said right after. Measured on 2026-12-25 on 51 made-up ones: those that do gave
                  // 0.63 or more, the others 0.57 or less
  followsThere: 0.45, // the same for words that name the app to go on in: "go back to Notes and press it again". Of 36 made-up pairs 17 of the 18
                  // that go on gave 0.46 or more, and the 18 requests of their own 0.43 or less
  remark: 0.65,   // the words ask for nothing: "very cool", "one second, honey". Of 45 made-up remarks 39 gave more in the middle of work and 38
                  // after it. Of 76 made-up requests, hints and answers two did: the greeting and the close of a letter, while Bob built a house
  wanted: 0.7,    // a request stays wanted after another one was said in the middle of it: of 32 made-up pairs 15 of the 16 where it does gave
                  // 0.72 or more, and the 16 others 0.62 or less
  writes: 0.5,    // words said after a dictated text are the next ones of it. Of 42 made-up sentences 40 gave 0.54 or more, and 46 wishes for the
                  // text or the Mac 0.48 or less
  writesSoFar: 0.7, // the same while the person may still go on. Of the first three words of 34 wishes one gave more, of the first five of 18 none
  over: 0.6,      // the request before was a question that has its answer, and the words are an order
  late: 0.65,     // what the request before was about is closed, and the words only say whether to save it. Of 57 such pairs 56 gave 0.67 or
                  // more. Of 83 others none gave more than 0.62: "and this one, don't save it"
  shown: 0.5,     // words that lean on a request can be carried out on the page that request opened. Measured on 18
                  // follow-ups: the 9 for the page ("which one is the cheapest") gave 0.83 or more, the 9 that take
                  // something elsewhere or name another place ("put those links into a mail") 0.07 or less
  dictated: 0.2,  // dictation scored 0.33 and up, the same personal facts alone scored at most 0.08
  private: 0.65,  // “please forget my email app” scored 0.47, private requests scored 0.86 and up
  fact: 0.6,      // a fact Bob keeps answers a question about the person, or is the one to forget: asked about seven facts each, 14 made-up wishes to
                  // forget one gave the right ones 0.78 or more and the others 0.17 or less
  sameFact: 0.75, // the words only repeat a fact Bob keeps: of 21 made-up ones asked about seven facts each, those that do gave 0.83 or more, and
                  // those with another value or something new in them 0.6 or less
  openHere: 0.65, // the page opened before is wanted in the window in front
  memory: 0.25,   // possible evidence only. A language model must verify every change.
  kept: 0.45,     // words that begin like a request about the memory are about it: of 63 made-up ones the 30 that are gave 0.51 or more,
                  // and the 33 about the work in hand or something wrong now ("forget the table", "my screen is too dark") 0.33 or less
  heldHere: 0.7,  // the links Bob holds go into what is open in front: of 64 made-up requests the 25 that ask for it gave 0.78 or more, and
                  // 35 of the 39 others 0.53 or less. The four that gave more name another place, which the wording shows
  known: 0.4,     // a flow Bob learned in this app may be what is asked for: of 57 made-up requests 16 of the 17 such ones gave 0.54 or
                  // more, and the 40 others 0.33 or less
  transfer: 0.75, // reuse of the same material across apps scored 0.79–0.92. Independent commands scored at most 0.50.
  defaultApp: 0.85, // the whole job belongs in this kind of app, and the person left the choice open
  defaultHere: 0.75, // the same, and that app is the one in front. Of 124 made-up requests 40 of the 64 that belong in such an app gave as much, 32 of
                    // them 0.85 or more. Of the 60 others three did, each of them one the app in front can do, such as "save this page as a PDF"
  dated: 0.35,    // the days in a search say from when the entries are. All of 51 made-up searches like "invoices from October" gave 0.38 or more, and all of
                  // 42 like "the trip in May" and "the October newsletter" 0.24 or less. As a yes/no question both came to 0.5
  otherJob: 0.6,  // beside the job in the person's usual app another one is asked for: of 40 made-up requests the 20 that do gave 0.64 or more, and the others
                  // 0.06 or less, but one that needs a search of the web first gave 0.66
  whole: 0.2,     // a plan that ends with a page or an app does all the person asked for: of 30 such plans, the 14 complete ones
                  // gave 0.34 or more, 13 of them 0.86 or more, and the 16 that stop too early 0.14 or less. Of 37 that end with a
                  // command of a flow, 36 fell on the right side; the other was "make a folder called Trips" with the command for a new folder
  needsPage: 0.7, // what follows a page in a plan needs that page read: of 24 made-up plans the 12 that do gave 0.71 or more, and
                  // the others 0.14 or less, but one gave 0.67
  doing: 0.6,       // the person wants something done, and the planning model only replied: of 43 made-up requests the 23 for work gave 0.81
                  // or more, but "write down what …" 0.31, and the 20 that only want to be told something 0.08 or less
  links: 0.5,     // the person wants the links of a page themselves: of 48 made-up requests the 24 that do gave 0.76 or more, and the
                  // 24 that want something a page says 0.20 or less
  settingsWork: 0.7, // something is to be changed or read on a page of System Settings: of 67 made-up requests the 39 that want that gave 0.78 or
                  // more, and 26 of the 28 that want the page itself 0.65 or less
  settingsPage: 0.7, // which page of System Settings: of 39 made-up requests that name something on one, the right page got 0.8 or more in all but
                  // one, which got another page that stays with the person as well
  goesOn: 0.6,    // a request asks for more than what the person does in System Settings or Terminal: of 27 made-up ones the 12
                  // that do gave 0.69 or more and the others 0.42 or less
  ownText: 0.6,     // what the person wants written is a text of its own: of 116 made-up requests the 56 for one gave 0.61 or more,
                  // but one 0.54, and the others 0.51 or less, but "write a reply …" 0.70
  newMail: 0.78,    // a new email that can be opened at once: of 78 made-up requests 25 of the 29 for one gave 0.86 or more and 4 0.54 or
                  // less, and the others 0.35 or less, but "write a letter …" 0.71
  command: 0.6,   // which of an app's menu commands does the request, and
  wholeCommand: 0.5, // that choosing it is all there is to do. Of 382 made-up requests in six apps, 159 of them without such a command, 193 got the
                  // right one and 2 a wrong one that did something
  opensBox: 0.9,  // a command that opens a box is chosen on its name alone: the rest of the request goes into the box
  sameCommand: 0.75, // it is wanted again right after it was chosen: 30 of 31 made-up wishes gave 0.8 or more, and 135 remarks and wishes for something
                  // else 0.64 or less
  maxSteps: 6,
};

// Thresholds hold for the version they were measured on. An alias moves when a new version ships.
export const jevModel = "jev-1.14.0";

export function memoryQuestions(sentences: string[]): Record<string, JevQuestion> {
  const questions: Record<string, JevQuestion> = {
    dictated: {
      type: "noul",
      instructions: "Across all the sentences, is the person asking Bob to write, type, dictate, quote or relay particular content? Include content given in a later sentence.",
      criteria: {
        true: "The person supplies wording to include in an email, message, note or field, or quotes text from someone else.",
        false: "A statement about themselves, their preferences, a request to remember or forget, a search, a task without dictation or viewing existing content.",
      },
    },
    private: {
      type: "noul",
      instructions: "Does the person say to keep this request private or not to remember it?",
      criteria: {
        true: "They ask for secrecy, for this not to be saved, or for Bob to ignore it when learning preferences.",
        false: "An ordinary task, a personal preference, or an instruction to change or forget an existing preference.",
      },
    },
  };
  for (const i of sentences.keys()) questions["sentence" + i] = {
    type: "noul",
    instructions: `Does the person in \`sentences[${i}]\` give a possible lasting preference, personal fact, correction or request to forget one? A request to use a named app for a task counts as a possible default for that kind of task.`,
    criteria: {
      true: "A personal default, a named app used for a job such as viewing email, a durable preference or fact, or an instruction to remember, change or forget one.",
      false: "Just today's task, a search term, a plain app launch, a temporary exception, text to write or quote, or a request for permission.",
    },
  };
  return questions;
}

// "Forget about the email, just put the body" begins like a request about the memory and is about the work.
export const keptQuestion: JevQuestion = { type: "noul",
  instructions: "`words` is what a person says to an assistant that operates their Mac. Besides that, the assistant keeps a list of lasting facts and "
    + "preferences about the person, such as their name or their favourite email app. Do `words` give it something for that list, or change or remove "
    + "something on it?",
  criteria: {
    true: "The person tells a lasting fact or preference about themselves, or tells the assistant to remember one, or to forget one or all of them, also "
      + "when they only name what it is about.",
    false: "`words` are about work or a problem of this moment: leaving out or dropping a step, a recipient, an item or an idea, doing something else "
      + "instead, not leaving something out, or something that is wrong now.",
  } };

// Asked while a browser is in front and Bob knows a page he opened before, also by a link in another app: "open it here".
export const hereQuestion: JevQuestion = { type: "noul",
  instructions: "A moment ago an assistant opened a page for the person, by a link in a message for example. Now another browser window is in front, and the "
    + "person says `request`. Do they want that same page opened once more, in the window in front?",
  criteria: {
    true: "They ask for that page, link, article or document here, in this window, profile or browser, in whatever words, such as \"open it here\" or \"I want that link in this window\".",
    false: "They want something else: a page they name, a link, result or video that stands on the page in front, a new empty tab, something searched, read, saved, "
      + "written, closed or bought, or a window moved.",
  } };

// Asked right after a dictated sentence: "are you still coming?" goes on with the message, and "make it shorter" is for Bob.
export const nextWordsQuestion: JevQuestion = { type: "noul",
  instructions: "A person dictates a text to an assistant that operates their Mac. `text` is what it has written down so far, and now they say `words`. "
    + "Are these the next words of that text, to be written down just as they are?",
  criteria: {
    true: "They go on with the text: somebody who reads it later is meant to read these words, also when they ask that reader to do something, such as to "
      + "call, bring, open or send a thing.",
    false: "They tell the assistant to do something now: change, remove, move, format, read, save or send the text, write a part of it by itself, or do "
      + "anything else on the Mac. Or they take back what was just said.",
  } };

// "Which seat do I like on a plane?": which of the facts Bob keeps about the person answers that.
export const factQuestion = (fact: string): JevQuestion => ({
  type: "noul",
  instructions: `The person asks their assistant \`words\`. They once told it this about themselves: ${JSON.stringify(fact)}. Is that the answer to the question?`,
  criteria: {
    true: "The question asks for just this fact, in whatever words, and the fact alone answers it.",
    false: "The question asks for something else: what is in their calendar, mail, files or on a page now, how to do something, a search, or something the "
      + "fact only touches or helps to find.",
  },
});

// "Forget my sister's birthday": which of them has to go.
export const dropQuestion = (fact: string): JevQuestion => ({
  type: "noul",
  instructions: `The person tells their assistant \`words\`. The assistant remembers this about them: ${JSON.stringify(fact)}. Do they want it to forget that?`,
  criteria: {
    true: "They ask the assistant to forget, drop or no longer keep just this fact, or everything it knows about them.",
    false: "They want another fact forgotten, or something else left out, dropped or deleted: a part of a message, a recipient, an entry, a file or a task.",
  },
});

// "Remember that I use Outlook", when Bob knows it: which of them says the same.
export const sameQuestion = (fact: string): JevQuestion => ({
  type: "noul",
  instructions: `The person asks their assistant to remember \`words\`. It remembers this about them already: ${JSON.stringify(fact)}. Do \`words\` say that same thing?`,
  criteria: {
    true: "They say just this fact, with the same value, in whatever words. Nothing in them is new.",
    false: "They give it another value, or say something the fact does not hold, such as another app, date, place or person.",
  },
});

// Asked while Bob holds links and another app than the browser is in front: "put the videos in the body".
export const heldQuestion: JevQuestion = { type: "noul",
  instructions: "An assistant that operates a Mac collected a list of links for the person a moment ago, such as videos, articles or products, and still "
    + "holds it. The person is in the app `app` now and says `request`. Do they want that list put into what is open there?",
  criteria: {
    true: "They want those links, videos, results or things written into the mail, the note, the document or the text that is open in `app`, in whatever "
      + "words, such as \"put the videos in the body\", \"paste them here\" or \"you forgot the links\".",
    false: "They want the list in another app or in a new item, or something else: a new search or other links, one of them opened, played or removed, an "
      + "answer about them, a change to the text, its subject, its look or its recipient, something else written, or what is there sent, saved or closed.",
  } };

// "Open the display settings and then my calendar" is for the calendar as well, and work in that app alone left the settings out.
const otherJobQuestion: JevQuestion = { type: "noul",
  instructions: "A person said `request` to an assistant that operates their Mac. `defaults` are kinds of apps the person uses. Does `request` ask for two "
    + "jobs or more, and one of them has nothing to do with these apps?",
  criteria: {
    true: "Another job stands beside the one in the app, such as opening something else, changing a setting of the Mac, moving a window, playing music, "
      + "starting a timer, searching the web for the person to see, or writing a note.",
    false: "All that is asked for is one job in the app, or several there. What the email, the message or the event needs, such as a text, a name, or "
      + "something from a page, a file or the web to put into it, belongs to that job.",
  } };

export function defaultQuestions(defaults: string[]): Record<string, JevQuestion> {
  return { otherJob: otherJobQuestion, ...Object.fromEntries(defaults.map((_, i) => ["app" + i, {
    type: "noul",
    instructions: `Does \`request\` ask to open or work in the person’s usual \`defaults[${i}]\`? Count a request for that type of task even if they did not say the word app.`,
    criteria: {
      true: "Open the app by its purpose, or do a task that belongs entirely in it, such as finding an email in an email app.",
      false: "Looking for information ABOUT apps, another kind of job, a named destination, work across apps, a specific open item, or following up on earlier work.",
    },
  } as JevQuestion])) };
}

export interface App { name: string; id?: string; browser?: boolean }

const windowPlaces = {
  fill: "fill the whole screen without going full screen (maximize)",
  left: "take the left half of the screen",
  right: "take the right half of the screen",
  top: "take the top half of the screen",
  bottom: "take the bottom half of the screen",
  "top-left": "take the top left quarter of the screen",
  "top-right": "take the top right quarter of the screen",
  "bottom-left": "take the bottom left quarter of the screen",
  "bottom-right": "take the bottom right quarter of the screen",
  "left-third": "take the left third of the screen",
  "middle-third": "take the middle third of the screen",
  "right-third": "take the right third of the screen",
  "left-two-thirds": "take the left two thirds of the screen",
  "right-two-thirds": "take the right two thirds of the screen",
  center: "move to the middle of the screen, keeping its size",
  larger: "get somewhat bigger",
  smaller: "get somewhat smaller",
};
export const windowValues = [...Object.keys(windowPlaces), "minimize", "restore", "fullscreen", "exit-fullscreen", "close"] as const;

// What a step can be about. Jev first picks one of these, and in the same call picks within each, so every list stays short.
// Bob has no standard action for `system` and none for a screenshot: naming them keeps such a request from landing on a
// near miss.
export const families = {
  app: "Open an app, bring an app to the front, hide an app, or quit an app.",
  window: "Change the window itself: move it, resize it, snap it to a side or a corner, minimize it, make it fill the screen, go full screen, or close it.",
  settings: "Open System Settings to look at or change something about the Mac, such as Wi-Fi, Bluetooth, the display, the battery, the wallpaper, notifications or a printer.",
  sound: "Change how loud the Mac is: louder, quieter, a given level, mute or unmute.",
  folder: "Open a folder of files, such as Downloads, Documents or the Desktop.",
  web: "Open a website, or search the web or a particular website for something.",
  system: "Lock the screen, put the Mac to sleep, restart it, shut it down, or empty the Trash.",
  media: "Play, pause or skip the music or video that is playing, or take a screenshot.",
  inside: "Use something the app named in `app` offers inside its own window: one of its menu commands, a button, a tab, a row in a list, or a text field.",
  think: "Something that takes thinking rather than a click: writing or rewording text, answering a question, reading or summarizing what is on screen, or doing a job across several files or apps.",
  finished: "Nothing: the steps in `done` already cover everything the person asked for.",
};
export type Family = keyof typeof families;

// What Bob says at once to a request it does not carry out.
export const refusals: Partial<Record<Family, string>> = {
  system: "I can't lock, sleep, restart or shut down the Mac, or empty the Trash, yet.",
};

// `say` is what Jev reads. `did` goes into the list of finished steps that Jev reads on the next turn.
export interface Action { id: string; family: Family; say: string; did: string; slots?: ("app" | "pane" | "folder" | "site" | "query" | "percent")[] }
export const actions: Action[] = [
  { id: "app.open", family: "app", say: "Open an app, or switch to it when it is already open", slots: ["app"], did: "Opened the app {{app}}" },
  { id: "app.quit", family: "app", say: "Quit an app completely", slots: ["app"], did: "Quit the app {{app}}" },
  { id: "app.hide", family: "app", say: "Hide an app's windows without quitting it", slots: ["app"], did: "Hid the app {{app}}" },
  ...Object.entries(windowPlaces).map(([place, words]): Action => ({ id: "window." + place, family: "window",
    say: "Make the current window " + words, did: "Made the {{window}} window " + words })),
  { id: "window.minimize", family: "window", say: "Minimize the current window into the Dock", did: "Minimized the {{window}} window into the Dock" },
  { id: "window.restore", family: "window", say: "Bring the minimized window back out of the Dock", did: "Brought the {{window}} window back out of the Dock" },
  { id: "window.fullscreen", family: "window", say: "Put the current window into full screen mode", did: "Put the {{window}} window into full screen mode" },
  { id: "window.exit-fullscreen", family: "window", say: "Take the current window out of full screen mode", did: "Took the {{window}} window out of full screen mode" },
  { id: "window.close", family: "window", say: "Close the current window", did: "Closed the {{window}} window" },
  { id: "settings.open", family: "settings", say: "Open a page of System Settings, for example to look at or change a setting of the Mac", slots: ["pane"],
    did: "Opened the {{pane}} page of System Settings" },
  { id: "volume.set", family: "sound", say: "Set the sound volume to a given level", slots: ["percent"], did: "Set the sound volume to {{percent}} percent" },
  { id: "volume.up", family: "sound", say: "Make the sound louder", did: "Made the sound louder" },
  { id: "volume.down", family: "sound", say: "Make the sound quieter", did: "Made the sound quieter" },
  { id: "volume.mute", family: "sound", say: "Mute the sound", did: "Muted the sound" },
  { id: "volume.unmute", family: "sound", say: "Turn the sound back on after it was muted", did: "Turned the sound back on" },
  { id: "folder.open", family: "folder", say: "Open one of the person's folders in Finder", slots: ["folder"], did: "Opened the {{folder}} folder in Finder" },
  { id: "web.open", family: "web", say: "Open a website in the browser", slots: ["site"], did: "Opened the website {{site}} in the browser" },
  { id: "web.search", family: "web", say: "Search a website or the web for something", slots: ["site", "query"], did: "Searched {{site}} for “{{query}}”" },
  // The keys every Mac keyboard has for what is playing, whichever app plays it.
  // One key both plays and pauses, so the Mac presses it for "pause" only while sound is playing and for "play" only
  // while none is.
  { id: "media.play", family: "media", say: "Start the music or video, or resume what was paused", did: "Pressed play: the music or video is playing" },
  { id: "media.pause", family: "media", say: "Pause or stop the music or video that is playing", did: "Pressed pause: the music or video has stopped" },
  { id: "media.toggle", family: "media", say: "Press the play/pause key when the request does not say which of the two it wants", did: "Pressed play or pause for what is playing" },
  { id: "media.next", family: "media", say: "Skip to the next song or video", did: "Skipped to the next song or video" },
  { id: "media.previous", family: "media", say: "Go back to the previous song or video", did: "Went back to the previous song or video" },
];

// The pages of System Settings: the name people use, then the page's identifier on macOS 15 and 26.
export const panes: Record<string, string> = {
  "Wi-Fi": "com.apple.wifi-settings-extension",
  Bluetooth: "com.apple.BluetoothSettings",
  Network: "com.apple.Network-Settings.extension",
  VPN: "com.apple.NetworkExtensionSettingsUI.NESettingsUIExtension",
  Battery: "com.apple.Battery-Settings.extension",
  General: "com.apple.systempreferences.GeneralSettings",
  "About this Mac": "com.apple.SystemProfiler.AboutExtension",
  "Software Update": "com.apple.Software-Update-Settings.extension",
  Storage: "com.apple.settings.Storage",
  "AirDrop & Handoff": "com.apple.AirDrop-Handoff-Settings.extension",
  "Login Items": "com.apple.LoginItems-Settings.extension",
  "Language & Region": "com.apple.Localization-Settings.extension",
  "Date & Time": "com.apple.Date-Time-Settings.extension",
  Sharing: "com.apple.Sharing-Settings.extension",
  "Time Machine": "com.apple.Time-Machine-Settings.extension",
  "Transfer or Reset": "com.apple.Transfer-Reset-Settings.extension",
  "Startup Disk": "com.apple.Startup-Disk-Settings.extension",
  Accessibility: "com.apple.Accessibility-Settings.extension",
  "Accessibility Display": "com.apple.Accessibility-Settings.extension?Seeing_Display",
  Appearance: "com.apple.Appearance-Settings.extension",
  "Control Center": "com.apple.ControlCenter-Settings.extension",
  "Desktop & Dock": "com.apple.Desktop-Settings.extension",
  Displays: "com.apple.Displays-Settings.extension",
  Siri: "com.apple.Siri-Settings.extension",
  Spotlight: "com.apple.Spotlight-Settings.extension",
  Wallpaper: "com.apple.Wallpaper-Settings.extension",
  Notifications: "com.apple.Notifications-Settings.extension",
  Sound: "com.apple.Sound-Settings.extension",
  Focus: "com.apple.Focus-Settings.extension",
  "Screen Time": "com.apple.Screen-Time-Settings.extension",
  "Lock Screen": "com.apple.Lock-Screen-Settings.extension",
  "Privacy & Security": "com.apple.settings.PrivacySecurity.extension",
  "Touch ID & Password": "com.apple.Touch-ID-Settings.extension",
  "Users & Groups": "com.apple.Users-Groups-Settings.extension",
  "Internet Accounts": "com.apple.Internet-Accounts-Settings.extension",
  "Game Center": "com.apple.Game-Center-Settings.extension",
  "Wallet & Apple Pay": "com.apple.WalletSettingsExtension",
  Keyboard: "com.apple.Keyboard-Settings.extension",
  Mouse: "com.apple.Mouse-Settings.extension",
  Trackpad: "com.apple.Trackpad-Settings.extension",
  "Printers & Scanners": "com.apple.Print-Scan-Settings.extension",
  "Apple Account": "com.apple.systempreferences.AppleIDSettings",
  Family: "com.apple.Family-Settings.extension",
};

// What a page holds, where its name alone does not say so. With it Jev picked the right page, and surely, for 24 of 24 made-up requests, and for 15 by the
// names alone: a bigger pointer went to the mouse and the battery percentage in the menu bar to the battery.
const paneHolds: Record<string, string> = {
  Accessibility: "zoom, less motion, captions, VoiceOver, spoken text, voice control",
  "Accessibility Display": "the size and color of the pointer, more contrast, less transparency, color filters",
  "Control Center": "what the menu bar shows, such as the battery percentage, the clock or the sound",
  "Desktop & Dock": "the dock, Stage Manager, hot corners, widgets, how windows behave, the default browser",
  Displays: "resolution, brightness, night shift, True Tone, larger text, how several screens are arranged",
  Keyboard: "key repeat, dictation, shortcuts, input languages",
  Trackpad: "tap to click, gestures, scroll direction",
  Sound: "the alert sound, speakers, headphones and microphones, balance",
  "Lock Screen": "when the screen goes dark or locks, the screen saver",
  "Touch ID & Password": "the login password, fingerprints",
};
const paneSays = (name: string) => paneHolds[name] ? name + ": " + paneHolds[name] : name;

// The pages that stay with the person: they have to do with passwords, privacy, users and the Apple Account, or can lock somebody out of the Mac or let
// others in. Bob opens them and does nothing there. The Mac keeps to the same list, in `MacSettings.swift`.
export const theirPanes = new Set(["Network", "General", "Software Update", "Login Items", "Sharing", "Transfer or Reset", "Startup Disk", "Screen Time",
  "Lock Screen", "Privacy & Security", "Touch ID & Password", "Users & Groups", "Internet Accounts", "Game Center", "Wallet & Apple Pay", "Apple Account",
  "Family"]);

export const folders = ["Downloads", "Documents", "Desktop", "Applications", "Home", "Pictures", "Movies", "Music"] as const;

// Where a named site lives and, when it has one, its search address. {{query}} is filled in, already encoded. `unasked`:
// a look-up goes there also when the person names no site, for videos and for places.
export const sites: Record<string, { home: string; search?: string; unasked?: boolean }> = {
  Google: { home: "https://www.google.com/", search: "https://www.google.com/search?q={{query}}" },
  YouTube: { home: "https://www.youtube.com/", search: "https://www.youtube.com/results?search_query={{query}}", unasked: true },
  Wikipedia: { home: "https://www.wikipedia.org/", search: "https://en.wikipedia.org/w/index.php?search={{query}}" },
  "Google Maps": { home: "https://www.google.com/maps", search: "https://www.google.com/maps/search/{{query}}", unasked: true },
  Amazon: { home: "https://www.amazon.com/", search: "https://www.amazon.com/s?k={{query}}" },
  GitHub: { home: "https://github.com/", search: "https://github.com/search?q={{query}}" },
  Gmail: { home: "https://mail.google.com/" },
  "Google Calendar": { home: "https://calendar.google.com/" },
  LinkedIn: { home: "https://www.linkedin.com/" },
  Reddit: { home: "https://www.reddit.com/", search: "https://www.reddit.com/search/?q={{query}}" },
  "Hacker News": { home: "https://news.ycombinator.com/" },
  Netflix: { home: "https://www.netflix.com/" },
  "Stack Overflow": { home: "https://stackoverflow.com/", search: "https://stackoverflow.com/search?q={{query}}" },
};

// A whole job done in one go. Jev picks one, says on its own whether it fits, and picks each value it needs.
export type SlotValue = string | number | App;
// `otherwise` is the value of a choice the request does not have to make. `without` holds names, in lower case, that are
// no part of the words a text slot asks for.
export interface RoutineSlot { kind: "app" | "text" | "choice" | "number"; say: string; values?: Record<string, string>; otherwise?: string; without?: string[] }
export interface Routine {
  id: string;
  say: string;
  // A flow Bob learned: after its steps Bob goes on in the same window with the whole request.
  goesOn?: boolean;
  // Its steps end with work on the whole request, so nothing is left to decide after them.
  last?: boolean;
  // When the person asks for it and when they do not, where `say` alone does not tell the two apart.
  fits?: { true: string; false: string };
  slots: Record<string, RoutineSlot>;
  // The steps with the values put in, or what to tell the person when they cannot be carried out. `app` is the app
  // Bob is working in when the routine starts, and `working` names the app its steps end in.
  plan(values: Record<string, SlotValue>, app: string): { steps?: Step[]; reply?: string; working?: string };
}

// `within` names the app when the rules read the whole request as work inside one app.
// `words` is the request without the browser it names as the place to open a page in: what a value can be taken from.
export interface Situation { request: string; words: string; done: string[]; app: string; apps: App[]; routines: Routine[]; within?: string }

const scene = "A person said `request` to an assistant that operates their Mac for them. `done` lists the steps the assistant has "
  + "already carried out for this request, in order; an empty list means nothing has been done yet. `app` is the app the assistant is working in.";

export interface Options<Value = unknown> { criteria: Record<string, string>; values: Record<string, Value> }

// Option ids are short and carry no meaning; `values` maps each back to what it stands for.
function listed<Value>(prefix: string, entries: [Value, string][], none: string): Options<Value> {
  const criteria: Record<string, string> = {}, values: Record<string, Value> = {};
  entries.slice(0, 250).forEach(([value, words], index) => {
    criteria[prefix + index] = words;
    values[prefix + index] = value;
  });
  criteria.none = none;
  return { criteria, values };
}

// Every run of up to ten words in the request: Jev selects the words a step needs, it never writes them. A word keeps
// the signs that belong to it ("C++", "$100", "#general", ".NET"): only the punctuation of the sentence around it goes.
// Measured on 8 made-up searches with such signs, Jev picked the complete words in each.
export const longestRun = 10;
const edges = "\\p{Pi}\\p{Pf}\\p{Ps}\\p{Pe}\"'`,;:!?…–—";
const around = new RegExp("^[" + edges + "¿¡]+|[" + edges + ".-]+$", "gu");
export function spans(request: string): string[] {
  const words = request.split(/\s+/).map(word => word.replace(around, "")).filter(Boolean).slice(-21);
  const found = new Set<string>();
  for (let start = 0; start < words.length; start++) {
    for (let end = start + 1; end <= Math.min(words.length, start + longestRun); end++) found.add(words.slice(start, end).join(" "));
  }
  return [...found];
}

const ones: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const tens: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

// Arithmetic and counting stay in code: every number the request holds. One number is the number a step needs;
// with several, which one is left to the language model.
// Spoken numbers come as words: "twenty five", "forty", "a hundred", "half". "one" alone is too common a word to count.
export function numbersIn(request: string): number[] {
  const digits = request.match(/\d+(?:\.\d+)?/g);
  if (digits) return digits.map(Number);
  const words = request.toLowerCase().split(/[^a-z]+/), found: number[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index], following = ones[words[index + 1]];
    if (word in tens) found.push(tens[word] + (following > 0 && following < 10 ? ones[words[++index]] : 0));
    else if (word in ones && word !== "one") found.push(ones[word]);
    else if (word === "hundred") found.push(100);
    else if (word === "half") found.push(50);
  }
  return found;
}

function slotList(slot: RoutineSlot, apps: App[], textSpans: string[]): Options {
  if (slot.kind === "app") return listed("a", apps.map(app => [app, app.name]), "The request does not say, or the app is not in this list");
  if (slot.kind === "choice") return listed("v", Object.entries(slot.values!), "The request does not say");
  const offered = textSpans.filter(text => !slot.without?.some(name => (" " + text.toLowerCase() + " ").includes(" " + name + " ")));
  return listed("s", offered.map(text => [text, text]), "The request does not say");
}

// The values a standard action can need. Each is asked whether or not the step turns out to need it.
function slotQuestions(apps: App[], textSpans: string[]) {
  const lists: Record<string, Options> = {
    app: listed("a", apps.map(app => [app, app.name]), "The next step involves no app from this list"),
    pane: listed("p", Object.keys(panes).map(name => [name, paneSays(name)]), "The next step opens no settings page"),
    folder: listed("f", folders.map(name => [name, name]), "The next step opens no folder from this list"),
    site: listed("w", [...Object.keys(sites).map((name): [string, string] => [name, name]), ["other", "A website that is not in this list"]], "The next step involves no website"),
    query: listed("s", textSpans.map(text => [text, text]), "The next step searches for nothing"),
  };
  const questions: Record<string, JevQuestion> = {
    app: { type: "choice", instructions: scene + " If the next step opens, switches to, hides or quits an app, which app is it? Judge by "
      + "what the person wants to do as well as by the name they used.", criteria: lists.app.criteria },
    pane: { type: "choice", instructions: scene + " If the next step opens a page of System Settings, which page is the right one for "
      + "what the person wants?", criteria: lists.pane.criteria },
    folder: { type: "choice", instructions: scene + " If the next step opens a folder, which folder?", criteria: lists.folder.criteria },
    site: { type: "choice", instructions: scene + " If the next step opens a website or searches one, which website?", criteria: lists.site.criteria },
    query: { type: "choice", instructions: scene + " If the next step searches for something, which of these word groups taken from "
      + "`request` is exactly the thing to search for, complete and with no extra words?", criteria: lists.query.criteria },
  };
  return { lists, questions };
}

// Routines: which one, a yes/no on each of its own, and the values each one needs.
function routineQuestions(routines: Routine[], apps: App[], textSpans: string[]) {
  const lists: Record<string, Options> = {
    routine: listed("r", routines.map(routine => [routine, routine.say]), "No saved routine does what the person asked for"),
  };
  const questions: Record<string, JevQuestion> = {
    routine: { type: "choice", instructions: scene + " The person has saved routines that each do a whole job in one go. Which one, if "
      + "any, does what the person asked for? Choose `none` when no routine matches.", criteria: lists.routine.criteria },
  };
  for (const routine of routines) {
    questions["fits." + routine.id] = { type: "noul", instructions: scene + " One of the person's saved routines does this: " + routine.say
      + ". Is that what the person is asking for now?", ...(routine.fits ? { criteria: routine.fits } : {}) };
    for (const [name, slot] of Object.entries(routine.slots)) {
      if (slot.kind === "number") continue;
      const id = "flow." + routine.id + "." + name;
      lists[id] = slotList(slot, apps, textSpans);
      questions[id] = { type: "choice", instructions: scene + " The person may want this saved routine: " + routine.say + ". " + slot.say,
        criteria: lists[id].criteria };
    }
  }
  return { lists, questions };
}

// Asked when the wording of a request names an action that takes words from it: what to search for, what to play,
// what to type. The wording says which action and no more. Jev says whether that action is what the person asks for,
// whether they ask for more than it, and which words each value is. `asks` holds the question for each value.
// `heard` are the values as the wording takes them: "search for dentist" fits "Search the reminders for words" only
// once Jev reads what is searched for. Measured on 770 wordings of the built-in flows and searches, 138 of them with
// "open Chrome and" or the like in front, 726 are taken. Of 126 requests that only share words with one, or ask for
// more than it, one is.
// `front` says that nothing but the app in front made this the action. The search of every app fits "search for red
// shoes", so Jev is also asked where the person would look for that. Measured on 60 searches with one of eight apps in
// front: 28 of the 29 for the app stayed there, and of the 31 for the web or another app 7 did, down from 12.
const findable = {
  here: "In that app: something the person has or keeps there, or that the app offers itself, as `action` says",
  web: "On the web: a fact, a place, a product, a recipe, a trip, news, pictures or videos that anybody can look up",
  other: "Somewhere else: in another app or on a website the person names, or among the files on the computer",
};

export function valueQuestions(request: string, action: string, asks: Record<string, string>, heard: Record<string, string>, front = false) {
  const said = "A person said `request` to an assistant that operates their Mac for them. ";
  const place = said + "`action` is what the assistant is about to do for it.";
  const textSpans = spans(request);
  const lists: Record<string, Options> = {};
  const words = Object.values(heard).map(value => "“" + value + "”").join(", ");
  const questions: Record<string, JevQuestion> = {
    // Only this question names the values. In `action` they led Jev to the same words again, with an "um" among them.
    fits: { type: "noul", instructions: said + "The assistant is about to do this for it: " + action + (words ? ": " + words : "")
        + ". Is that what the person is asking for?",
      criteria: {
        true: "`action` is what the person asks for, or the first thing they ask for once the app, the browser or the website "
          + "it happens in is open, in whatever words they say it",
        false: "The person asks for something else that only shares words with `action`, such as skipping a song when `action` "
          + "searches for one, or a question about the thing when `action` opens it. Or the words in quotes only describe a "
          + "thing the assistant would have to find first, such as “the selected text” or “the one I opened last”",
      } },
    more: { type: "noul", instructions: place + " Does the person also ask for something that `action` does not do?",
      criteria: {
        true: "The request holds a further step besides `action`, such as doing something with what it finds, opening one of "
          + "them, or writing, saving, sending, adding or comparing something",
        false: "`action` is all the person asks for. Words that say what to search for, play, open or type belong to it, and "
          + "so do polite words and words such as \"for me\". So does opening or going to the app, the browser or the website "
          + "that `action` happens in",
      } },
  };
  if (front) {
    const instructions = said + "The app in front has a search of its own, which `action` describes. Where would the person expect to "
      + "find what they ask for?";
    questions.forward = { type: "choice", instructions, criteria: findable };
    questions.backward = { type: "choice", instructions, criteria: Object.fromEntries(Object.entries(findable).reverse()) };
  }
  for (const [name, asked] of Object.entries(asks)) {
    lists["value." + name] = listed("s", textSpans.map(text => [text, text]), "The request does not say");
    questions["value." + name] = { type: "choice", instructions: place + " " + asked, criteria: lists["value." + name].criteria };
  }
  return { state: { request, action }, questions, lists };
}

// The four edges of a place in a picture, each as a share of the picture's width or height, measured from the top left.
export interface Box { left: number; top: number; right: number; bottom: number }
export type SightQuestion = JevQuestion | { type: "box"; instructions: string };

// Asked about a picture of the window Bob works in, sent as `window`. `wanted` describes a control the person asked
// for that Bob cannot find by its label. Jev's reading of pictures is not production-ready: one answer alone lands on
// a neighbouring control too often, so Bob asks twice (the whole window, then a close-up) and acts only when both agree.
export function sightQuestions(wanted: string, window: string) {
  const questions: Record<string, SightQuestion> = {
    visible: { type: "noul", instructions: "`window` is a picture of an app window on a person's Mac. Is the control described in `wanted` visible in `window`?" },
    where: { type: "box", instructions: "the control in `window` that `wanted` describes" },
  };
  return { state: { window, wanted }, questions };
}

// Asked in the middle of a sentence. `said` holds the person's words up to a place where they may have gone from one
// instruction to the next, and `next` the words that follow it. "Search for dogs" is not finished when "and cats" follows.
export function partQuestions(said: string, next: string) {
  const place = "A person is telling an assistant that operates their Mac what to do, and is still speaking. `said` holds their words "
    + "up to one point, and `next` holds the words that came right after that point.";
  const questions: Record<string, JevQuestion> = {
    further: { type: "noul", instructions: place + " Do the words in `next` begin a further action for the assistant to carry out, one "
      + "that comes after the actions `said` asks for?",
      criteria: {
        true: "`next` begins another step for the assistant, such as opening, searching, moving, typing or closing something, even "
          + "when that step uses what `said` produced",
        false: "`next` is still part of the last action in `said`: it goes on naming what that action opens, searches for, sends or "
          + "acts on, or says when or how to do it",
      } },
  };
  return { state: { said, next }, questions };
}

// The speaker has interrupted work in a window. Ask about the active task and the named
// destinations together. An app mentioned in the content or ruled out cannot receive the result.
// The line to Bob stays open, so he also hears what asks for nothing: "very cool", "look how fast it is", "one second, honey".
const remark = (scene: string): JevQuestion => ({ type: "noul",
  instructions: scene + " Are `words` only a remark, so that there is nothing in them for the assistant to do, to change, to stop or to answer?",
  criteria: {
    true: "They praise what happens or comment on it, say what can be seen or what the person is doing themselves, or are meant for somebody else, such as "
      + "the viewers of a video, a colleague or a child.",
    false: "The person wants something of the assistant, also when it is only a hint, a wish, a fault or a detail: \"that's too dark\", \"it should be bigger\", "
      + "\"I meant Dana\", \"the second one\". Or they ask it something it can answer, answer what it asked, tell it a fact about themselves to keep, or "
      + "give it words for a text: \"say with love from Tom\".",
  } });

export function unfinishedQuestions(task: string, words: string, apps: string[]) {
  const questions: Record<string, JevQuestion> = {
    follows: {
      type: "noul",
      instructions: "A Mac assistant is in the middle of `task`. The person interrupts with `words`. Do `words` lean on `task`, so that the "
        + "assistant cannot carry them out properly without knowing it?",
      criteria: {
        true: "They correct, complete or change it: a detail, the destination, who or what it is about, or a part of what it makes, such as "
          + "the text, the recipient, a row or the title. Or they say how it is to be done, how many or which ones, or what to leave out.",
        false: "They are a complete request of their own that makes full sense without `task`, also when it is about the same app or the "
          + "same subject: opening something, a search, a timer, a setting, a question, or something the assistant is to remember. Or they "
          + "give `task` up.",
      },
    },
    remark: remark("A Mac assistant is in the middle of `task`, and its microphone hears `words`."),
    wanted: { type: "noul",
      instructions: "A Mac assistant is in the middle of `task` when the person asks for something else with `words`. Once that is done, does "
        + "the person still want `task` to be finished?",
      criteria: {
        true: "`task` makes, changes, collects or orders something the person is waiting for, such as a text, an email, a table, a drawing, a "
          + "form or a comparison, and `words` do not take it back.",
        false: "`task` only shows, opens, plays or looks up something, and the person has now turned to something else. Or `words` give it up "
          + "or replace it.",
      } },
  };
  if (apps.length) questions.transfer = {
    type: "noul",
    instructions: "Do `words` refer to the material or result from the unfinished `task` and say where to put it now?",
    criteria: {
      true: "The same links, text, draft, file or results are wanted in a particular place, even if that changes the app or type of document.",
      false: "Opening an app, starting a separate task, or referring to unrelated material.",
    },
  };
  apps.forEach((_, i) => {
    questions["destination" + i] = {
      type: "noul",
      instructions: "Does the person in `words` want the result of `task` to go into the app named by `apps[" + i + "]`?",
      criteria: { true: "The app is the requested destination.", false: "They reject the app, mention it as content, or use it only as a source." },
    };
  });
  return { state: { task, words, ...(apps.length ? { apps } : {}) }, questions };
}

// Asked when the person speaks again after an earlier request of the same conversation. Read alone, "try searching just
// for Dana" is a search. After "send an email to Danna" it corrects the recipient. `outcome` is what Bob did about the
// earlier request and how that ended.
export function followQuestions(earlier: string, outcome: string, words: string, closed = false) {
  const scene = "A person talks to an assistant that operates their Mac. `earlier` is what the person asked a moment ago and "
    + "`outcome` is what the assistant did about it. `words` is what the person says now.";
  const questions: Record<string, JevQuestion> = {
    follows: { type: "noul", instructions: scene + " Do `words` lean on the earlier request, so that the assistant cannot carry "
      + "them out properly without knowing it?",
      criteria: {
        true: "`words` correct or complete the earlier request, answer what the assistant asked, tell it to try again, go on or do "
          + "it differently, or point at something or somebody from it with words such as \"that one\", \"it\", \"him\", \"there\", "
          + "\"instead\" or \"again\". Or they change what the assistant made: they add to it, or name a part of it, such as \"the "
          + "text\", \"the recipient\", \"the last row\" or \"the title\"",
        false: "`words` are a complete request of their own and make full sense without the earlier one, also when they are about "
          + "the same app or the same subject. So are words about the Mac itself, such as a screenshot or a setting, and about what "
          + "the assistant is to remember",
      } },
    // Whether those words stay on the page the earlier request opened: "which one is the cheapest" does, "put those
    // links into an email" does not.
    shown: { type: "noul", instructions: scene + " Suppose the assistant opened a web page for the earlier request and that page "
      + "is still in front. Can `words` be carried out completely on that page?",
      criteria: {
        true: "`words` ask something about what that page shows, or choose, open, compare, sort, filter, change or add something "
          + "there, such as which result is the cheapest, opening the second result or adding one to the cart",
        false: "`words` take something from the page to another place, such as an email, a message, a note, a document or a "
          + "spreadsheet, name another website or another app, or ask for something that has nothing to do with that page",
      } },
    // An answered question is over once an order follows. Taken as one task, "is this ready to print" and "restore the unsaved project" ended at
    // the button that prints. Measured on 24 made-up pairs: 0.93 and more against 0.25 and less.
    over: { type: "noul", instructions: scene + " Was `earlier` only a question, which `outcome` answers, while `words` now tell the assistant to "
      + "do something?",
      criteria: {
        true: "`earlier` asked to be told something, `outcome` tells it or says why it cannot be so yet, and `words` are an order: to press, "
          + "open, close, restore, save, change, write, move or start something, also when they point at what the answer named.",
        false: "`earlier` told the assistant to do something, or `words` go on with that question: they ask it again or in another way, about "
          + "another thing, day or place, or narrow it down.",
      } },
    remark: remark(scene),
    // "Don't save it", once the window is gone. Taken as a part of "close this window", it closed the next one without saving.
    ...(closed ? { late: { type: "noul", instructions: scene + " What the person asked to close is closed, as `outcome` says. Do `words` only say whether to "
      + "save or keep what was in it?",
      criteria: {
        true: "`words` are what a person answers when an app asks before it closes: not to save, to save first, to keep the changes, to throw them "
          + "away. They ask for nothing else.",
        false: "`words` ask for something that is still to be done: to close, open, bring back, save, move or write something else, such as the "
          + "next window or the document in front now, or they ask what happened.",
      } } } : {}),
  };
  return { state: { earlier, outcome, words }, questions };
}

// The one command of an app's menus that does a request, in an app nobody told Bob about. Jev reads all of them at once. It takes 255 options for a
// question, so a longer list goes in parts, in the same call. `before` is the request just before and what Bob did for it: "and centre it", "undo that".
export function commandQuestions(request: string, app: string, commands: string[], before?: { request: string; outcome: string }) {
  const instructions = "A person works in `app` on a Mac and says `request` to an assistant. Which command of the app's menus does what they ask for?"
    + (before ? " `before` is what they asked for just before and what the assistant did." : "");
  const parts = Array.from({ length: Math.ceil(commands.length / 254) }, (_, part) => commands.slice(part * 254, (part + 1) * 254));
  const none = "None of these commands does it: it takes other work in the window, more than one command, another app, the Mac itself, or an answer in words.";
  const questions = Object.fromEntries(parts.map((part, index): [string, JevQuestion] => ["part" + index, { type: "choice", instructions,
    criteria: { ...Object.fromEntries(part.map((path, at) => ["c" + at, path])), none } }]));
  return { state: { app, request, ...(before ? { before } : {}) }, questions, parts };
}

// Asked about the command Jev picked. Picking alone, it named one for "move the second clip to the end" too.
export const wholeCommandQuestion: JevQuestion = { type: "noul",
  instructions: "A person works in `app` on a Mac and says `request` to an assistant. Of the app's menus, `command` fits best. Is choosing it now, once, "
    + "all there is to do?",
  criteria: {
    true: "It does what they ask for to what is selected or open there now, or to everything.",
    false: "Something else is needed too: one particular thing they name has to be found or selected first, such as the next one, the second one or a "
      + "word, or a text, a name, a number or a date they give has to be entered, or they ask for more than `command` does. Or they want nothing done: "
      + "they ask how, why or whether, or say what they think of it.",
  } };

// Asked in its place right after that very command. Those who say "good" to a text in bold do not want the bold gone.
export const sameCommandQuestion: JevQuestion = { type: "noul",
  instructions: "A person works in `app` on a Mac. They said `before.request` to an assistant, which chose `command` for it. Now they say `request`. Do they "
    + "want `command` chosen once more?",
  criteria: {
    true: "They ask for more of it or for it again, say it is not enough yet, or want what it switched on switched off.",
    false: "They agree, praise, thank, complain or wonder about what was done, or only make a sound, and ask for nothing new. Or they want it for something "
      + "else, such as the next one or the last line, which has to be selected first.",
  } };

// Asked while a page of a website is in front: where the request is carried out. "Search for phone cases" belongs on a
// shop's own pages and "search for the weather" does not. Jev leans toward the option that comes first, so the options
// are asked in both orders. It is a call of its own: with the website in the state of the step questions, it coloured
// their answers, and "check online how many grams are in a cup" became a search of the shop in front.
const places = {
  website: "On that website's own pages: the person searches for, opens, chooses, changes or fills in something this website itself "
    + "holds, lists or sells, such as its products, its cart, flights or rooms on a travel site, messages in a mail site, videos on a video site.",
  web: "With a web search engine: the person looks for general information that this website does not hold, such as the weather, a "
    + "fact, a how-to, the news or a recipe.",
  other: "Somewhere else: in another app or on another website the person names, in the computer's own settings, windows, files or "
    + "sound, or it is a question or a remark and not a task for a website.",
};
const awayQuestion: JevQuestion = { type: "noul",
  instructions: "`request` is what a person asked their assistant to do while a page of the website named in `website` is open in front of "
    + "them. Is that page of no use for this, so that the assistant has to open another website or search the web first?",
  criteria: {
    true: "They name or mean another website, such as a newspaper, their bank or a shop, or want something that the web has and this "
      + "website does not, such as the weather, a fact, a recipe or a pizza.",
    false: "They want something of this website or of the page that is open, such as reading, searching, choosing, changing or filling in "
      + "something there. Or it is about something the page shows, such as \"this hotel\" or \"its maker\", also when that is then looked up, "
      + "compared or written down elsewhere. Or it is about the browser itself, such as its tabs, windows, bookmarks, history, downloads or "
      + "settings.",
  } };
export function placeQuestions(request: string, website: string) {
  const instructions = "`request` is what a person asked their assistant to do while a page of the website named in `website` is open "
    + "in front of them. Where is this request carried out?";
  const questions: Record<string, JevQuestion> = { forward: { type: "choice", instructions, criteria: places },
    backward: { type: "choice", instructions, criteria: Object.fromEntries(Object.entries(places).reverse()) }, away: awayQuestion };
  return { state: { request, website }, questions };
}

// "How many euros is fifty dollars", "show me pictures of …": among the families such a request looked like work inside
// the app in front, and 3 of 23 became a search. A question of its own tells it apart.
export const lookUpQuestion: JevQuestion = { type: "noul",
  instructions: scene + " Would the first page of a web search for these words show all the person asks for?",
  criteria: {
    true: "They want to see, read or know something that is on the internet: a fact, a place, a person, a product, a recipe, "
      + "pictures or a video of something, news, the weather, a price or opening hours.",
    false: "What they want is on their own Mac or screen, such as their mail, files, photos, notes, calendar, contacts, an app, a "
      + "setting or the page in front. Or they ask for something to be done, such as writing, translating, playing, buying, saving "
      + "or sending, also after a search. Or they want to compare what several websites or shops have.",
  } };

// Asked about a plan of the planning model that ends with a page or an app. Asked to look something up and write it into
// a note, the model at times planned only the search.
// "Invoices from October" can be picked out of a list by its days, and an email about "the trip in May" is of any day.
export const timeQuestion: JevQuestion = { type: "choice",
  instructions: "A person asked an assistant for `request`, and `words` are what it is to search for in the app `app`. What does the time in `words` say?",
  criteria: {
    dated: "From when the entries are: invoices from October, receipts of last week, photos from May, what somebody sent yesterday. The person wants those that came or were made then.",
    event: "When something happens that the entries are about, or what time they are for: a trip in May, a meeting on Friday, a flight on the third, the budget for 2027.",
    name: "It is a part of a name or a title: the October newsletter, the Friday report, Black Friday, or a person called April.",
  } };
export const wholeQuestion: JevQuestion = { type: "noul",
  instructions: "A person said `request` to an assistant that operates their Mac for them. `steps` is all the assistant is going to do for it, in "
    + "order. A step of kind browser opens the page of its address and does nothing there. Do `steps` do everything the person asked for?",
  criteria: {
    true: "Each part of `request` has its step. To look something up, to find it or to see it is done once a search for it is open: the person "
      + "reads the results.",
    false: "`request` also asks for something that no step does, such as writing it down, sending it, opening one of the results, playing it, "
      + "adding it somewhere, or looking at a second place.",
  } };

// Asked where the planning model went from a page to another page, or to work in an app, and planned no reading in between.
export const needsPageQuestion: JevQuestion = { type: "noul",
  instructions: "A person said `request` to an assistant that operates their Mac. The assistant opens `page` and then goes on with `next`. Does it have to "
    + "read `page` first, because what it does or says afterwards needs something that the page shows?",
  criteria: {
    true: "Something from the page is used afterwards, such as a number, a name, a price, an address, a time or a text to write down, to send, to sum up or "
      + "to compare.",
    false: "The person only wants the page to be open, and what follows is a job of its own that needs nothing from the page.",
  } };

// Asked when the planning model answers with a reply alone. Asked to translate a sentence and write it into TextEdit, it only gave
// the translation, and for a taxi to the airport it said that it cannot order one.
export const doingQuestion: JevQuestion = { type: "noul",
  instructions: "`request` is what a person said to an assistant that operates their Mac for them: it opens apps and pages, reads them, types, "
    + "writes and presses buttons. Does the person want it to do something there, so that an answer in words alone would leave work undone?",
  criteria: {
    true: "They want something opened, written down, made, entered, sent, ordered, booked, bought, played, changed, saved or found on their Mac or "
      + "on a website, also when they want an answer as well.",
    false: "They only want to be told something, such as a fact, an explanation, a translation, an idea or a joke. Or they are only talking, "
      + "greeting or thanking.",
  } };

// Asked where the planning model takes links from a page. For "find the nearest pharmacy and save its address in a note" it
// put the link of the first search result into the note.
export const linksQuestion: JevQuestion = { type: "noul",
  instructions: "`request` is what a person said to an assistant that operates their Mac. The assistant is about to take links with their "
    + "titles from a web page and put them where the person wants them. Is that what the person asks for?",
  criteria: {
    true: "They want the results of a search or the links of a page themselves: videos, articles, pages, places or products with their "
      + "titles, all of them or a number of them.",
    false: "They want something that has to be read on a page or thought about, such as an address, a phone number, a price, opening "
      + "hours, a text, a summary or an answer.",
  } };

// Asked where Bob opens a page of System Settings it can work on: "turn on dark mode" wants the switch, "open the display settings" the page.
export const settingsWorkQuestion: JevQuestion = { type: "noul",
  instructions: "A person said `request` to an assistant that operates their Mac. The assistant has opened the page `page` of System Settings. Is something "
    + "left for it to do on that page: a setting to change there, or something to read there and tell the person?",
  criteria: {
    true: "They say what is to be set there, such as on or off, a size, a speed, a place, a color or a name. Or they ask for something the page tells, "
      + "such as a version, how much is left, or whether something is on.",
    false: "They only want to get to the page: to open it, to see it or to go there. Or they name a setting without saying what it should be, so that they "
      + "choose it themselves. What they ask for in other apps or on other pages does not count.",
  } };

// Asked where the work is in System Settings and no page is named: Bob sees one page and none of the others.
export const settingsPageQuestion: JevQuestion = { type: "choice",
  instructions: "A person said `request` to an assistant that operates their Mac. System Settings is open in front of them. Which of its pages is this about?",
  criteria: { ...Object.fromEntries(Object.keys(panes).map(name => [name, paneSays(name)])),
    none: "It does not say which: it only says \"it\", \"that\" or a position, so it is about what the open page shows, such as \"turn that off\", \"make it "
      + "bigger\" or \"choose the second one\"." } };

// Asked where Bob took the person to a place he does not work in, such as a page of System Settings that stays theirs.
export const goesOnQuestion: JevQuestion = { type: "noul",
  instructions: "A person said `request` to an assistant that operates their Mac. The assistant opened `place`. It does not work there itself: whatever "
    + "`request` wants looked at, changed or done there, the person does. Does `request` also ask for something that happens in another place?",
  criteria: {
    true: "Another job is left for the assistant, such as opening an app or a website, playing music, starting a timer, searching, writing something down or "
      + "telling somebody.",
    false: "All that is asked for happens in `place`, or is one more setting of the Mac.",
  } };

// "Put the answer in a note", "jot down that …": an app that has a text open gets a new document for it. The ways to say it
// are too many for a pattern, which took 13 of the first 38.
const ownTextQuestion: JevQuestion = { type: "noul",
  instructions: "A person said `request` to an assistant that operates their Mac. Does it ask to write down a text of its own, for which the assistant "
    + "should open a new, empty document or note, rather than put it into the text that is open?",
  criteria: {
    true: "A new document, note or file is asked for, or a text that stands by itself, such as a note, a letter, a list, a poem or a summary, or a number, an "
      + "address or an answer to write down and keep.",
    false: "It goes into a text that is there already, such as this document, my note, the list or here, it goes on with, adds to or changes such a text, or "
      + "nothing is to be written.",
  } };

// "Email Dana that …", "I want to mail these to …": the mail app gets its command for an empty email while the planning
// model would still be asked to press the button. An email about a message in the mail app is no such request: with an
// empty one in front, Bob no longer sees that message.
const newMailQuestion: JevQuestion = { type: "noul",
  instructions: "A person said `request` to an assistant that operates their Mac. Does it ask for a new email, for which the assistant can open an empty one "
    + "right away?",
  criteria: {
    true: "Something is to be emailed or mailed to somebody, or an email is to be written or drafted: about something, with a text, or with what the "
      + "assistant knows, looks up, takes from a web page or collects, such as an article, a result or links. It counts also when more is asked for before it.",
    false: "The mail app has to be looked at first, because the email needs messages that are there, such as this email, my unread mail, the last one from "
      + "somebody or what somebody wrote. Or it is about a message or a draft that is there already: a reply, a forward, an answer, a change of its text, its "
      + "subject or its recipient, or something added to it. Or mail is to be found, read, moved, marked or deleted. Or it goes out another way, such as a "
      + "chat or a text message. Or no email is written: a letter, a note, a document, an event, a call, a search.",
  } };

// One call: what the next step is about, which action within each family, whether a routine fits, and every value such a
// step could need. Nothing here needs the screen.
export function stepQuestions({ request, words, done, app, apps, routines, within }: Situation) {
  const textSpans = spans(words);
  const slots = slotQuestions(apps, textSpans), saved = routineQuestions(routines, apps, textSpans);
  const lists: Record<string, Options> = { ...slots.lists, ...saved.lists };
  // With no app being worked in there is nothing to be "inside" of, so that answer is not offered.
  const about = Object.fromEntries(Object.entries(families).filter(([family]) => app || family !== "inside"));
  const questions: Record<string, JevQuestion> = {
    family: { type: "choice", instructions: scene + " What is the next step about?", criteria: about },
    ...slots.questions, ...saved.questions,
  };
  for (const family of Object.keys(families) as Family[]) {
    const members = actions.filter(action => action.family === family);
    if (members.length < 2) continue;
    lists["pick." + family] = listed("o", members.map(action => [action, action.say]), "None of these");
    questions["pick." + family] = { type: "choice", instructions: scene + " Suppose the next step is this: " + families[family]
      + " Which one of these is it exactly?", criteria: lists["pick." + family].criteria };
  }
  if (done.length) {
    questions.finished = { type: "noul", instructions: scene + " Do the steps in `done` already cover everything the person asked for?" };
    // "Let me see my photos" ends with Photos open. "Remind me to call mom" goes on inside Reminders.
    questions.next = { type: "choice", instructions: scene + " The steps in `done` brought the person to the app named in `app`. What does the person want next?",
      criteria: { self: "To look around or work there themselves",
        act: "The assistant to carry out something specific there for them, such as adding, sending, searching for, changing or typing something",
        nothing: "Nothing more: being there was all they asked for" } };
  } else {
    questions.lookUp = lookUpQuestion;
    questions.ownText = ownTextQuestion;
    questions.newMail = newMailQuestion;
    // "… and put the top ten in Excel" ends like work inside Excel and is not.
    if (within) questions.within = { type: "noul", instructions: scene + " Does everything the person asks for happen inside the window of the app " + within + "?" };
  }
  return { state: { request, done, app }, questions, lists };
}
